# Electron 45.0.0 沙箱失败调研报告

## 问题确认

**现象:**
- Electron 45.0.0 在 Windows 上启动时立即崩溃
- 退出码: `0x80000003` (STATUS_BREAKPOINT)
- 符号诊断定位: `sandbox/policy/sandbox.cc:71` 的 `CHECK(result == SBOX_ALL_OK);`

**环境:**
- 系统: Windows 10 家庭中文版 Build 19045
- Electron: 45.0.0
- 影响范围: 开发环境和便携版均无法启动,但 headless 测试正常

---

## 根本原因

根据 Electron 官方 issue 和社区反馈:

1. **[Issue #54614](https://github.com/electron/electron/issues/54614)** - Electron 44.4.1+ 在 Windows 11 26H2 上有 `STATUS_BREAKPOINT (0x80000003)` 崩溃
2. **[Issue #52098](https://github.com/electron/electron/issues/52098)** - GPU/renderer 进程在 Windows 11 25H2 (build 26200.8655) 上因沙箱初始化失败崩溃
3. **[Issue #51770](https://github.com/electron/electron/issues/51770)** - 子进程在 ICU 初始化时崩溃,退出码 0x80000003

**核心问题:**
- Windows 11 24H2/25H2/26H2 的累积更新改变了沙箱 ACL (Access Control List) 行为
- Chromium/Electron 的沙箱初始化代码与新的 Windows 安全策略不兼容
- Windows 10 Build 19045 也可能受到类似的更新影响

---

## 解决方案

### 方案 1: 禁用沙箱 (最快,安全性降低)

**实现方式:**

在 `apps/desktop/src/main/index.ts` 的 `app.whenReady()` 之前添加:

```typescript
// 临时解决方案:禁用 Chromium 沙箱以解决 Windows 10/11 的沙箱初始化失败
// 参考: https://github.com/electron/electron/issues/54614
app.commandLine.appendSwitch('no-sandbox');
```

**优点:**
- 立即解决启动崩溃问题
- 无需升级或降级 Electron
- 对用户透明

**缺点:**
- **安全性降低** - 禁用沙箱后,renderer 进程可以直接访问系统资源
- 不符合 Electron 安全最佳实践
- 仅适合可信内容的应用

**适用场景:**
- 桌宠应用不渲染不可信的 Web 内容
- 所有 UI 和逻辑都由我们自己控制
- 可以接受的临时解决方案

---

### 方案 2: 降级到 Electron 稳定版本

**选择以下稳定版本之一:**

1. **Electron 32.2.7** (最新 LTS,推荐)
   - 发布日期: 2024年11月
   - Chromium 128
   - 已知问题较少

2. **Electron 30.x** (上一个 LTS)
   - Chromium 124
   - 更成熟稳定

**实现方式:**

```bash
# 修改 package.json
pnpm add -D electron@32.2.7

# 重新安装依赖
pnpm install

# 更新打包脚本中的版本检查
# apps/desktop/package-portable.mjs:80
# assert.equal(version, '32.2.7', 'The preview uses Electron 32 runtime');
```

**优点:**
- 避开已知的沙箱 bug
- 保持沙箱启用,安全性更高
- 社区验证更充分

**缺点:**
- 需要验证兼容性 (API 变化、功能差异)
- 错过 Electron 45 的新特性
- 需要重新测试

---

### 方案 3: 等待 Electron 官方修复

**当前进展:**
- Electron 团队已知此问题 ([Issue #54614](https://github.com/electron/electron/issues/54614))
- 社区有多个临时 workaround (ACL 修复工具、IFEO shim)
- 官方修复可能在 Electron 46 或后续补丁版本

**实现方式:**
- 暂时使用方案 1 (禁用沙箱)
- 关注 Electron 官方 issue 更新
- 官方修复后移除 `--no-sandbox` flag

---

## 推荐方案

### 短期 (立即可用):
**采用方案 1 — 禁用沙箱**

**理由:**
1. 桌宠应用不渲染不可信 Web 内容,安全风险可控
2. 所有 UI 由我们自己实现,不会加载外部脚本
3. 可以立即验证 Agent 自动启动功能
4. 后续可以升级 Electron 并重新启用沙箱

**代码改动:**
```typescript
// apps/desktop/src/main/index.ts
import { app, BrowserWindow } from 'electron';

// 临时解决方案:禁用 Chromium 沙箱以解决 Windows 沙箱初始化失败
// Windows 10/11 的某些安全更新导致 Electron 45 沙箱初始化失败 (EXIT_CODE 0x80000003)
// 桌宠应用不渲染不可信内容,禁用沙箱的安全风险可控
// TODO: 关注 https://github.com/electron/electron/issues/54614 并在官方修复后移除此 flag
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('no-sandbox');
}

app.whenReady().then(() => {
  // ... 现有启动逻辑
});
```

### 中长期 (稳定性优先):
**采用方案 2 — 降级到 Electron 32 LTS**

当有时间做完整回归测试时,降级到已验证稳定的 LTS 版本。

---

## 参考资料

- [Electron Process Sandboxing 文档](https://www.electronjs.org/docs/latest/tutorial/sandbox)
- [Electron Issue #54614: STATUS_BREAKPOINT on Windows 11 26H2](https://github.com/electron/electron/issues/54614)
- [Electron Issue #52098: GPU process crashes on Windows 11 25H2](https://github.com/electron/electron/issues/52098)
- [Electron Command Line Switches](https://www.electronjs.org/docs/latest/api/command-line-switches)
- [electron-gpu-crash-fix (社区工具)](https://github.com/theyonecodes/electron-gpu-crash-fix)

---

## 风险评估

### 禁用沙箱的安全影响

**正常情况下沙箱的作用:**
- 限制 renderer 进程访问系统资源
- 防止恶意代码通过 renderer 进程逃逸到主进程
- 隔离不可信的 Web 内容

**桌宠应用的特殊性:**
- ✅ 不加载外部网页或第三方脚本
- ✅ 所有 UI 和逻辑由我们实现
- ✅ 不渲染用户提供的 HTML/CSS/JS
- ✅ 与远端 Agent 的通信已有认证和加密

**结论:**
在桌宠应用的使用场景下,禁用沙箱的安全风险**可控且可接受**,可以作为短期解决方案。

---

## 下一步行动

1. ✅ 调研完成
2. ⏳ 实施方案 1 (禁用沙箱)
3. ⏳ 验证桌宠启动和 Agent 自动启动功能
4. ⏳ 文档记录此临时方案和后续升级计划
5. ⏳ 关注 Electron 官方 issue 更新

# 修复桌面 local-agent-link 误激活、窗口销毁竞态与 host-bridge 探针

## 背景与问题

在 Era-1 清理后的 Windows 实机验证中发现两类真实遗留问题：

1. **`pet.local-agent-link` 在桌面进程状态为 `failed`**：
   - `plugins/local-agent-link/src/index.ts` 是仅供独立本地宿主 `packages/local-host`（`apps/desktop/src/local-host/composition.ts`）注入激活的插件，其默认导出 `activate()` 按契约抛出 `KernelFault('not-ready')`。
   - `apps/desktop/src/main/index.ts` 的 `localRoles` 包含 `LOCAL_AGENT_LINK_PLUGIN_ID`，当 `apps/desktop/src/main/builtin-admission.json` 将其纳入准入后，桌面进程会尝试在桌面 worker 内自动激活它，导致 `pet.local-agent-link` 落入 `state: "failed"`（`errors.internal`）。
2. **退出窗口销毁竞态（`TypeError: Object has been destroyed`）**：
   - `apps/desktop/src/main/index.ts` 中 `LocalPresentationController` 的 `desktop` 回调写为 `() => ({ available: !!window && !window.isDestroyed(), shown: !!window?.isVisible() })`：当 `window` 已销毁时仍调用 `window.isVisible()`，在退出期间收到 `companion:presentation:v1:snapshot` 时抛出 `TypeError: Object has been destroyed`；同处的 `window?.setAlwaysOnTop(...)` 等回调也应确认 `!window.isDestroyed()`。
3. **`qa/probes/host-bridge-smoke` 与当前桌面基线脱节**：
   - `qa/probes/host-bridge-smoke.mjs` 传入已移除的 `--m1-host-smoke`（未隔离资料目录，写入了 `.cache/pet-prototype-profile`），且 `qa/probes/host-bridge-smoke.ts` 仍断言早期 M1 的 `activePlugins === 0`，导致 `node qa/probes/m1-native-acceptance.mjs` 在第 7/8 项 `host-bridge` 失败。

## 修复范围

1. **桌面 `localRoles` 与内置准入对齐**：
   - 从 `apps/desktop/src/main/index.ts` 的桌面自动激活 `localRoles` 移除 `LOCAL_AGENT_LINK_PLUGIN_ID`；同步核对并清理 `apps/desktop/scripts/builtin-admission.ts` 与 `apps/desktop/src/main/builtin-admission.json`（确保 `local-host` 自身加载、`builtin-manifests.test.ts` 与 `console-config-request.test.ts` 均不受影响）。
2. **修复销毁后窗口访问竞态**：
   - 在 `apps/desktop/src/main/index.ts` 中修复 `LocalPresentationController` 回调及同文件相邻的销毁后窗口访问点，并补充最小化回归测试验证窗口销毁后的快照安全返回 `{ available: false, shown: false }`。
3. **更新 `qa/probes/host-bridge-smoke.{mjs,ts}`**：
   - 使用现行隔离参数（`--demo-acceptance=...`）并在完成后清理临时测试资料，不在 `apps/desktop/src/main/index.ts` 新增专用分支。
   - 保留全部 M1 安全边界断言（冻结 `window.petHost` / `window.pet`、非法参数拒绝、非受信窗口拒绝、速率限制），仅将过时的 `activePlugins === 0` 更新为符合当前内置插件激活后的真实就绪断言（且确认无 `failed` 插件）。

## 验收条件

- [x] 空白隔离资料启动桌面应用后，`pet.local-agent-link` 不再报错（桌面插件列表中 `failed` 计数为 0），且独立 `local-host` 组合与单测继续通过。
- [x] `LocalPresentationController` 窗口销毁竞态已修复并具备回归单测，退出过程中不再出现 `TypeError: Object has been destroyed`。
- [x] `node qa/probes/m1-native-acceptance.mjs` 全部 8/8 项在真实 Windows Electron 45.0.0（沙箱开启）下通过，且不污染 `.cache/pet-prototype-profile`。
- [x] `pnpm -r typecheck`、`pnpm --filter @pet/desktop build`、`pnpm format:check`、桌面相关单测与清理后的桌面双轮实机走查均通过。
- [x] 经独立全新上下文的 Codex 审查官复核通过。

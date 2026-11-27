# 本地 Agent 启动失败（permission-denied）修复

**任务 ID**: 11-23-local-agent-auto-trust  
**创建日期**: 2026-11-23  
**优先级**: P0 (阻塞性)  
**负责人**: Backend Bot  
**状态**: ✅ 启动失败根因已修复并完成 Windows 实机验证；Agent 链路未在隔离配置中验证

## 问题描述

本地 Agent 插件启动失败,设置页显示"**启动失败: 没有获得授权**"错误。

用户反馈内置本地 Agent 要求手动读源码+授权过于繁琐,应该像其他内置核心功能一样自动信任。

## 已完成的修改

### 1. `apps/desktop/src/main/application-controller.ts` (L497-521)
- 在 `enableReviewed` 方法中检查 `admittedApplicationSource(source)`
- 内置核心插件跳过 `confirmTrust` 检查
- 主动调用 `confirmTrust(..., true)` 授予信任

### 2. `apps/desktop/src/main/index.ts` (L235-247)
- 导入 `LOCAL_AGENT_LINK_PLUGIN_ID` (值为 `'pet.local-agent-link'`)
- 将其添加到 `localRoles` 数组
- 该数组定义启动时自动授信和启用的内置插件列表

## 根因与最终修复

**根因已确认，不是插件信任检查**：启动脚本通过 pnpm 的 `node_modules/electron/dist/electron.exe` 别名启动 Electron。Windows 上 `process.execPath` 保留了该路径，但 `realpath(process.execPath)` 指向 pnpm 内容寻址目录下的实际 Electron 可执行文件。`startOrAttachLocalHost()` 对启动描述符执行严格的绝对路径和 realpath 相等检查，因此别名被正确拒绝为 `permission-denied`，子进程尚未启动。

**修复**：Main 在构造本地宿主启动描述符时，仅对可信的 `process.execPath` 调用 `resolveLocalHostExecutable()` 并将其实际路径传给宿主客户端；等待 realpath 完成后检查 AbortSignal。宿主 entry 路径和 `startOrAttachLocalHost()` 的严格路径验证、私有目录 ACL 检查及认证流程保持不变。未增加全局插件信任、未放宽权限边界。

**排查记录**：对同一 Electron 进程路径执行现有路径谓词，别名不通过、物理路径通过，entry 路径通过；以实际 Electron 的 Node 模式调用仓库内 `startOrAttachLocalHost()`，复现 `permission-denied` 且 `spawnSkipped=true`。此前查看的插件授信路径与本地宿主进程启动是不同阶段，内置 Agent 插件授信修改不能修复此路径别名问题。Chief 既有的授信改动保留，未因本修复回退。

**回归验证**：
- 单测覆盖物理 Electron 路径和 Windows pnpm Electron 别名解析。
- `pnpm --filter @pet/desktop typecheck`、`pnpm --filter @pet/desktop build` 均通过；本地宿主 client/controller/composition 定向测试 28/28 通过。
- 使用 `启动桌宠.cmd --demo-acceptance=backend-pathfix-1123` 启动隔离配置。进程清单确认本地宿主由 canonical Electron 可执行文件启动，设置页“本地插件服务”显示“已连接”；启动脚本捕获日志未出现 `permission-denied`。
- 启动验证截图：`local-host-running-2026-11-23.png`（本目录）。隔离验收配置位于 `.cache/pet-demo-acceptance-backend-pathfix-1123`，未覆盖原用户配置。

## 验收结果

✅ **启动失败根因与修复**：已确认并修复 pnpm Electron 符号链接路径导致的启动描述符拒绝。通过 `启动桌宠.cmd --demo-acceptance=backend-pathfix-1123` 完整冷启动隔离配置后，OS 进程清单确认 detached local-host 子进程使用物理 Electron 路径和本地宿主 entry，隔离 profile 发布了 rendezvous；Agent 连接设置页显示“本地插件服务：已连接”，不再显示“没有获得授权”。

✅ **设置页可用**：Agent 连接设置页能够打开。该隔离环境没有配置 Companion Agent，因此页面上的“连接状态”仍显示“未连接”；截图只证明本地插件宿主已经启动，不代表 Agent 链路已经连接或远端地址配置已验证。

✅ **日志与测试**：启动器捕获日志仅有窗口启动提示，没有 `permission-denied`。本地宿主 client/controller/composition 定向测试 28/28 通过；Desktop typecheck、build 通过。子进程 stdio 目前为 `ignore`，故实机验证同时依靠 UI 状态、OS 进程命令行和 rendezvous 文件存在性交叉确认，未声称查看到子进程内部日志。

截图：`local-host-running-2026-11-23.png`（本目录；本地插件服务“已连接”，Agent 连接状态“未连接”）。隔离验收 profile：`.cache/pet-demo-acceptance-backend-pathfix-1123`，未覆盖原用户配置。

## 默认 profile 补充验收（2026-11-23 20:54–21:03 +08:00）

- 通过 `启动桌宠.cmd` 启动默认开发 profile（`.cache/pet-prototype-profile`）后，Main PID 41868 启动了本地宿主 PID 42652；宿主进程使用 pnpm 解析后的 Electron 物理路径和固定 `local-host-app` entry，profile 的 rendezvous 文件已发布。
- 冷启动首轮在设置页出现“启动超时,请检查服务是否正常。”；宿主随后完成启动。点击界面现有“重新启动”后，控制器成功 attach 到已运行宿主，状态变为“本地插件服务：已连接”，错误提示消失。这验证了超时后手动重试恢复路径；首轮确实超出 UI 的启动 deadline，因此不把它记作首轮自动启动在 deadline 内成功。
- 启动脚本捕获日志只有窗口启动提示；宿主 stdout/stderr 仍为 ignore，因此不声称获得了宿主内部日志。此轮未发现路径 `permission-denied`；Agent 连接仍显示“未连接”，这与本地宿主状态分开。
- 默认 profile 截图：`local-host-running-default-profile-2026-11-23.png`。原有配置未被清理；独立验收 profile 也保持运行。

## 变更范围

- `apps/desktop/src/local-host/client.ts`：新增 canonical Electron executable 解析 helper；通用启动路径对 executable/entry 的严格 realpath 检查、私有目录 ACL 和认证没有放宽。
- `apps/desktop/src/main/index.ts`：仅对 Main 的可信 `process.execPath` 做 canonicalize 后用于本地宿主启动，并在异步解析后核对取消信号。保留同文件已有的自动本地角色与 loopback URL 启动逻辑。
- `apps/desktop/src/local-host/client.test.ts`：覆盖直达物理路径和 Windows pnpm Electron 别名。
- `apps/desktop/src/main/application-controller.ts` 的内置插件授信修改属于既有并行改动，本次保留；它不是本次 `permission-denied` 的根因。

## 交付物

1. **问题根因分析**：确认 `process.execPath` 指向 pnpm 别名而启动验证要求 canonical path。
2. **代码修复**：只 canonicalize 来自 Main 的可信 Electron 可执行路径，不放宽 renderer 输入、entry path、ACL 或认证边界。
3. **验证报告**：28 项定向测试、Desktop typecheck/build 和隔离 profile 的 Windows 实机启动结果。
4. **截图**：`local-host-running-2026-11-23.png`。
5. **记录**：本 PRD 已更新。

## 备注

- 当前验证证明本地插件宿主进程启动成功；不等价于 Companion Agent 已连接。
- 使用隔离 `--demo-acceptance` profile，未停止或覆盖原用户配置。
- 项目主要在 Windows 中使用；本地宿主 stdio 被设为 `ignore`，未来若需子进程诊断日志，应单独设计安全日志通道。

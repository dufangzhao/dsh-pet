# QA 验收：Agent 首用气泡（Windows 便携版）

结论先行：**所验候选包 28/28 全部通过**，PRD 的四条硬要求（气泡内完成本地/远端两条路径、live 后显式「继续」、气泡内 QQ 交接、首用全程不开设置页）都有实测证据。

## 所验对象

| 项 | 值 |
| --- | --- |
| 包 | `C:/Users/kingBZ/Documents/DeepSeek-WorkSpace/Projects/dsh-pet/.cache/agent-first-use-ui-architect/dist/portable/windows-first-run-20261127/Pet.exe` |
| 版本 | `0.1.0-local-agent.20261127.1`（`resources/app/package.json`） |
| Pet.exe | sha256 `8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59`，249797632 字节，`version` 文件 `45.0.0` |
| 桌宠渲染层 | `resources/app/dist/renderer/pet/assets/index-DYF1DkDu.js` sha256 `895dff17e04739d49783a24299247b342dce10978957e52e18a5756c639f2450`（mtime 2026-11-27 10:51:13） |
| 桌宠样式 | `index-DThEwTxX.css` sha256 `6e590fc312be2759b6ee1520b260eb20b153fc5cd81a88dcf4103643e77d26da` |
| 跑法 | `node .cache/qa-first-use-acceptance-20261127.mjs "<Pet.exe 绝对路径>" qa-acceptance-20261127` |

## 结果：28 项通过，0 失败，0 未验证

`counts {"pass":28}`，见 `acceptance.json`（`startedAt 2026-11-27T03:58:26Z` → `finishedAt 03:58:50Z`）。截图 9 张在同目录。

### 本地路径（14 项）
- 空白资料先问部署方式，两个选项都在：气泡文案「初次见面！先选一下 Agent 的运行方式，之后也能在设置里改。」，按钮「自动部署本地 Agent」「连接远端 Agent」。
- 点选前什么都不做：`mode: unset`、`localAgent.phase: stopped`、无连接。
- 点「自动部署本地 Agent」后 212ms 气泡已是「正在启动本地 Agent…」（不再直接跳旧 QQ 邀请）。
- 4614ms 到「已连接本地 Agent。继续」，同时 `phase: live`、`localAgent.phase: running`、真实 `agentId`/`epoch`、`connectionId` 非空 —— 文案与状态同步到达。
- live 后只给一个「继续」按钮。
- **设置窗全程未出现**：200ms 采样 `sightings: 0`（首用问句→live→点继续→QQ 向导）。
- 点「继续」后在**同一气泡**打开 QQ 接入向导（`aria-label="QQ 接入向导"`，`visible: true`，四个客户端选项），设置窗仍未出现（`sightings: 0`）。
- 「继续」后首用气泡释放（`stillAsking: false`）；重复点「继续」只生效一次（`stillPresent: 0`）。
- 设置页与气泡同状态：设置页显示「已连接 · 最后确认 11:58」，两侧 `getState()` 的 `connectionId`/`agentId`/`epoch` 完全一致。
- 退出应用后自有 Agent 一并停止：`exitCode: 0`、无残留进程。

### 远端路径（11 项）
- 气泡内出现表单：`input[type=url]`（placeholder `http://127.0.0.1:4151`）+ `input[type=password]`，提交按钮「连接」。
- 错误令牌：213ms 后气泡变「这次没能连接，改一下再试。」，表单内 `role=alert` 为「Agent 拒绝了管理令牌，请核对后重试。」，Main 侧 `error.code: auth-failed`、`phase: offline` —— 没有前进到已连接。
- 失败后表单仍可编辑（两个输入框 `readOnly: false`、提交按钮 `submitBusy: false`）。
- 改成正确令牌重试：215ms 到「已连接远端 Agent。继续」，`phase: live`。
- 连到的确实是本次隔离测试 Agent：`agentId e6ade3e7-c12f-43ff-abfc-28c2721a05d2`、`epoch 19a0aa19-6259-4216-a301-d5d0b4bce75f`，与夹具 `/api/snapshot` 一致。
- 成功后出现「继续」；**令牌提交后已清除**（`tokenLeft: null`）。
- 远端路径设置窗全程未出现（`sightings: 0`）。
- 退出应用后远端 Agent 仍在服务（这是预期：远端不归桌面管）。

### 重开（2 项）
- 重开沿用已保存选择：`host.deployment-choice` 为 `mode: remote`，Main 状态 `mode: remote`、`baseUrl http://127.0.0.1:4151`。
- 重开时不弹设置窗（`sightings: 0`）。

## 过程中排除的两个误判（都不算产品缺陷）

1. **候选包首次启动直接崩溃 `0x80000003`。** 根因是 `.cache/` 目录带 **Low 完整性级别**，复制进去的 `Pet.exe` 继承 Low IL，Chromium 沙箱在这种 IL 下会自杀。把整棵树 `icacls /setintegritylevel Medium /T` 后正常启动。同一份包复制到 `%TEMP%`（Medium IL）也能启动，交付版包复制到 `.cache/` 同样会崩 —— 与包内容无关。**这是验收环境问题，不是交付缺陷。**
2. **首轮 `remote/error-keeps-form-editable` 报 fail。** 脚本在提交进行中就去读表单，读到的是 `readOnly: true` + `submitBusy: true` 的忙碌态。改成等 `submitBusy === false` 后再断言即通过。同时修掉了 `wrong-token-shows-error` 的假通过：原判定拿「令牌」做子串，会被表单标签「管理令牌」命中；现改为只认 `role=alert` 文案或失败整句。

## 边界声明

- 只测了 Windows 便携版，未测源码 `pnpm dev` 模式与其他平台。
- 本地路径的失败分支（启动失败/连接失败/重试）本轮未构造；本次只覆盖成功路径，失败分支由 `first-run.test.ts` 单测覆盖。
- 远端失败用的是「错误令牌」这一种原因；超时、版本冲突、通道失败未逐一构造。
- 未验证 QQ 向导之后的实际接入流程（超出首用气泡范围）。
- 磁盘：验收期间 C 盘一度被测试副本写满（250G/250G），已清理；现在可用约 3G。后续跑大包请注意。

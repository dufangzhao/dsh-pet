# QA 新版首用气泡验收 — 准备状态与旧包自检（2026-11-26）

## 结论先行

新版气泡**尚未集成**：`apps/desktop/src/renderer/pet/` 下没有「继续」「更换部署方式」「管理令牌」等 PRD 新版文案，`dist/portable/` 里也没有 20261125.1 之后的候选包。因此本目录记录的是**验收脚本已就绪 + 用旧包自检判定逻辑**，不是新版验收结果。

## 隔离验收环境（已就绪）

| 项 | 值 |
| --- | --- |
| 测试 Agent 入口 | `apps/companion-service/src/main.ts`（`node --import tsx`，与既有测试 Agent 同路径） |
| 监听 | `http://127.0.0.1:4151`（脚本模式 `COMPANION_MODE=scripted`） |
| 数据目录 | `.cache/qa-remote-agent-20261126/data`（独立，不碰 `.companion-data`） |
| 临时令牌 | `.cache/qa-remote-agent-20261126/token`，64 字节随机十六进制 |
| 身份基线 | agentId `e6ade3e7-c12f-43ff-abfc-28c2721a05d2`，epoch `19a0aa19-6259-4216-a301-d5d0b4bce75f`，18 个插件 |
| 认证分支 | 正确令牌 → `{"ok":true,...}`；错误令牌 → `auth-failed`；无令牌 → `auth-failed` |
| 停机 | 写 `.cache/qa-remote-agent-20261126/stop` 触发 `COMPANION_STOP_FILE` 干净退出 |

未使用 `.cache/qq-live-win/agent`（旧测试 Agent，端口 4149 已不再监听，其 operator-token 与当前服务不匹配，实测返回 `auth-failed`）。未触碰用户日常资料。

## 验收脚本

`.cache/qa-first-use-acceptance-20261126.mjs <Pet.exe>`（临时件，不改产品代码）

每段用例各自 `mkdtemp` 空白资料、`--user-data-dir` 指向它、`chromiumSandbox:true`、env 白名单同 `Start Pet.cmd` 清理后的形态。临时资料落在 `.cache/qa-acceptance-profiles-20261126/`，证据目录只留结论 JSON 与截图。

覆盖：
1. **本地**：空白先问 → 点选前 `unset`/Agent `stopped`/无 `companion-agent` 目录 → 点本地 → 气泡出现进度 → 气泡到「已连接」 → 连接实际 `live` → 气泡给「继续」 → 继续后在气泡进 QQ 表单且设置窗仍隐藏 → 重复点击 → 设置页核对同一份状态 → 退出本地停机。
2. **远端**：空白 → 点远端 → 气泡内出现地址与令牌输入框（按输入框数量判定）→ 设置窗隐藏 → 填回环地址 + 错误令牌 → 出现错误且不推进 → 表单仍可编辑 → 换正确令牌重试 → 到「已连接」且 `live` → 连到测试 Agent 的身份（agentId 比对）→ 给「继续」→ 设置窗隐藏 → 令牌已清除 → 退出后测试 Agent 仍服务。
3. **重开**：已完成资料重开不再问部署方式，且保存的部署选择与预期一致。

判定遵循「找不到就记 `unavailable`，不记 `pass`」，避免新版未实现时被误判通过。

## 旧包自检结果（20261125.1，仅验证判定逻辑）

`counts {"pass":9,"fail":6,"unavailable":3}`

通过的基线项：空白先问、点选前不启动不落盘、连接实际 `live`、设置窗全程隐藏、重复点击、设置页读到同一份状态（`已连接 · 最后确认 00:42`）、退出本地停机、重开沿用保存的选择。

如实失败的新版项：气泡无进度、气泡不到「已连接」、气泡无「继续」、远端不在气泡内给输入框、远端点了会打开设置窗。这五条正是 PRD 第 2/3/4 条要新版补的。

## 等候选包

拿到 Chief 给的确切候选路径后，同一脚本直接跑，产出覆盖到本目录。届时补：远端错误认证的截图对照、QQ 表单在气泡内的实际字段、令牌清除的输入框值证据。

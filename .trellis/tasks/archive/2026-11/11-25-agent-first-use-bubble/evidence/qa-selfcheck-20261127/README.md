# QA 首用气泡验收 — 2026-11-27 环境复核与旧包自检

## 结论先行

**验收环境已复核可用，候选包仍缺。** 本轮没有新版气泡可验：独立工作树 `.cache/agent-first-use-ui-architect` 仍在 `b9a3f64`，只有 5 个 Backend 已验证的 Main/contracts 改动，`apps/desktop/src/renderer/pet/` 无新增气泡文案；`dist/portable/` 最新仍是 `windows-local-agent-20261125/`（2026-11-25 20:08）。因此本目录是**环境复核 + 判定逻辑自检**，不是新版验收结论。

## 环境复核（全部实测通过）

| 项 | 结果 |
| --- | --- |
| 隔离测试 Agent | `node --import tsx apps/companion-service/src/main.ts`，`127.0.0.1:4151`，scripted |
| 身份基线 | agentId `e6ade3e7-c12f-43ff-abfc-28c2721a05d2`，epoch `19a0aa19-6259-4216-a301-d5d0b4bce75f`，`status: ready` |
| 认证分支 | 正确令牌 → HTTP 200 + snapshot；错误令牌 → 401；无令牌 → 401 |
| 停机 | 写 `.cache/qa-remote-agent-20261126/stop` → `agent-exit.json` code 0，端口 4151 无监听，无残留 node 进程 |
| Playwright | `@playwright/test` 1.64.1 可用，`node --check` 脚本语法通过 |

## 旧包自检（20261125.1，只验证判定逻辑）

`counts {"pass":9,"fail":6,"unavailable":3}`，与 2026-11-26 自检结果一致。

**通过（基线，说明脚本判定未漂移）**：空白先问部署方式、点选前 `unset`/`localAgent.phase: stopped`/无 `companion-agent` 目录、连接实际 `live`、设置窗在本地路径全程隐藏、重复点击不重复提交、设置页读到同一份状态（`已连接 · 最后确认 10:03`）、退出后本地 Agent 停机（exit 0，无残留）、重开沿用已保存的 `local` 选择。

**如实失败（正是新版要补的 5 项）**：
1. `local/bubble-shows-progress` — 点选后气泡 209ms 内直接换成旧 QQ 邀请，无「正在启动/正在连接」。
2. `local/bubble-reaches-connected` — 气泡永不出现「已连接」（`state.phase` 已 `live`，是 UI 缺失不是连接失败）。
3. `local/bubble-offers-continue` — 无「继续」按钮，`buttons: []`。
4. `remote/bubble-offers-address-and-token` — 气泡内 0 个输入框。
5. `remote/settings-hidden-during-form` — 远端路径**打开了设置窗**（`visible: true`），违反 PRD「首次引导不打开设置页」。

**未实现**：`continue-opens-qq-form-in-bubble`、`wrong-token-shows-error`、`correct-token-reaches-connected`（前置控件不存在，记 `unavailable` 不记 pass）。

## 候选包就绪后的执行方式

```
node .cache/qa-first-use-acceptance-20261126.mjs "<新 Pet.exe 绝对路径>"
```

脚本按 `mkdtemp` 各自建立空白资料，不碰日常资料与正式包。需要新包路径；给出后我直接跑本地成功、远端失败后重试、气泡内 QQ、设置窗全程隐藏四段。

## 边界

- 本轮只启动过本脚本拉起的交付版实例与隔离测试 Agent，均已退出；未操作、未关闭用户正在运行的实例。
- 未改动产品代码；`.cache/qa-selfcheck-20261127.mjs` 仅把证据目录名换成本目录，其余与原验收脚本一致。

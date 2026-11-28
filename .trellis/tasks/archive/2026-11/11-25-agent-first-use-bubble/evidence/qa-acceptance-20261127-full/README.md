# QA 首用气泡实机验收 · 20261127.2（全量 51/51）

- 日期：2026-11-27
- 执行：QA
- 结论：**51 项 51 pass / 0 fail / 0 unavailable**，`settingsWindowSightings: []`（全程设置窗 0 次出现）
- 数据：`acceptance-v2.json`（`counts.pass = 51`，`startedAt 2026-11-27T05:53:40.366Z` → `finishedAt 2026-11-27T05:55:10.060Z`）
- 截图：21 张，与本文件同目录

## 被测交付包

| 项 | 值 |
| --- | --- |
| 可执行文件 | `dist/portable/windows-first-use-20261127/Pet.exe` |
| 版本 | `0.1.0-local-agent.20261127.2` |
| Pet.exe SHA-256 | `8e84549b05d27d44…` |
| 气泡渲染产物 | `resources/app/dist/renderer/pet/assets/index-tKY10Xiz.js`、`index-Bts1Uxyh.css` |
| 完整性级别 | Pet.exe = Medium，所在目录 = Low（启动前已逐个设 Medium 并读回） |

脚本：`.cache/qa-first-use-acceptance-v2.mjs`（9 段）。每个用例标注证据类型：`portable-package`（真机便携包行为）、`fault-injection`（仅在本脚本自建的临时资料内注入）、`fixture`（外部夹具事实）。

## 与初报的关系

初报 `evidence/qa-acceptance-20261127-2/`：49 项 47 pass / 2 fail。两处 fail 已确认都是**脚本判据缺陷，不是产品缺陷**，初报按原样保留：

1. `conflict/case-error` —— 选择器 `[data-testid="pet-first-run-form"] .pet-bubble__submit` 在冲突态命中两个按钮（「读取最新 Agent 地址」+ disabled 的「连接」），strict mode violation。Chief 真机确认：冲突先出「读取最新 Agent 地址」并禁用提交，正是预期行为。
2. `local/qq-guide-reaches-basic-form` —— 脚本只看到「NapCat 自动部署尚缺经核验的发行包」，没有继续点「启动本机接入」，因此停在向导的客户端选择步。

修正后的判据：

- 冲突段：等待「Agent 地址已在其他位置更新」或「读取最新」按钮出现，断言 `baseUrl` 仍为另一窗口推送的 `http://127.0.0.1:4152`、且「连接」按钮 `disabled === true`；随后点「读取最新 Agent 地址」→ 重填令牌 → 点「连接」。
- QQ 段：新增 `clickGuideButtonState(needle)` 返回 `'missing' | 'disabled' | 'clicked'` 三态（旧版只看 textContent，disabled 按钮也会被算成点到）；选完客户端若无输入框则点「启动本机接入」并等待，记录 `startHostClicked`。

## 分段结果

| 段 | 项数 | 覆盖 |
| --- | --- | --- |
| setup | 1 | 隔离测试 Agent 可达且身份一致 |
| local | 14 | 空白先问 → 本地启动 → 已连接 → 继续 → 气泡内 QQ 向导 → AppID 表单 → 退出停 Agent |
| skip | 2 | QQ 邀请跳过不开向导 |
| localfail | 6 | 本地启动失败（permission-denied）→ 重试恢复 |
| remote2local | 6 | 远端失败 → 改选本地 → 重试恢复 |
| remote | 14 | 地址+令牌表单、错令牌、正确令牌、重复提交、身份、退出后远端仍服务 |
| collapse | 2 | 收起后令牌不残留 |
| conflict | 4 | 跨窗配置版本冲突不覆盖、提示、读取最新后恢复 |
| reopen | 2 | 重开沿用已保存选择、不弹设置窗 |

## 关键证据值

### 本地路径

- `bubble-shows-progress`：点击后 1014ms 出现「正在启动本地 Agent…」
- `bubble-reaches-connected`：5061ms 到「已连接本地 Agent。继续」，`phase: 'live'`、`localPhase: 'running'`
- `single-agent-process-after-double-click`：`childPids: [33532]`，只有一个子进程
- `quit-stops-owned-agent`：`exitCode: 0`，退出后 `stillAlive: []`
- `settings-shows-same-connection`：设置页「已连接 · 最后确认 13:53」，`connectionId: fc7a3f68-917c-479e-a208-4652cd1a7ae0` 在设置窗与气泡两侧相等

### QQ 交接

- `continue-shows-qq-invitation-first`：文案「要在 QQ 上继续聊天吗？ 打开 QQ 接入设置」，动作按钮只有「打开 QQ 接入设置」
- `qq-accept-opens-guide-in-bubble`：点「打开 QQ 接入设置」2ms 后，同一气泡内出现「QQ 接入向导」，文本「想用哪个客户端接入 QQ？官方 QQ 机器人NapCatSnowLuma已有 OneBot 客户端稍后再说」
- `qq-guide-reaches-basic-form`：`pickedClient: '官方 QQ 机器人'`、`startHostClicked: 'clicked'`、`waitedMs: 13393`，得到 1 个输入框、按钮 `["更换客户端", "保存 AppID", "稍后再说"]`，文本「官方 QQ 机器人更换客户端未启用AppID保存 AppID稍后再说」——与 Chief 真机看到的 AppID 表单一致

### 本地启动失败与恢复

故障注入：在自建资料目录下把 `<userData>/companion-agent` 放成同名普通文件，使 Agent 启动返回 `permission-denied`。

- `start-failure-surfaces`：2510ms 出「本地 Agent 没能启动。重试启动改用远端 Agent没有获得授权」，`localPhase: 'failed'`、`localError: 'permission-denied'`、`failureStage: 'start'`
- `start-failure-not-stuck-in-progress`：失败后文案不再含「正在启动」，稳定在「本地 Agent 没能启动。重试启动改用远端 Agent没有获得授权」
- `start-failure-offers-retry-and-switch`：两个按钮「重试启动」「改用远端 Agent」，均 enabled、非 busy
- `retry-after-failure-recovers`：点「重试启动」3016ms 后 `phase: 'live'`
- `retry-starts-exactly-one-agent`：`childPids: [21212]`，重试没有留下双进程

### 远端路径

- `wrong-token-shows-error`：219ms 出「Agent 拒绝了管理令牌，请核对后重试。」，`errorCode: 'auth'`、`phase: 'offline'` 不前进
- `connected-to-test-agent-identity`：`agentId e6ade3e7-c12f-43ff-abfc-28c2721a05d2`、`epoch 19a0aa19-6259-4216-a301-d5d0b4bce75f`，与夹具完全一致
- `remote-agent-still-serves-after-quit`：`exitCode: 0`，退出后远端仍 200
- `token-cleared-when-address-changes`：改地址前 `token-to-be-cleared-by-address-edit`，改后为空串
- `token-cleared-after-submit`：提交后 `tokenLeft: null`
- `double-submit-single-connection`：连续提交后稳定在「已连接远端 Agent。继续」，只有一个 `connectionId c38102e1-…`

### 远端 → 本地

- `no-unusable-reconnect-choice`：按钮只有「重试启动」「改用远端 Agent」。pet 角色调用 reconnect 会被 `companion-agent-request.ts` 的 IPC 白名单拒绝（只允许 console），所以气泡本就不该给这个按钮
- `remote-auth-failure-first`：改选本地前先复现远端认证失败，215ms 出「Agent 拒绝了管理令牌，请核对后重试。」、`errorCode: 'auth-failed'`
- `token-cleared-when-switching-mode`：切到本地后原令牌串变空，远端地址输入框保留 `http://127.0.0.1:4151`、密码框为空
- `switch-then-retry-recovers`：2341ms 后 `phase: 'live'`

### 令牌与重开

- `token-absent-after-collapse`：收起前输入 `token-that-must-not-survive-collapse`，收起后 `passwordInputs: 0`、`secretInHtml: false`
- `reopen/keeps-saved-choice`：沿用 `mode: 'remote'`，不弹设置窗
- `skip/qq-skip-keeps-guide-closed`：`skipVia: 'dismiss-button'`，跳过后无向导、无表单

### 跨窗冲突

- `other-window-pushed-new-endpoint`：另一窗口把地址推到 `http://127.0.0.1:4152`
- `draft-revision-conflict-not-overwritten`：提交后 9ms 内 `baseUrlAfterSubmit` 仍为 `http://127.0.0.1:4152`（本窗草稿想要的 4151 未被写入），`connectDisabled: true`，按钮为「读取最新 Agent 地址」（enabled）+「连接」（disabled）
- `conflict-surfaces-a-message`：表单错误与 alert 同为「Agent 地址已在其他位置更新。请先读取最新地址，再确认要连接的地址并重新输入令牌。」
- `reread-then-connect-recovers`：点「读取最新 Agent 地址」→ 重填令牌 → 点「连接」，220ms 后 `phase: 'live'`、`baseUrl: 'http://127.0.0.1:4151'`（该段单跑时为 210ms，同样通过）

## 隔离方式

- 每个段使用全新空白 userData 目录（`.cache/qa-acceptance-profiles-v2/`），不复用用户真实资料
- 远端夹具：`.cache/qa-remote-agent-20261126` 起在 `127.0.0.1:4151`，`/api/snapshot` 实测正确令牌 200、错误令牌 401、无令牌 401；`4152` 拒绝连接（用于冲突段）
- 故障注入只改自建资料内的文件，不碰产品代码、不改安装目录
- 全部段结束后核对无残留进程

## 未覆盖 / 已知限制

- `failureStage: 'connect'`（启动成功但连接失败）在便携包内无安全构造通道，未覆盖
- 远端超时（非认证失败）未覆盖
- QQ 接入在「保存 AppID」之后的流程未覆盖，本轮只验到 AppID 表单出现
- 上述限制均记为未覆盖，不计入 pass

## 判定说明

- 所有断言绑定真正要证明的字段（状态对象、进程列表、DOM 输入类型），不靠文案子串兜底；`wrong-token-shows-error` 已排除被表单标签「管理令牌」命中的假通过
- 设置窗出现次数用 200ms/500ms 相位采样统计，全程 0 次
- 缺实现记 unavailable，不记 pass；本轮无 unavailable

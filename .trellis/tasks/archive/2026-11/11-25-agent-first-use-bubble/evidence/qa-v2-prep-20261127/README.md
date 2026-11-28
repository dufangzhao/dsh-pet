# 首用气泡 v2 复验准备（2026-11-27，QA）

## 结论先行

- v2 复验脚本已就绪：`C:/Users/kingBZ/Documents/DeepSeek-WorkSpace/Projects/dsh-pet/.cache/qa-first-use-acceptance-v2.mjs`，9 段、47 项判定，`node --check` 通过。
- 旧包上跑了一次**全量自检**（`evidence/qa-v2-fullrun-oldpkg/`，46 项：36 pass / 4 fail / 6 unavailable），证明脚本在完整流程里能跑到底、失败项都指向真实缺口而不是脚本崩溃。
- 已在**旧候选包 `0.1.0-local-agent.20261127.1`** 上做了反向对照：Architect 报的 5 条缺口里有 4 条被新判据真实抓出（bug#1 本地失败卡进度 + 不可用重连、bug#4 改址不清令牌、bug#5 继续直接开向导、bug#2 跨窗草稿覆盖他人配置），bug#3 的「重复提交」侧在旧包上表现为通过（旧包本来就有 `inFlight` 防重入），改选清令牌侧在旧包上因失败态没有按钮而记 `unavailable`。
- 旧包自检中暴露并已修掉 4 处**脚本自身**的判定缺陷（见「脚本修正记录」），都不是产品问题。
- 仍未做的：修复版新包尚未存在，9 段全跑与新包身份取证要等包。

## 所验对象（旧包，仅作反向对照基线）

| 项 | 值 |
| --- | --- |
| 包路径 | `.cache/agent-first-use-ui-architect/dist/portable/windows-first-run-20261127/Pet.exe` |
| 版本 | `0.1.0-local-agent.20261127.1` |
| Pet.exe sha256 | `8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59` |
| pet 渲染层 | `resources/app/dist/renderer/pet/assets/index-DYF1DkDu.js` sha256 `895dff17e04739d49783a24299247b342dce10978957e52e18a5756c639f2450` |
| pet 样式 | `index-DThEwTxX.css` sha256 `6e590fc312be2759b6ee1520b260eb20b153fc5cd81a88dcf4103643e77d26da` |

基线证据（不得被覆盖）：`evidence/qa-acceptance-20261127/`，28 项全通过。

## 可直接运行的命令

```bash
cd /c/Users/kingBZ/Documents/DeepSeek-WorkSpace/Projects/dsh-pet

# 0) 远端夹具（必须先起，且必须是受管后台任务，脱离会话的进程会立刻消失）
cd .cache/qa-remote-agent-20261126 && rm -f stop agent-exit.json && node start-agent.mjs   # run_in_background
# 验证：correct=200 / wrong=401 / none=401

# 1) 全量 47 项（新包到手后就用这一条）
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe 路径> qa-acceptance-v2-<日期>

# 2) 分段冒烟
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe> <name> --only=local,skip
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe> <name> --only=localfail
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe> <name> --only=remote2local
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe> <name> --only=remote,collapse
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe> <name> --only=conflict
node .cache/qa-first-use-acceptance-v2.mjs <Pet.exe> <name> --only=local,reopen
```

- evidence 落 `.trellis/tasks/archive/2026-11/11-25-agent-first-use-bubble/evidence/<name>/`，主文件 `acceptance-v2.json`（`schema: qa-first-use-acceptance-v2`），含每项 `status/detail/evidenceType`。
- 资料目录 `.cache/qa-acceptance-profiles-v2/`，每段各自 `mkdtemp` 一份全新资料，段与段之间不共用。
- `--only=reopen` 必须跟在 `local` 或 `remote` 后面（否则没有已保存选择可复用，脚本记 `unavailable` 并说明原因）。
- `conflict` 段是唯一会故意打开设置窗的段（设置页是唯一能推进 Main 配置版本的通道），它不参与「设置窗全程隐藏」判定。

## 9 段用例与证据类型

| 段 | 项数 | 证据类型 | 覆盖 |
| --- | --- | --- | --- |
| `setup` | 1 | fixture | 隔离远端 Agent 可达 |
| `local` | 12 | portable-package | 空白问部署方式、两模式、未选不启动、进度文案、真实 live、单进程、继续、设置窗隐藏、**继续先出 QQ 邀请**、**接受后气泡内开向导**、接受后设置窗仍隐藏、退出停掉自有 Agent |
| `skip` | 2 | portable-package | **跳过邀请不开向导**、设置窗隐藏 |
| `localfail` | 6 | fault-injection | 启动失败浮现、不卡进度、给重试+改选、重试恢复、只起一个 Agent、设置窗隐藏 |
| `remote2local` | 6 | fault-injection | 远端认证失败、**远端快照残留时改选本地仍显示真实失败**、**不给不可用的「重新连接」**、**改选清令牌**、重试恢复、设置窗隐藏 |
| `remote` | 13 | portable-package | 地址+令牌表单、字段顺序、**改址清令牌**、错令牌报错、不前进、可继续编辑、改对后 live、**重复提交只连一次**、身份一致、继续、提交后清令牌、设置窗隐藏、退出后夹具仍服务 |
| `collapse` | 2 | portable-package | **收起后令牌不残留**（密码框数为 0 且 DOM 无密钥串）、设置窗隐藏 |
| `conflict` | 3 | portable-package | 另一窗口推新地址、**气泡草稿不覆盖它**、冲突有提示 |
| `reopen` | 2 | portable-package | 沿用已保存选择、重开不开设置窗 |

## 旧包反向对照结果（非新包结论）

| 段 | 结果（全量自检那次） | 抓到的缺口 |
| --- | --- | --- |
| `setup` | 1 pass | — |
| `local` | 10 pass / 1 fail / 1 unavailable | FAIL `continue-shows-qq-invitation-first`：点「继续」25.2s 内无邀请文案，向导已直接打开（bug#5）。UNAVAILABLE `qq-accept-opens-guide-in-bubble`：旧包没有邀请气泡 |
| `skip` | 1 unavailable | 未出现 QQ 邀请，无从跳过 |
| `localfail` | 6 pass | — |
| `remote2local` | 2 pass / 1 fail / 3 unavailable | FAIL `remote-snapshot-then-local-failure`：`localPhase:'failed'`、`localError:'permission-denied'`，气泡却仍显示「正在启动本地 Agent…」，且 `buttons:[]`（bug#1 的两半）；UNAVAILABLE `no-unusable-reconnect-choice`（失败态零按钮，无法判断）、改选清令牌、重试恢复 |
| `remote` | 12 pass / 1 fail | FAIL `token-cleared-when-address-changes`：改址后密码框仍是 `token-to-be-cleared-by-address-edit`（bug#4） |
| `collapse` | 2 pass | — |
| `conflict` | 1 pass / 1 fail / 1 unavailable | FAIL `draft-revision-conflict-not-overwritten`：气泡用新版本号把地址改回 `http://127.0.0.1:4151`，覆盖了另一窗口写的 `:4152`（bug#2）；UNAVAILABLE 冲突提示：无提示，被静默重绑 |
| `reopen` | 2 pass | — |

合计 46 项（`skip` 段因没有邀请只落到 1 项）：36 pass / 4 fail / 6 unavailable。四个 fail 全部对应 Architect 已报的缺口，没有一条是脚本崩溃或误判。

## 脚本修正记录（旧包自检暴露，均为脚本缺陷）

1. **进程计数假失败**。最初用 `ParentProcessId=<Pet.exe pid>` 过滤拿到空数组，改用全局命令行扫描又数到 2 个（把 DSH 自己的 `dsh-subprocess-local` 也算进去）。改为 `agentChildPids(app)`：从 `app.process().pid` 沿 `ParentProcessId` 走 6 层进程树，只认 `Name -eq 'Pet.exe'` 且命令行含 `local-agent` 与 `main.mjs` 的节点。
2. **`bubble-shows-progress` 时序被污染**。第二次连点用默认 15s 超时，按钮已消失时把「点后多久出现进度」拖成 30271ms 假失败。改为 `.click({timeout: 800})`。
3. **零按钮列表被误判为通过**。`no-unusable-reconnect-choice` 原本只断言「按钮里没有『重新连接』」，空列表会空真通过；改为零按钮记 `unavailable` 并注明「失败态没有任何按钮，无法判断」。
4. **改选清令牌的观察点放错段**。原本放在 `remote` 段里「切到本地再切回远端」，但旧包切到本地后没有回远端的入口，只会得到 `unavailable`；改为在 `remote2local` 段里利用真实存在的「改用远端 Agent」按钮观察，失败态无按钮时如实记 `unavailable`。

## 故障注入方式（只动自建资料，不改产品代码）

- `setStartFault(profile)`：在 `<profile>/companion-agent` 位置写一个同名普通文件。`openPrivateDirectory`（`packages/local-host/src/rendezvous.ts:94-111`）会抛 `permission-denied`，本地「启动失败」分支在便携包内真实可达；`clearStartFault()` 移除后重试即可恢复。已实测：`localPhase:'failed'`、`localError:'permission-denied'`、`failureStage:'start'`。
- `otherUrl = 'http://127.0.0.1:4152'`（无人监听），只用于跨窗冲突段制造「另一窗口写了别的地址」。

## 仍待新版的项目

1. 修复版新包路径与身份（版本、Pet.exe 与 pet bundle 的 sha256、mtime）——没有包就无法跑 8 段全量。
2. 本地**连接**失败（`failureStage:'connect'`，进程起得来但连不上）目前只有单测覆盖，便携包里没有安全的构造通道；`localfail` 只覆盖了 `failureStage:'start'`。
3. 远端超时、版本冲突、通道失败等失败原因未逐一构造，`remote` 段只用错误令牌。
4. QQ 接受后的实际接入流程（选客户端、扫码/配置）未测，只测到气泡内向导打开。
5. 跨窗冲突的「冲突有提示」在旧包上无可观测提示；新版若改为静默重绑版本，此项会一直是 `unavailable`，需要 Frontend 明确期望文案才能变成可判定项。

## 边界

- 只测 Windows 便携版，不覆盖 macOS/Linux、源码直跑。
- 只用自建全新资料目录，不触碰日常资料；不关闭用户正在运行的实例。
- `conflict` 段为构造跨窗写入必须打开设置窗，其余各段的「设置窗全程隐藏」均为 200ms 采样、0 次目击。
- 旧包结果仅作反向对照，不能当作新版结论。

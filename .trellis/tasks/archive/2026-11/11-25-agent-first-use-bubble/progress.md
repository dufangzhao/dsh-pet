# 进展

- 2026-11-25。正式便携版 `0.1.0-local-agent.20261125.1` 已验证可启动。先前验收看到了空白资料的两种部署方式，本地可连接，远端需到设置页。此次轮查两份临时资料时已处于本地模式，未记录从待选择进入本地的动作。新任务已进入实施。Backend 负责 Main 连接桥，Frontend 负责气泡流程，QA 负责空白资料的 Windows 复现与新版用例。
- 2026-11-25。用户明确要求首次引导全程在气泡，下一项配置的必填信息也在气泡里填完。现有 QQ 邀请会打开设置页，改为进入桌宠已有的 QQ 向导。验收增加设置窗全程保持隐藏。
- 2026-11-25。Frontend 返回上游额度耗尽，核对前端工作区无改动。气泡界面与前端回归交由 Architect 接手。
- 2026-11-25。用户将 Frontend 切到可用的 Claude Sonnet 5.5。核对前端源码与验收用例未见新改动后，renderer 实现交回 Frontend，Architect 改为只读审查。
- 2026-11-25。收到 Architect 一条 Claude Opus 5.5 调用失败的回执，预检压缩后上下文仍超出模型窗口。本条未产出审查结论。
- 2026-11-25。Architect 另一条审查调用返回 `AUTH`，仍待审查结论。
- 2026-11-25。Frontend 一条调用返回 `AUTH`。核对 renderer 与前端用例未见改动，待可用 Claude 连接继续实现。
- 上一版[启动和连接验收](../11-23-agent-connection-and-startup-timeout/progress.md)保留现有行为的截图与时间。
- 2026-11-25（QA）。交付版空白资料基线跑完，记录与截图见 [evidence/qa-baseline-20261125](evidence/qa-baseline-20261125/README.md)。首用静置通过：先问部署方式、点选前 `unset` 且本地 Agent `stopped`、静置 12 秒不落盘、设置窗不可见、选项键盘可达。点「自动部署本地 Agent」后选择落盘 local、Agent 起为 `running`、设置窗仍未打开，但气泡在 **209ms** 就换成既有 QQ 邀请，而连接要到 **~5682ms** 才 `live`，中途无「正在启动/正在连接/已连接」，也没有「继续」按钮 —— PRD 第 2 条在本版不通过，需 Frontend 新版气泡集成后再验。
- 2026-11-26（QA）。新版验收环境已备好并自检，见 [evidence/qa-acceptance-20261126](evidence/qa-acceptance-20261126/README.md)。隔离测试 Agent 走 `apps/companion-service/src/main.ts`（`node --import tsx`），监听 `127.0.0.1:4151`、脚本模式、独立数据目录 `.cache/qa-remote-agent-20261126/data`、64 字节临时令牌，身份基线 agentId `e6ade3e7-…`、epoch `19a0aa19-…`；正确/错误/无令牌三种认证分支已实测。验收脚本 `qa-first-use-acceptance-20261126.mjs` 覆盖本地、远端（先错后对）、重开三段，缺实现时记 `unavailable` 而非通过。用交付版 20261125.1 自检 `pass 9 / fail 6 / unavailable 3`：基线项全过，新版五项（气泡进度、已连接、继续、远端气泡内输入、远端不弹设置窗）如实失败。源码 `renderer/pet/` 仍无新版文案，`dist/portable/` 无 20261125.1 之后候选包，等候选路径后同脚本直接跑。
- 2026-11-25（QA）。旧版点 QQ 邀请后设置窗由隐藏变为可见，气泡未继续。`local-host.browser.mjs` 22 项、`companion-local-host-windows.mjs` 5 项通过。`qq-onboarding.browser.mjs` 与 `qq-status.browser.mjs` 注入的 Companion 测试桩缺部署选择接口，读取订阅时产生 `TypeError: e?.onDeploymentChoiceChanged is not a function`。真实 preload 包含该订阅。已同步给 Frontend，随改版修复测试桩与气泡交接断言。
- 2026-11-25。仓库根目录 [Windows 启动入口](../../../../../README.md#windows-启动入口) 集中说明正式便携包、空白资料验收、源码开发和界面预览。
- 2026-11-25（QA）。首用双击脚本两次启动了交付版，分别创建 `%TEMP%\pet-first-use-171322826211304` 与 `%TEMP%\pet-first-use-171712617129066`，均显示部署选择且本地 Agent 未启动。[入口验收与截图](../../../../../qa/first-use-entry/README.md)。
- 2026-11-25（Backend）。可信 pet 顶层窗口可在 Main 已应用远端部署时调用现有 `CompanionView.connect({ expectedRevision, baseUrl, token })`。回环服务用例覆盖错误令牌 `offline/auth-failed`、旧配置版本 `conflict`、正确重试 `live` 与设置页读回。定向桌面 45 项、contracts 382 项通过，两包类型、ESLint、Prettier 及差异检查通过。改动留在工作树，待整合前端与新版实包验收。
- 2026-11-26。Harness 重启中断的是上一版的独立 Companion 验证，启动、鉴权和停机证据已归档。新版打包前置已核对，Electron 45.0.0 为原生 Windows x64，pnpm 11.24.0 的实体入口为 `D:/Study/node-v24.18.0/node_modules/pnpm/bin/pnpm.mjs`。待前端就绪后只将本任务的产品变更纳入独立源码快照。
- 2026-11-26。核对本地失败文案时发现，Main 将进程启动失败和服务就绪后连接失败都发布为 `localAgent.phase: 'failed'`，错误码可能相同。Backend 接手确定同一次尝试的失败阶段，并核对重试行为。
- 2026-11-26。Frontend 会话长时间停在分段切换，气泡实现交由同样使用 Claude Sonnet 5.5 的 Architect 接手，Frontend 已确认停止本轮实现，待候选包进行界面审查。随后又收到一条 `AUTH` 调用失败回执，暂未产出界面审查。Architect 在独立工作树 `.cache/agent-first-use-ui-architect` 实现，基线 `b9a3f64`，已同步连接契约和通过定向回归的后端补丁，并完成 Windows 锁定依赖安装。
- 2026-11-26（Backend）。`localAgent.failureStage` 在启动或就绪失败时为 `start`，在就绪后首次认证连接失败时为 `connect`。字段缺省时显示通用本地 Agent 错误。沿用 `setDeploymentChoice('local')` 重试，进入 `starting` 时清除旧失败阶段，成功后为 `running` 与 `live`。桌面定向回归 46 项、contracts 382 项通过，两包类型、ESLint、Prettier 和差异检查通过。
- 2026-11-26。Architect 的 Claude Sonnet 5.5 调用也返回 `AUTH`。独立工作树在 renderer、scripts 和 qa 下未见改动。后端补丁和 QA 验收方案已就绪，气泡实现等待可用的前端模型。
- 2026-11-26 晚。用户选择继续用 Claude 实现首用气泡。复查独立工作树仍在 `b9a3f64`，保留 5 个已验证的 Main 和契约文件改动。已将任务发给使用 Claude Sonnet 5.5 的 Architect，沿用现有工作树，待本次实现结果。22:43 复查，Architect 显示正在切换会话分段，主仓和独立工作树均未见气泡实现改动，尚无新版 Windows 候选包。
- 2026-11-26 23:31。Architect 已在第 49 段恢复回复，表示等待任务。复查独立工作树仍只有五个现有后端与契约文件改动。已在当前分段发送包含规格、工作树和验收边界的前端实现任务，继续使用 Claude Sonnet 5.5。
- 2026-11-26 23:47。Architect 回到架构审查角色，未提交气泡实现。复查独立工作树仍无 renderer 改动，已将实现交回使用 Claude Sonnet 5.5 的 Frontend，沿用同一个独立工作树和验收标准。
- 2026-11-27 00:32。Frontend 的 `magpie-anthropic/api/claude-sonnet-5-5` 再次返回 `AUTH`，独立工作树无新的前端改动。当前等待可用的 Claude 路由。
- 2026-11-27 00:42。用户重启后要求继续开发，并在「桌宠开发协作」群交流。复查仍只有五个已验证的后端与契约改动。已将 Architect 和 QA 加入现有群，群内分派 Frontend 继续实现，Backend 按需处理接口，随后由 Architect 审查、QA 与 Chief 验收 Windows 候选包。群聊回合中 Frontend 的 Claude Sonnet 5.5 仍返回 `AUTH`。
- 2026-11-27。另用本机 Claude Code 2.1.78 在空白目录发起最小请求，实际调用在现有用户配置下返回 HTTP 401。开发协作继续由「桌宠开发协作」群承接。
- 2026-11-27。用户尝试给 Frontend 切换 DeepSeek 后，已在「桌宠开发协作」第 47 条交接同一份气泡任务。用户的切换操作出现 Remote 状态探测超时。复查 Frontend 的已保存和已生效模型仍是 `magpie-anthropic/api/claude-sonnet-5-5`。Remote 0.6.8 在转发 DS Bot 请求前等待本机状态，10 秒超时会终止该次操作。群聊交接回合结束时 Frontend 未回复，独立工作树仍只有五个原有 Main 与契约改动。当前等待 Frontend 模型切换实际生效后继续开发。
- 2026-11-27。用户已成功切换 Frontend 模型，团队名册回读为 `magpie/group/deepseek-v4.1-flash`。复查独立工作树以 `b9a3f64` 为基线，保留五个后端与契约改动。已在「桌宠开发协作」群恢复分工。Frontend 继续完成气泡，Backend 支持接口联调，Architect 在改动就绪后审查，QA 先核对验收入口和远端夹具，再按空白资料验证候选包。
- 2026-11-27（QA）。复核 Windows 首用验收入口与隔离远端夹具，均可用：`qa/first-use-entry` 双击入口指向交付版 `windows-local-agent-20261125`，脚本 `.cache/qa-first-use-acceptance-20261126.mjs` 语法通过、Playwright 1.64.1 就位；隔离测试 Agent 以 `node --import tsx apps/companion-service/src/main.ts` 起在 `127.0.0.1:4151`，身份仍为 agentId `e6ade3e7-…`、epoch `19a0aa19-…`，正确/错误/无令牌三种认证分支实测 200/401/401，写 stop 文件后退出码 0、端口释放、无残留进程。用交付版 20261125.1 重跑自检得 `pass 9 / fail 6 / unavailable 3`，与 11-26 一致，判定逻辑未漂移；新版五项（气泡进度、已连接、继续、远端气泡内输入、远端不弹设置窗）仍如实失败，其中远端路径实测会打开设置窗。独立工作树仍在 `b9a3f64` 无 renderer 改动，`dist/portable/` 无候选包，等 Frontend 落地后打包再按空白资料跑四段。记录见 [evidence/qa-selfcheck-20261127](evidence/qa-selfcheck-20261127/README.md)。
- 2026-11-27。Frontend 已在群内确认接手。Backend 明确本地重试复用 `setDeploymentChoice('local')`，远端用最新 `configRevision` 提交；远端认证或网络失败可能返回 `ok: true` 和 `phase: 'offline'`，两条路径均须确认当前连接进入 `live` 才能继续。Architect 本轮调用返回 `AUTH`，前端实现继续进行。Chief 在候选就绪后负责补上异步状态、重试和 QQ 交接审查。
- 2026-11-27。用户已切换 Architect 模型，团队名册回读为 `magpie-responses/codex/gpt-6.2-sol`。已核对独立工作树的首用气泡改动及候选入口 `.cache/agent-first-use-ui-architect/dist/portable/windows-first-run-20261127/Pet.exe`。Frontend 在群内报告类型检查、单测和双窗口浏览器测试通过，正在用空白资料点验候选包。已在「桌宠开发协作」重新分派 Architect 审查，并向 QA 交接候选路径。Architect 已用新模型在群内回复，开始核对本地、远端到 QQ 的调用链。QA 已确认候选入口，正在适配新版气泡的验收定位，待 Frontend 定稿后按 Windows 首用入口复验。
- 2026-11-27（QA）。候选包 `windows-first-run-20261127`（`0.1.0-local-agent.20261127.1`）验收：**28/28 通过**，证据 [evidence/qa-acceptance-20261127](evidence/qa-acceptance-20261127/README.md)。本地路径 14 项（空白先问、点选前不动、212ms 出「正在启动本地 Agent…」、4614ms 到「已连接本地 Agent。」且 phase live、只给「继续」、点继续在同一气泡开 QQ 向导、设置窗 200ms 采样 0 次出现、重复点只生效一次、设置页同状态「已连接 · 最后确认 11:58」、退出停自有 Agent）；远端 11 项（气泡内 url+password 表单、错令牌 213ms 出「Agent 拒绝了管理令牌，请核对后重试。」且 phase offline 不前进、失败后表单可编辑、改对令牌 215ms 连上测试 Agent `e6ade3e7-…`、令牌提交后清空、设置窗 0 次、退出后远端仍服务）；重开 2 项（沿用 remote 选择、不弹设置窗）。过程中排除两个误判：候选包在 `.cache/` 下启动崩溃 `0x80000003` 是目录继承 Low 完整性级别所致（`icacls /setintegritylevel Medium /T` 后正常，与包无关）；`error-keeps-form-editable` 首轮失败是脚本在提交中读表单。另修掉 `wrong-token-shows-error` 的假通过（原判定含「令牌」子串，被表单标签「管理令牌」命中）。
- 2026-11-27。Chief 核对旧候选包的 `Pet.exe` 与气泡渲染产物 SHA-256，均与 QA 证据一致。仓库的 [首次体验入口](<../../../../../qa/Start Pet First Use.cmd>) 仍指向正式版 `20261125.1`，文件使用 CRLF。候选改动在独立工作树，保留当前正式入口供日常使用。
- 2026-11-27。架构审查确认四组待修行为：本地启动错误与掉线重试、远端草稿版本与成功回执、部署选择和连接互斥及令牌清除、连接后先展示可选 QQ 邀请。Backend 和 Frontend 在同一独立工作树各自负责 Main 与 renderer。QA 准备补验失败恢复、跨窗冲突、重复提交、令牌清除和 QQ 接受与跳过。修复后的构建须重新实测。
- 2026-11-27（Backend）。`setDeploymentChoice('local')` 已覆盖自有 Agent 仍运行时的本地掉线重连。复用原进程和 `connectionId`，合并重试中的重复请求，保持恢复后的 `live`。从远端改选本地后，旧远端快照可能短暂保留。气泡根据已保存的本地部署以及 `localAgent.failureStage` 显示首次失败，运行后掉线使用 `state.error`。Backend 已同步 Frontend，报告 47 项定向测试及桌面类型、ESLint、格式检查通过。Chief 复跑控制器 27 项通过，已核对 Main 差异检查。待集成后用新版 Windows 便携包实测。

## 2026-11-27（QA）v2 复验准备

- 新增 `.cache/qa-first-use-acceptance-v2.mjs`（9 段 47 项，`node --check` 通过），证据类型逐项标注 `portable-package` / `fault-injection` / `fixture`。
- 新增覆盖：继续先出 QQ 邀请、接受后气泡内开向导、跳过不开向导、本地启动失败→重试、远端失败后改选本地、跨窗配置版本冲突、重复提交、改址/改选/收起清令牌。
- 故障注入只动自建资料：`<userData>/companion-agent` 放同名普通文件 → `permission-denied` → 本地启动失败分支真实可达。
- 在旧包 `0.1.0-local-agent.20261127.1` 上做反向对照，Architect 报的 bug#1/#2/#4/#5 均被新判据真实抓出（bug#3 重复提交侧旧包本就通过）。
- 修掉 4 处脚本自身缺陷：进程树计数、进度测量时序、零按钮空真通过、改选清令牌观察点错段。
- 全量自检（旧包）：`evidence/qa-v2-fullrun-oldpkg/`，46 项 36 pass / 4 fail / 6 unavailable，四个 fail 与 Architect 已报缺口一一对应。
- 证据与说明：`evidence/qa-v2-prep-20261127/README.md`。基线 `evidence/qa-acceptance-20261127/`（28 项）保留不动。
- 仍待新版：新包身份与 9 段全量、`failureStage:'connect'`（便携包内无安全构造通道）、远端超时/版本冲突、QQ 接入后续、冲突提示文案期望。

- 2026-11-27。Frontend 卡在 Windows `launch_app`，第 76 条审查修正尚未落盘。因 C 盘余量约 2.3 GB，Chief 在 `D:/dsh-pet-worktrees/agent-first-use-review-fix-20261127` 从 `b9a3f64` 建临时工作树，带入旧候选 renderer 和最新 Main 补丁，Main 补丁的 SHA-256 比对一致。已交 Architect 继续 renderer 回归修正并通知 Frontend 结束旧候选点验后回报。正式包和验收证据仍在项目目录交付。

- 2026-11-27（Architect）。复核工作树已完成本地失败及重试、远端草稿冲突和连接身份、重复提交、令牌清除、QQ 邀请接受与跳过的修正。桌面构建、类型、ESLint 和改动文件格式通过，85 项定向测试及 38 项 Edge 场景通过。Edge 使用测试桥接，结果不能代替便携包点验。冲突提示为「Agent 地址已在其他位置更新。请先读取最新地址，再确认要连接的地址并重新输入令牌。」恢复按钮为「读取最新 Agent 地址」。
- 2026-11-27（Chief）。已从 `b9a3f64` 加本轮未提交改动打出 Windows x64 候选版本 `0.1.0-local-agent.20261127.2`，目录 `dist/portable/windows-first-use-20261127`。源码快照 SHA-256 `2bd858d28dc997b40530835b6187e14d0292d390cd11273f1dd79244c533c3be`，清单列出 3951 个文件。包内 16 个二进制原先继承 Low 完整性标签，已逐个设为 Medium 并读回。QA 正在对这一目录跑实机回归。

## 2026-11-27（QA）v2 全量验收：51/51 通过

- 候选包 `dist/portable/windows-first-use-20261127/Pet.exe`（`0.1.0-local-agent.20261127.2`，Pet.exe SHA-256 前缀 `8e84549b05d27d44`，渲染产物 `index-tKY10Xiz.js` + `index-Bts1Uxyh.css`）在全新空白资料下 9 段 **51 项全部 pass / 0 fail / 0 unavailable**，设置窗全程 0 次出现。证据与截图见 [evidence/qa-acceptance-20261127-full](evidence/qa-acceptance-20261127-full/README.md)。
- 初报 49 项 47 pass / 2 fail 原样保留在 [evidence/qa-acceptance-20261127-2](evidence/qa-acceptance-20261127-2/)。两处 fail 均为脚本判据缺陷、非产品缺陷：冲突态表单同时存在「读取最新 Agent 地址」与 disabled 的「连接」导致选择器 strict mode violation；QQ 段脚本选完客户端后没点「启动本机接入」就断言输入框。修正判据后针对两段复跑，再跑全量。
- 关键实测：本地点击后 1014ms 出「正在启动本地 Agent…」、5061ms 到「已连接本地 Agent。继续」且 `phase: 'live'`；双击只起一个 Agent 子进程 `[33532]`；退出 `exitCode: 0`、无残留 `stillAlive: []`；设置页「已连接 · 最后确认 13:53」与气泡 `connectionId fc7a3f68-…` 一致。继续后先出 QQ 邀请（唯一按钮「打开 QQ 接入设置」），接受后 2ms 在同一气泡开「QQ 接入向导」，选「官方 QQ 机器人」并点「启动本机接入」13393ms 后出现 AppID 表单（按钮「更换客户端/保存 AppID/稍后再说」），与 Chief 真机一致。
- 失败恢复：注入 `<userData>/companion-agent` 同名普通文件使启动返回 `permission-denied`，2510ms 出「本地 Agent 没能启动…没有获得授权」、`failureStage: 'start'`，点「重试启动」3016ms 后回到 live 且只有一个新子进程 `[21212]`。远端错令牌 219ms 出「Agent 拒绝了管理令牌，请核对后重试。」且 `phase: 'offline'` 不前进；正确令牌连上夹具 `e6ade3e7-…`/`19a0aa19-…` 与预期完全一致；退出后远端仍 200。远端→本地失败后气泡只给「重试启动」「改用远端 Agent」（pet 角色 reconnect 会被 IPC 白名单拒绝），切换后 2341ms 恢复 live。
- 跨窗冲突：另一窗口推地址到 4152 后，本窗提交 9ms 内草稿 4151 未被写入、`baseUrl` 仍 4152、「连接」按钮 disabled，提示「Agent 地址已在其他位置更新。请先读取最新地址，再确认要连接的地址并重新输入令牌。」；点「读取最新 Agent 地址」→ 重填令牌 → 连接，220ms 后 live 于 4151。收起/改址/改选/提交后令牌均清空（`passwordInputs: 0`、`secretInHtml: false`）。
- QA 本轮未单独构造 `failureStage: 'connect'` 和远端超时。QQ 验收到官方机器人 AppID 表单。

## 2026-11-27（Chief）交付复验

- Windows x64 包 `0.1.0-local-agent.20261127.2` 位于项目的 [便携包目录](../../../../../dist/portable/windows-first-use-20261127/)，日常与空白资料入口统一见 [Windows 启动说明](../../../../../README.md#windows-启动入口)。包内 Electron 45.0.0，气泡 JavaScript 的 SHA-256 为 `ae3d3f1b93c22d92285988347703189aef3460cc4477e239d6b55cda8b3b056c`。源码基线 `b9a3f64` 外加本任务变更，桌面端 1,208 项测试通过。
- 资源管理器双击 [首用脚本](<../../../../../qa/Start Pet First Use.cmd>)，在 Windows 确认框选择「运行」后打开新版桌宠。两次启动使用 `%TEMP%\\pet-first-use-44732302623319` 和 `%TEMP%\\pet-first-use-70432787824950`，分别于 14:23:13 和 14:36:20 出现新版进程。两份资料的部署方式均为 `unset`、修订号为 `1`，只显示首用气泡，点选前没有 Agent 子进程或资料目录。[第一次](evidence/chief-native-20261127/explorer-run1-bubble-unset.png) · [第二次](evidence/chief-native-20261127/explorer-run2-bubble-unset.png)
- 独立执行同一首用脚本，实际操作了[本地连接](evidence/chief-native-20261127/local-connected.png)、[官方 QQ AppID 表单](evidence/chief-native-20261127/official-qq-appid.png)和[远端错误令牌](evidence/chief-native-20261127/remote-auth-error.png)。在第二次资源管理器启动的测试资料中保存样例 AppID 后，气泡继续显示 [AppSecret 输入框](evidence/chief-native-20261127/official-qq-appsecret-in-bubble.png)，设置窗保持隐藏。
- 另用一份空白资料验证远端键盘操作，Tab 移到令牌框，输入后用 Enter 提交。无效地址留在表单内。向隔离测试端点发出请求后约 20.4 秒显示「操作超时」，改用测试 Agent 后连接成功，点「继续」进入 QQ 邀请，设置窗保持隐藏。[补充验收](evidence/chief-remote-boundaries-20261127/result.json)
- 本地首次连接失败和运行中掉线重连由控制器和气泡测试覆盖。Windows 包实测了本地启动失败后重试。QQ 账号的凭据保存与收发由 [QQ 首次接入任务](../../../11-18-qq-client-onboarding/prd.md)继续验收。

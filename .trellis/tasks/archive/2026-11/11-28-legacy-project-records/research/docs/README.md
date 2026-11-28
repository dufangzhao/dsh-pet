# 开发文档导航

[项目导览（离线网页）](../../../../../../../docs/project-overview.html)展示桌宠主入口、Agent 的两种部署方式，以及 QQ 复用气泡交互的流程。当前产品决策和验收条件见[桌宠主入口与 Agent 生命周期](../../../../../../spec/shared/adr/0017-pet-entry-and-agent-lifecycle.md)。

新文字基础服务见[独立文字 Agent 指南](../../../../../../../docs/35-text-agent-foundation.md)和[验收记录](../../../11-07-text-agent-foundation/evidence/qa/companion-acceptance.md)；既有桌面仍以[插件桌宠指南](../../../../../../../docs/34-plugin-pet-guide.md)、[桌宠MVP说明](../../../11-02-plugin-pet-mvp/research/plugin-pet-mvp.md)及源码为准。本轮文字优先范围已在2026-11-07明确批准实施，落实[独立持续 Agent](../../../../../../spec/shared/adr/0015-independent-continuous-agent-runtime.md)及[可部署云端的可插拔服务](../../../../../../spec/shared/adr/0016-cloud-service-and-pluggable-features.md)。长期路线保留在 [Trellis 父任务](../../../../../11-06-unified-companion-architecture/prd.md)，不等于所有后续语音、平台与界面均已实现。

下表保留各阶段文档及历史决定；其中“可开工”“下一阶段”等标记应按原任务日期理解，不能代替当前任务状态。

## 开发约定

统一遵循[根目录开发约定](../../../../../../../AGENTS.md)：精简实现，清晰结构，克制表达。

## 已有文档

| 文档 | 用途 | 状态 |
| --- | --- | --- |
| [产品需求基线](00-product-brief.md) | 已确认目标、需求来源、候选场景、质量要求与未知项 | 持续细化 |
| [选型访谈清单](01-discovery-plan.md) | 每次一个问题；列选项、优劣、推荐和决策状态 | 访谈完成；剩余事项按规则暂定 |
| [Coopanion 交互评审](02-coopanion-ui-review.md) | 设置台、角色交互、扩展UI边界与可借鉴原则 | 官方资料/源码/截图静态核查 |
| [Coopanion架构核验](04-coopanion-architecture-review.md) | 实际链路、插件开发、许可、成熟度与复用差距 | 固定提交静态核验 |
| [扩展产品规格](03-extension-product-spec.md) | 受控UI贡献点、使用闭环与候选验收 | 开放模式已确认；实现待选 |
| [ADR-0001](../../../../../../spec/shared/adr/0001-controlled-ui-contributions.md) | 为什么选择能力 + 受控UI扩展 | 已采纳 |
| [ADR-0002](../../../../../../spec/shared/adr/0002-standalone-with-optional-dsh.md) | 早期独立桌面应用决定 | 由ADR-0015扩展并取代 |
| [ADR-0015](../../../../../../spec/shared/adr/0015-independent-continuous-agent-runtime.md) | 独立持续Agent、多Harness、内部Session | 已采纳；文字基础服务已实现 |
| [ADR-0016](../../../../../../spec/shared/adr/0016-cloud-service-and-pluggable-features.md) | 可部署云端的服务、最小内核、可插拔功能与本地交互 | 已采纳；本轮为文字与真实代码执行 |
| [ADR-0017](../../../../../../spec/shared/adr/0017-pet-entry-and-agent-lifecycle.md) | 桌宠主入口、本地与远端 Agent 生命周期、QQ 与气泡插件的职责 | 已采纳，产品行为按两种部署分别验收 |
| [独立文字 Agent 指南](../../../../../../../docs/35-text-agent-foundation.md) | 服务启动、模型/执行配置、状态恢复、插件与部署模板 | 当前使用入口，验收见关联记录 |
| [共享桌面 Agent](../../../../../../../docs/36-shared-desktop-agent.md) | 桌宠与设置台连接同一服务 | 原生连接与个人界面 |
| [人设与主动记忆](../../../../../../../docs/37-persona-and-memory.md) | 人设、事实编辑与明确写入 | 持久配置与范围化事实 |
| [共享语音输入](../../../../../../../docs/38-shared-voice-input.md) / [语音输出](../../../../../../../docs/39-shared-speech-output.md) | ASR、独立声音提供者与桌宠播放 | 各自的运行和验证边界 |
| [QQ 接入](../../../../../../../docs/40-qq-platform-entry.md) | 双协议、名单/主体、主动判断、四类媒体、投递与部署 | 桌面管理本地接入，Web 管理服务端名单与投递。受控验收已完成，真实账号待验 |
| [Windows 开发交接](../../../../../../../docs/41-windows-development.md) | 新 Windows 开发机的安装、PowerShell 启动、服务连接和当前复测 | 本机重装 Windows 依赖，源码与私有服务数据分开交接 |
| [ADR-0003](../../../../../../spec/shared/adr/0003-mit-license.md) | 本项目MIT与第三方材料边界 | 已采纳 |
| [总体架构草案](05-architecture-overview.md) | 职责分层、能力工作流与验证项 | 方向已定，技术未冻结 |
| [ADR-0004](../../../../../../spec/shared/adr/0004-capability-centered-host.md) | 能力/插件中心，而非固定Agent中心 | 已采纳 |
| [ADR-0005](../../../../../../spec/shared/adr/0005-windows-first.md) | Windows首发及支持边界 | 已采纳 |
| [ADR-0006](../../../../../../spec/shared/adr/0006-reference-coopanion-without-fork.md) | Coopanion仅作参考，本阶段不二开 | 已采纳 |
| [ADR-0007](../../../../../../spec/shared/adr/0007-dictation-first-workflow.md) | 原“语音听写优先” | 已被ADR-0013取代 |
| [听写插件PRD](09-dictation-mvp-prd.md) | 跨应用听写的已定决策 | 后续插件，不在首版（ADR-0013） |
| [ADR-0008](../../../../../../spec/shared/adr/0008-local-and-cloud-asr.md) | 首版完整本地/云ASR | 已采纳 |
| [ASR双路径规格](10-asr-providers-and-dataflow.md) | 两种生命周期、数据流和验收 | 双路径/BYOK已定，提供方/协议待选 |
| [ADR-0009](../../../../../../spec/shared/adr/0009-cloud-asr-byok.md) | 首版云ASR使用用户自带服务商Key | 已采纳 |
| [统一插件模型与生命周期](11-plugin-composition-and-lifecycle.md) | 平级插件、职责标签、依赖及拆卸 | 统一模型已确认，协议与实现待选 |
| [ADR-0010](../../../../../../spec/shared/adr/0010-unified-plugin-model.md) | 同一种插件标准，不设功能/提供者层级 | 已采纳 |
| [ADR-0011](../../../../../../spec/shared/adr/0011-electron-typescript-desktop.md) | Electron + TypeScript桌面底座 | 已采纳 |
| [ADR-0012](../../../../../../spec/shared/adr/0012-dsh-style-trust-and-permissions.md) | 插件信任与权限按DSH方案 | 已采纳 |
| [ADR-0013](../../../../../../spec/shared/adr/0013-voice-chat-first-loop.md) | 首条闭环改为跟桌宠语音对话 | 已采纳 |
| [语音对话PRD](18-voice-chat-mvp-prd.md) | 首版范围、流程、状态、异常、内置插件、验收 | v1.0，可开工 |
| [实现计划与任务拆解](19-implementation-plan.md) | 暂定默认、分工、仓库结构、M0至M5工作包 | v1.0，可开工 |
| [开工提示词](20-implementation-kickoff-prompt.md) | 新会话的第一条消息 | 可直接使用 |
| [Electron运行边界](12-electron-runtime-boundaries.md) | 进程职责、信任与受限运行选项 | 草案，信任策略已定（ADR-0012） |
| [插件与能力契约草案](13-plugin-contract-draft.md) | 清单字段、生命周期、能力规则、听写接口、权限与契约测试 | 草案v0.1，信任模型已对齐DSH方案 |
| [测试与验收策略](14-test-and-acceptance-strategy.md) | 测试层次、分段耗时与负载测量、兼容矩阵、故障注入、完成定义 | 方法草案，数值待定 |
| [安全与隐私策略](15-security-and-privacy.md) | 数据清单、信任边界、16项风险与对策、参考项目教训、安全验收 | 草案，Q22/Q23/Q24待定 |
| [技术选型预研](16-technical-recommendations-prep.md) | Q16本地识别、Q18原生能力、Q19插件框架、Q27仓库结构的证据与倾向 | 预研，Q18已按补核修订 |
| [Coopanion原生实现补核](17-coopanion-native-implementation.md) | 按键轮询、Koffi/Win32、进程、输入语义与听写差距 | 固定提交静态核验，未选实现 |
| [MIT/AGPL解释](06-license-notes.md) | 开源、收费、分发、网络使用与代码复用 | 说明材料，不改变许可决策 |
| [候选使用场景与验收](07-use-cases-and-acceptance.md) | 功能流程、边界、失败与可验证用例 | 候选，不等于MVP承诺 |
| [需求追踪与准备度](08-readiness-and-traceability.md) | 已确认方向、验收追踪和开工缺口 | 尚不具备全面开工条件 |
| [术语表](../../../../../../../CONTEXT.md) | 区分桌宠、设置台、能力插件与人设 | 工作词汇，可随澄清修订 |

## 文档制作规则

1. 用户明确表达的目标记为“已确认”；首版范围、供应商或框架没有被选择就保持“待选”。
2. 每次只询问一个关键决策。先用具体使用场景解释，再讲技术名词。
3. 每个选项说明：带来什么、失去什么、实现/维护代价、何时适合、将来能否换。
4. 难以逆转且存在真实取舍的已选决策，另写简洁 ADR；不为每个小配置制造 ADR。
5. 单元测试、官方宣称、静态源码与真实运行验证分别记录。调研未运行目标应用。
6. 文档与研究材料纳入 Git；不主动创建远程仓库、推送或发布。
7. 已获用户确认进入实现；按实现计划逐包验证、记录并提交，不越过未通过的M0门槛。

## 后续交付物（按决策成熟度创建，不先堆空模板）

- PRD：用户、场景、首版范围、非目标、关键流程、异常和验收标准。
- 总体架构：进程、模块、数据与权限边界、部署方式、替代路径及理由。
- 插件 SDK / 契约：清单、发现、配置、生命周期、能力协商、事件、流、取消、UI贡献点、兼容迁移。
- 能力规格：语音输入、听写注入、TTS、音色制作、角色、视觉、电脑操作、Agent及记忆。
- 设置与交互规格：信息架构、默认值、生效方式、状态反馈、错误恢复、键盘与无障碍。
- 安全与隐私：授权、密钥、屏幕/录音数据、插件信任、更新、审计与紧急停止。
- 工程与发布：仓库、开发环境、Git工作流、CI、打包、升级、许可与供应链。
- 任务分解：依赖关系、独立写入范围、产物、测试、完成定义和验证型原型。

## 可开工检查门槛

- [x] 产品形态、首发平台与许可路径已选择（MIT、Windows首发；首批验证在用户本机）。
- [x] MVP和后续版本分开，首版闭环为跟桌宠语音对话。
- [x] 插件开放边界与UI贡献点明确（ADR-0001、ADR-0010、实现计划第2节）。
- [x] 关键技术路径有理由、备选及待验证风险；未知项对应M0验证任务。
- [x] 首版能力有输入输出、状态、错误、取消、权限和验收（接口为示意，实现时冻结）。
- [x] 性能初始目标、测量方法与负载场景已定，M5实测后调整。
- [x] 任务已拆成含负责方、依赖、写入范围与完成定义的工作包。
- [x] 用户已确认共识并要求开工（2026-10-24）；M0验证仍可能暴露需要用户选择的问题。

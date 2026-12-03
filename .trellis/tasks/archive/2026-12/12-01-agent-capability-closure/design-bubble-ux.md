# 交互与视觉定稿规范：桌宠气泡引导、Agent 交互原语、右键菜单与设置台扩展

> 状态：**WP1-UX 定稿（2026-12-01）· 供 WP7a（桥接）与 WP7b（UI 实现）直接消费**。
> 关联锚点：[prd.md](prd.md) · [design.md](design.md) · [implement.md](implement.md) · [oss-agent-comparison.md](research/oss-agent-comparison.md)
> 遵循规范：[AGENTS.md](../../../AGENTS.md) · [shared-desktop-entry.md](../../spec/frontend/shared-desktop-entry.md) · [model-settings.md](../../spec/frontend/model-settings.md) · [project-patterns.md](../../spec/frontend/project-patterns.md)

---

## 0. 设计原则、既有视觉体系与全局仲裁

### 0.1 视觉约束红线（零新框架、零新图标库）

1. **严格沿用既有两套边界隔离的样式体系**：
   - **桌宠透明窗口（[pet.css](../../../apps/desktop/src/renderer/pet/pet.css)）**：设计基准为 `380×420 DIP`（窄/矮视口 `<= 280px` 或 `<= 380px` 自动降级 `--pet-avatar-size: 90px`）。所有浮层复用 `.pet-popover`（`2px solid var(--pet-popover-outline)`、`18px` 圆角、`var(--pet-popover-surface)` 底色）与现有变量（`--pet-popover-*`、`--pet-error*`、`--pet-menu-accent`、`--pet-control-line`、`--pet-focus`）。
   - **严禁污染透明窗口**：桌宠入口**绝不**引入 `@pet/text-client/model.css` 或全局 `@pet/ui-kit/theme.css`，避免 `pk-*` / `tc-model-dialog` 将透明窗口刷成不透明底板。
   - **设置台窗口（[controls.tsx](../../../apps/desktop/src/renderer/console/minimal-ui/controls.tsx)、[foundation.css](../../../apps/desktop/src/renderer/console/minimal-ui/foundation.css)、[settings-sections.css](../../../apps/desktop/src/renderer/console/minimal-ui/settings-sections.css)）**：严格复用 `Card`、`Button`、`IconButton`、`Field`、`Select`、`Switch`、`Status` 与 `@pet/ui-kit` 的 [Dialog](../../../packages/ui-kit/src/dialog.tsx)。保持「白底 `20px` 圆角卡片 + `1.5px` `--field` 边框 + `50px` 字段 + 黑底 `--ink` 主按钮 + `--blue` 仅作焦点与链接」的极简黑白质感，**禁止卡片套卡片**（子列表一律用 `.rows` / `.plugin-rows` 细分隔线或 `1.5px` `--field` 内嵌条目）。
2. **图标规范**：全部使用内联线性 SVG（桌宠端 `stroke-width: 1.7`；设置台统一加入 [icons.tsx](../../../apps/desktop/src/renderer/console/minimal-ui/icons.tsx) 的 `24×24`、`strokeWidth="2"`），仅按需补 `folder`、`shield`、`plus`、`trash`、`paperclip`、`image`、`sparkles` 7 枚线稿，不引入外部图标库。
3. **无障碍与对比度硬门槛（受 [pet.a11y.test.ts](../../../apps/desktop/src/renderer/pet/pet.a11y.test.ts) 自动校验）**：
   - 所有新增可见文字字号 **`>= 12px`**；正文对比度 `>= 4.5:1`（透明面板需在黑底与白底极端合成下均成立）；非文本控件边界与焦点环 `>= 3:1`。
   - **禁止用 `opacity` 表达禁用态**：统一使用实色 `--pet-surface-quiet` + `--pet-ink-muted` + `#828a9a` 边框（设置台沿用 `minimal-ui` 既有规则）。
   - 新增风险警告色令牌（若引入 `--pet-warn` / `--pet-warn-soft` / `--pet-warn-line`）：浅色模式取 `--pet-warn: #7a4a05`、`--pet-warn-soft: #fdf3e0`、`--pet-warn-line: #9a6510`；深色模式（`.pet-root[data-appearance='dark']`）取 `--pet-warn: #f0c86a`、`--pet-warn-soft: #2a2110`、`--pet-warn-line: #c99a3b`；所有状态色**必须配中文文字与图形**，不单靠颜色传递含义。
   - **高对比度与减少动态**：所有新增样式必须同步补 `@media (prefers-reduced-motion: reduce)`、`.pet-root[data-reduced-motion='true']` 与 `@media (forced-colors: active)` 规则。
4. **单一数据源（严禁 UI 私写配置或伪造成功）**：
   - 渲染层所有状态只从 `useCompanion()`、`useDeploymentChoice()`、新增的只读投影 hook 派生；提交动作只调用冻结的 Preload 桥，成功回执只负责触发对账与推进表单基线，**绝不**把命令回执直接覆写进全局快照。

### 0.2 桌宠单气泡槽仲裁与漫游联动

`.pet-root__content` 是桌宠头顶唯一的交互槽（位于 `PetComposer` 上方，`max-height: calc(100% - var(--pet-avatar-size) - 16px)`，支持内部纵向滚动）。按以下**严格优先级**渲染，避免卡片堆叠遮挡角色：

| 优先级 | 占槽内容 | `closable` | 互斥与让位规则 |
| --- | --- | --- | --- |
| **P1** | 首次启动气泡引导（`shownPrompt`） | Step 1 `ask` 为 `false`，其余为 `true` | 引导未收口时独占；用户打开 `PetMenu` 时暂隐 |
| **P2** | Agent 一次性审批卡片（`pendingApprovals[0]`） | **`false`** | **强制优先**，压过普通回复、插件面板与插件邀请；存在多条时顶部显示 `1 / N`，处理完当前条自动推进下一条 |
| **P3** | Agent 单步澄清 / 换工作区卡片（`pendingPrompts[0]`） | **`false`** | 压过普通回复、插件面板与插件邀请；用户须答复或显式点 `[取消]` |
| **P4** | 用户显式打开的 `PetPluginSettings` | `true` | 无 P1–P3 且 `menuOpen === false` 时显示 |
| **P5** | 错误提示（`notice`）或助手回复气泡（`PetBubble` + `ReplyMaterials`） | `true` | 正常对话结果；有附件时 `lifetimeMs: null` |
| **P6** | 插件邀请气泡（`visibleInvitation`，如 QQ 引导） | `true` | 仅当 `pendingApprovals.length === 0 && pendingPrompts.length === 0` 且满足既有 [bubble-invitation.ts](../../../apps/desktop/src/renderer/pet/bubble-invitation.ts) 条件时显示 |

> **关键联动规则**：
>
> 1. **1-Line 工具活动进度条（`PetActivityStrip`）不抢主气泡槽**，固定作为紧凑单行条排在主气泡下方、`PetComposer` 上方（消费 `snapshot.toolActivity` 数组中当前活跃项）。
> 2. **暂停闲逛（`RoamController`）**：当 `pendingApprovals.length > 0 || pendingPrompts.length > 0 || activeToolActivity !== null` 时，必须暂停自主走动，防止审批/停止按钮随角色移动导致点空。
> 3. **命中区同步（[App.tsx](../../../apps/desktop/src/renderer/pet/App.tsx)）**：所有新增可见表面必须带 `data-pet-surface`、接入 `collectHitShapes()`，且将其可见性/计数/展开态拼入 `geometry` 依赖键。

---

## 1. 首次启动气泡引导 4 步流

严格沿用 [AGENTS.md](../../../AGENTS.md) 与 [use-first-run.ts](../../../apps/desktop/src/renderer/pet/use-first-run.ts) 的契约：**首次引导全程以桌宠气泡为主线，每步只显示真实的启动、连接、测试与保存结果，验证通过后再推进下一步**；仅当用户主动选择 `[手动配置供应商]` 时唤起设置台「模型网关」页，气泡留在等待态并随快照自动刷新。

### 1.1 四步进度与状态机

每步气泡顶部复用 `.pet-transcript__label` 样式显示克制的步骤提示（`第 1/4 步 · 运行方式`、`第 2/4 步 · 模型网关`、`第 3/4 步 · 工作区`、`第 4/4 步 · 语音（可选）`），不增加占用空间的图形进度条。

```mermaid
stateDiagram-v2
  [*] --> Step1_Deploy: mode === 'unset'
  Step1_Deploy --> Step1_LocalStart: 选择 [自动部署本地 Agent]
  Step1_Deploy --> Step1_RemoteForm: 选择 [连接远端 Agent]

  Step1_LocalStart --> Step1_LocalLive: localAgent=running & phase=live
  Step1_LocalStart --> Step1_LocalFail: start/connect 失败
  Step1_LocalFail --> Step1_LocalStart: [重试启动] / [重新连接]
  Step1_LocalFail --> Step1_RemoteForm: [改用远端 Agent]
  Step1_LocalLive --> Step2_ModelChoose: 点击 [继续]

  Step1_RemoteForm --> Step1_RemoteLive: 连接成功且回执匹配
  Step1_RemoteForm --> Step1_RemoteFail: 鉴权/网络失败或地址冲突
  Step1_RemoteFail --> Step1_RemoteForm: 修正/读取最新地址后重试
  Step1_RemoteLive --> Step2_RemoteCheck: 点击 [继续]

  Step2_RemoteCheck --> Step3_RemoteInfo: 远端模型已启用且生效
  Step2_RemoteCheck --> Step2_ManualWait: 远端未配置模型，选 [手动配置供应商]
  Step2_RemoteCheck --> Step3_RemoteInfo: 远端选 [保持远端当前设置]

  Step2_ModelChoose --> Step2_Magpie: 选择 [安装配置 Magpie]
  Step2_ModelChoose --> Step2_ManualWait: 选择 [手动配置供应商]
  Step2_Magpie --> Step2_ModelChoose: [返回重选方式]
  Step2_Magpie --> Step2_ManualWait: 未装 Magpie 时点 [改用手动配置供应商]
  Step2_ManualWait --> Step2_ModelChoose: [返回重选 Magpie]

  Step2_Magpie --> Step3_Workspace: 保存+网络测试通过 -> 点击 [继续]
  Step2_ManualWait --> Step3_Workspace: 设置台保存+测试通过 -> 点亮 [进入下一步]

  Step3_Workspace --> Step3_Confirmed: [选择文件夹] 或 [使用默认工作区] 保存成功
  Step3_Confirmed --> Step3_Workspace: 点击 [重新选择]
  Step3_Confirmed --> Step4_Voice: 点击 [继续]
  Step3_RemoteInfo --> [*]: 远端模式完成引导 -> 日常对话

  Step4_Voice --> [*]: [保存] 或 [跳过] -> 日常对话 (+可选插件邀请)
```

### 1.2 逐步骤界面、文案与交互规格

#### Step 1 · 部署方式（沿用既有实现，保持行为零回退）

- **文案与按钮**：完全沿用 [copy.ts](../../../apps/desktop/src/renderer/pet/copy.ts)（`初次见面！先选一下 Agent 的运行方式，之后也能在设置里改。` / `[自动部署本地 Agent]` / `[连接远端 Agent]`）与 [FirstRunForm.tsx](../../../apps/desktop/src/renderer/pet/FirstRunForm.tsx)。
- **关键不变量**：
  - `ask` 子态 `closable: false`；`local` / `remote` 连接与结果态 `closable: true`。
  - 远端令牌仅留内存，提交、改地址、冲突、切换模式或收起时立即清空；地址冲突时要求先点 `[读取最新 Agent 地址]` 再重输令牌。
  - 本地启动失败先读 `localAgent.failureStage`（`start` vs `connect`），给出 `[重试启动]` / `[重新连接]` 与 `[改用远端 Agent]`。
  - 仅在 `live` 确认后显示 `[继续]`，进入 Step 2。

#### Step 2 · 模型网关环境引导（新增双路线分流）

- **进入前快检**：若 `snapshot.model` 显示当前连接**已有已应用且已启用**的模型且最近一次网络测试匹配当前绑定（`verifiesModel`），显示真实状态「已检测到可用模型：`<modelLabel>`（`<sourceLabel>`）。」并给出 `[继续]` 与 `[更换模型]`；若已配置但无本次连接网络测试证据（如重启恢复），提供 `[测试连接]` 与 `[重新配置]`。
- **子态 A：`model:choose`（路线选择）**：
  - 宽度：`pet-bubble-wrap` 保持 `min(300px, 100%)`（`data-step="model-choose"`）。
  - 主文案：「我需要 Magpie 作为内置模型网关，先为我配置好一个模型，然后进行交流吧。」
  - 并列双选项（`.pet-bubble__choices`，2 列等宽或紧凑换行，避免偏置但标注默认推荐）：
    1. `[安装配置 Magpie]`（`data-testid="first-run-model-magpie"`，主样式描边加粗）：切入子态 B。
    2. `[手动配置供应商]`（`data-testid="first-run-model-manual"`）：调用 `window.petSettings.open({ section: 'model' })`（已定义于 [console.ts](../../../packages/contracts/src/console.ts#L116-L123)）唤起设置台并直达「模型网关」页（列表为空时自动展开新增供应商表单），成功后气泡切入子态 C；若打开失败，保留在子态 A 并显示 `role="alert"`：「设置窗口打开失败，请稍后重试，或右键桌宠打开设置。」。（*决策备注：该跳转系 2026-12-01 用户明确指定的手动配置供应商体验例外，默认路线「安装配置 Magpie」及部署/工作区/语音引导均全程留在气泡内。*）
  - 底部次级文字动作：`[改用远端 Agent]`（本地模式可见，切回远端连接）。
- **子态 B：`model:magpie`（内置 Magpie 接入与选模）**：
  - 复用并增强 [MagpieModelPicker.tsx](../../../apps/desktop/src/renderer/shared/MagpieModelPicker.tsx)（`onboarding=true` 紧凑模式，容器宽度扩至 `min(332px, 100%)`）。
  - **未检测到 / 未启动 / 目录为空的真实状态与指引**：
    - `local-gateway` 未就绪：「未检测到本机 Magpie 服务（`127.0.0.1:3425`）。请先安装并启动 Magpie，再点击刷新重试。」
    - `handoff` 未接入：「尚未在 Magpie 中连接桌宠 Agent。请在 Magpie 内完成接入后点击刷新。」
    - `empty`：「已连接 Magpie，但目录里没有可用文本模型。请在 Magpie 启用模型后再刷新。」
    - 严禁放假下载按钮；提供真实可执行操作：`[刷新检测]`、`[改用手动配置供应商]`、`[返回上一步]`。
  - **检测就绪态**：保留「Magpie 模型来源 + 文本模型 + `[刷新目录]` + `[保存选择]` + `[测试连接]` + `[继续]`」流程；下拉项若支持图片可附轻量后缀 `（支持图片）`；仅当 `verifiesMagpieModel(view, proof)` 为真（真实网络测试通过且绑定未变化）时 `[继续]` 启用。
- **子态 C：`model:manual-wait`（等待设置台手动配置并自动就绪）**：
  - 主文案：「已打开设置台的「模型网关」页。请在那里配置自定义供应商、保存模型并点击「测试模型」通过后回到这里。」
  - 实时状态盒（`.pet-bubble__status-box`，`role="status"`，严格从 `companion.state.snapshot.model` 投影，SSE 推送即刻自动刷新）：
    - 未保存任何有效手动模型：`等待配置：尚未保存自定义供应商模型。`
    - 已保存但未应用/未启用：`已保存 <modelName>，请先在设置页启用该模型。`
    - 已应用但未测试（`check.state === 'configured' | 'unconfigured'`）：`已保存 <providerLabel> / <modelName>，请在设置页点击「测试模型」验证连通性。`
    - 正在测试（`check.state === 'validating'`）：`正在测试 <modelName> 连通性…`
    - 测试失败（`check.state === 'failed'`）：错误语气（`role="alert"`）：`测试未通过：<errorText>。请在设置页核对地址或 API Key 后重试。`
    - **测试通过且绑定匹配**（`enabled && applied !== null && check.state === 'verified' && check.evidence === 'network' && sameModelBinding(check.binding, applied)`）：
      - 状态转为确认态（`data-tone="ok"`）：`已就绪：<providerLabel> / <modelName>（连接测试通过）`。
      - 底部 `[进入下一步]` 按钮自动点亮（变为 `data-primary="true"` 且 `disabled={false}`）。
  - 底部操作行：
    - `[进入下一步]`（`data-testid="first-run-model-manual-continue"`）：未就绪时 `disabled`，就绪后点亮；点击提交 `completeAgentSetup({ connectionId, commandId: check.commandId })`，校验通过后清除 `pendingLocalModel` 并进入 Step 3。
    - `[再次打开模型网关]`（`data-testid="first-run-model-reopen-console"`）：重新聚焦/唤起设置台 `model` 页。
    - `[返回重选 Magpie]`（`data-testid="first-run-model-back"`）：回到子态 A。

#### Step 3 · 选择工作区路径（新增）

- **远端模式特例（遵循 PRD A9）**：远端 Agent 运行在远端服务端，桌宠不得把本机 Windows 路径伪装为远端工作区。若 `mode === 'remote'`：
  - 服务端已有 `workspaceRoot`：跳过本步或单屏只读告知「远端 Agent 工作区由服务端管理（当前：`<remoteBasename>`）。」+ `[完成进入对话]`。
  - 服务端未配置：提示「远端 Agent 暂未绑定工作区，可在设置 → 权限与数据查看状态。」+ `[完成进入对话]`。
- **本地模式未选态（`workspace:pick`）**：
  - 主文案：「为我选一个工作区文件夹吧。我只会在你授权的范围内读写这里的文件，之后随时可以更换。」
  - 默认路径提示行（`.pet-bubble__workspace-hint`，只读投影自 Main/服务提供的默认路径）：`默认目录：<defaultWorkspaceBasename>`（`title={defaultWorkspaceFullPath}`）。
  - 并列双选项（`.pet-bubble__choices`）：
    1. `[选择文件夹]`（`data-testid="first-run-workspace-pick"`，主样式）：通过 Main 封闭 IPC 调用原生 `dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })`。
    2. `[使用默认工作区]`（`data-testid="first-run-workspace-default"`）：通过 Main 封闭 IPC 创建并绑定 `<userData>/workspace`。
  - **取消与失败行为**：
    - 用户在系统目录选择器点「取消」：不报错，停留在 `workspace:pick`，静默显示一行柔和状态「未选择文件夹，可重新选择或使用默认工作区。」。
    - 保存失败（目录不可写 / 离线 / CAS 冲突）：保留当前步，显示 `role="alert"` 真实原因，按钮恢复可点以便重试。
- **本地模式已选确认态（`workspace:confirmed`）**：
  - 主文案：「工作区已设置好，默认采用「工作区协作」权限（写入与执行命令前都会先问你）。」
  - 路径回显盒（`.pet-bubble__workspace-box`）：
    - 粗体目录名（如 `my-notes`）
    - 等宽路径副行（如 `D:\Projects\my-notes`，单行超出时从左侧或中间省略并保证末尾目录名完整可见，`title` 保留完整路径）
  - 动作按钮：`[继续]`（`data-testid="first-run-workspace-continue"`，主样式，调用 `completeLocalWorkspaceSetup(connectionId)` 清除 `pendingLocalWorkspace` 后进 Step 4）与 `[重新选择]`（`data-testid="first-run-workspace-repick"`）。

#### Step 4 · 语音补配（沿用既有 [VoiceSetupStep.tsx](../../../apps/desktop/src/renderer/pet/VoiceSetupStep.tsx)）

- 主文案：「需要顺便配置语音输入和输出吗？也可以先跳过，日后随时在输入框或设置里开启。」
- 完整复用 `VoiceSetupStep`（ASR/TTS 独立开关、模型选择、连接测试、`[跳过]`、`[保存]`）。完成后清除 `pendingLocalVoice`，刷新 `voice.controller.reload()`，解锁日常对话与可选 QQ 邀请。

### 1.3 重启恢复、收起与边界行为表

| 场景 | 持久化标记（`DeploymentChoice`） | 实际恢复/交互行为 |
| --- | --- | --- |
| Step 1 未选完即退出重启 | `mode: 'unset'` | 停在 Step 1 `ask`，不自动启动本地 Agent |
| Step 2（Magpie 或手动等待）未完成即退出重启 | `mode: 'local', pendingLocalModel: true` | 本地 Agent 重连 `live` 后直接回到 Step 2；若重启前已在设置台保存过模型但缺少本次网络验证，引导一键测试后继续 |
| Step 3 未完成即退出重启 | `pendingLocalModel` 已清，`pendingLocalWorkspace: true` | 直接回到 Step 3 选工作区，不重复 Step 1/2 |
| Step 4 未完成即退出重启 | `pendingLocalVoice: true` | 直接回到 Step 4 语音步 |
| 引导中途点右上角 `×` 收起气泡（Step 2–4） | 对应 `pending*` 标记保持 `true` | 本次隐藏引导气泡；QQ 等插件邀请继续被门控拦截，不越位弹出；下次重开应用或右键切回引导继续未完步骤 |
| 引导期间连接断线（`phase !== 'live'`） | 不清除任何标记 | 禁用写入/测试/继续按钮，显示真实断线原因与 `[重新连接]` |

---

## 2. 桌宠气泡 4 个轻量 Agent 原语

设计准绳：**桌宠优先、信息克制、小窗不溢出、操作防误触**。气泡绝不演化为多标签代码编辑器或终端日志窗口。

### 2.1 原语一：一次性审批卡片（`PetApprovalCard`）

- **触发来源**：`companion.state.snapshot.pendingApprovals[0]`（单次仅展示队首 1 条；多条时右上角展示队列徽标 `待审批 1 / N`）。
- **窗口宽度与防误关**：
  - 挂在 `PetBubble` 槽位内，通过 `.pet-bubble-wrap:has(.pet-approval)` 将最大宽放宽至 `min(324px, 100%)`；纵向空间受 `.pet-root__content` 约束，目标预览区独立滚动，**底部动作按钮始终可见不滚出视野**。
  - 强制 **`closable={false}`**：隐藏右上角 `×` 按钮，且 `Escape` **不收起、不拒绝**卡片（除非焦点在已展开的「拒绝原因」输入框内，此时 `Escape` 仅收起原因输入框并归还焦点）。
- **紧凑结构（自上而下 4 段）**：
  1. **顶栏（1 行）**：工具类型标签（如 `写入文件` / `执行命令` / `联网获取` / `安装形象` / `切换模型`） + 风险色标胶囊（文字+状态点，见下表） + 队列数（`>1` 时） + 剩余秒数（等宽数字 `tabular-nums`，如 `42s`，由 `expiresAt - now` 驱动，仅作提示）。
  2. **意图摘要**：1–2 行人话说明 `approval.summary`（`13px`，`overflow-wrap: anywhere`）。
  3. **精确目标预览（`.pet-approval__target`）**：
     - 等宽字体（`12px`，`--pet-popover-field` 底色，`1px solid var(--pet-popover-line)`，`8px` 圆角，`padding: 6px 8px`），展示 `approval.target`（精确路径 / 完整命令 / 目标 URL / 模型 ID）。
     - 默认最多展示 **2 行**（`max-height: 40px; overflow: hidden`）；当 `target.length > 72` 或 `approval.detail` 非空时，右下提供 `[展开详情]` / `[收起]` 切换按钮；展开态限高 `112px` 内部滚动（`overscroll-behavior: contain`）。
  4. **动作区（`.pet-approval__actions`）**：
     - 按钮顺序（安全优先，拒绝在左/易于到达，允许在右且绝不抢焦点）：
       - `[拒绝]`（`data-testid="pet-approval-deny"`，普通次按钮）
       - `[拒绝并说明]`（`data-testid="pet-approval-deny-reason-toggle"`，次按钮，展开下方短输入）
       - `[仅本次允许]`（`data-testid="pet-approval-allow"`，中风险用主按钮底色 `--pet-popover-button`，高/极高风险用 `--pet-error` 描边提示谨慎）
     - **可展开短输入（`.pet-approval__reason-form`）**：点 `[拒绝并说明]` 后在按钮行下方展开单行输入框（`maxLength={300}`，`placeholder="写下原因或替代要求…"`）+ `[提交拒绝]` 按钮；输入框内按 `Enter` 提交 `{ approved: false, reason }`。

#### 风险等级色标表（精确映射 [agent-policy.ts](../../../packages/contracts/src/agent-policy.ts#L11-L20) 全部 8 个 `AgentToolRiskTier`）

| `riskTier` | 视觉级别 | 中文标签 | 视觉语义（浅色 / 深色） |
| --- | --- | --- | --- |
| `read-workspace` | 低（常规自动放行） | `工作区读取` | 中性 `--pet-popover-muted` + 细边 |
| `write-workspace` | 中风险 | `工作区变更` | `--pet-warn` 文字 + `--pet-warn-soft` 底色 + `--pet-warn-line` 边框 |
| `exec-workspace` / `network` / `host-effect` | 高风险 | `工作区命令` / `网络请求` / `宿主影响` | `--pet-error` 文字 + `--pet-error-soft` 底色 + `--pet-error-line` 边框 |
| `read-outside` / `write-outside` / `exec-outside` | 极高风险 | `越界读取` / `越界写入` / `越界命令` | `--pet-error` 粗体 + 实线警示边框 + 感叹号线性图标 |

#### 焦点管理与防误确认规则（强制）

1. **绝不把初始焦点放到 `[仅本次允许]`**：卡片出现且窗口本就拥有焦点（`document.hasFocus()`）时，初始焦点落在卡片容器本身（`tabIndex={-1}`, `role="region"`）；若窗口当前未聚焦，**禁止抢占其他应用的系统焦点**。
2. **禁止容器 `Enter` 误放行**：焦点在卡片容器上按 `Enter` 无反应；用户必须主动 `Tab` 到 `[仅本次允许]` 或用鼠标点击才能同意。
3. **300ms 防连击保护**：卡片挂载后前 `300ms` 内忽略 `[仅本次允许]` 的点击与键盘激活，防止用户在 `PetComposer` 连按回车发送消息时，刚好撞上弹出的审批卡造成误确认。

#### 收敛态矩阵（Fail-Closed）

| 外部状态变化 | 按钮与界面表现 |
| --- | --- |
| 提交中（`submitting`） | 全部按钮禁用并置 `aria-busy="true"`，底部显示 `正在提交决定…` |
| 本地倒计时归零（`expiresAt <= now`） | 按钮立即禁用，提示 `已超时，等待服务确认（默认拒绝）`，不私自移除，等快照收敛 |
| 连接断线（`phase !== 'live'`） | 按钮禁用，提示 `连接已断开，待审批已按安全规则拒绝。` |
| 已被设置台处理或工作区切换（`policyEpoch` 递增） | 快照移除该 `approvalId` 后卡片立即消失，若队列为空则平稳回落到日常气泡，不弹报错 |
| 提交返回 `stale` / `conflict` | 显示短提示 `该审批已失效或已在其他位置处理。` 并触发快照刷新 |

---

### 2.2 原语二：单步澄清与换工作区卡片（`PetPromptCard`）

- **触发来源**：`companion.state.snapshot.pendingPrompts[0]`（类型见 [agent-approval.ts](../../../packages/contracts/src/agent-approval.ts#L28-L48) 的 `AgentInteractivePrompt`），气泡一次**只问一个问题**，`closable={false}`（必须由用户给出答复或显式点 `[取消]`）。
- **分支 A：`kind === 'ask-user'`**（对应工具 `ask_user`）
  - 顶栏标签：`需要确认`（带 `expiresAt - now` 倒计时）。
  - 问题正文：`prompt.question`（`13px`，完整换行不截断）。
  - 选项按钮区（`.pet-bubble__choices`）：展示 `prompt.options`（最多 4 个建议选项，`data-testid="pet-prompt-option-<index>"`），点击即以 `{ promptId, selectedOption }` 提交答案（提交中禁用防重复）。
  - 可选短输入（当 `allowFreeText !== false` 或无预设选项时）：单行 `<input>`（`placeholder="输入简短答复…"`，`maxLength={500}`）+ `[提交]`（`data-testid="pet-prompt-submit"`，提交 `{ promptId, answer }`）。
  - 明确退出通道：右下提供静默 `[跳过 / 取消]` 按钮（`data-testid="pet-prompt-cancel"`），提交 `{ promptId, cancelled: true }`，避免卡死对话。
- **分支 B：`kind === 'workspace-pick'`（由 Agent 工具 `workspace_request_change` 触发）**
  - **安全约束**：Agent 绝不能绕过用户静默改工作区；若 Agent 给出 `suggestedPath`，只作只读参考文案展示，绝不自动写入。
  - 顶栏标签：`更换工作区`。
  - 说明正文：`prompt.question`（承载 Agent 的换区理由）+ 当前路径对照（`当前：<currentBasename>`；如有 `prompt.suggestedPath` 则补一行 `建议参考：<suggestedPath>`）。
  - 动作按钮：
    - `[选择文件夹]`（`data-testid="pet-prompt-workspace-pick"`，主样式）：调用 `pickWorkspaceDirectory({ connectionId, expectedRevision, promptId: prompt.promptId })`（[desktop-companion.ts](../../../packages/contracts/src/desktop-companion.ts#L90-L113)）；若返回 `null`（用户取消系统对话框），留在卡片并提示「未选择文件夹，可重试或点击取消」；选中后 Main 原子保存新工作区并向服务端回传该 `promptId` 的确认路径，气泡短暂回显「已切换工作区至 `<newBasename>`」后自动收敛。
    - `[取消]`（`data-testid="pet-prompt-workspace-cancel"`）：调用 `answerAgentPrompt({ connectionId, command: { promptId: prompt.promptId, cancelled: true } })`，保留原工作区。
  - 远端模式无本机宿主桥时：`[选择文件夹]` 禁用，诚实说明「远端模式不支持绑定本机目录」并提供 `[知道了]`（提交 `cancelled: true`）。

---

### 2.3 原语三：单行工具活动进度条（`PetActivityStrip`）

- **数据来源**：`companion.state.snapshot.toolActivity`（`readonly AgentToolActivityView[]`，见 [agent-approval.ts](../../../packages/contracts/src/agent-approval.ts#L50-L67)），优先取最新一条 `status` 为 `'running' | 'waiting-approval' | 'waiting-user'` 的条目；无前台活跃工具但存在运行中的后台 `snapshot.tasks` 时降级展示后台任务条。
- **位置与形态**：
  - 紧贴 `PetComposer` 上方（输入框关闭时位于角色正上方），宽度 `min(300px, 100%)`（与气泡对齐），单行高度 `32px`，圆角 `12px`，边框 `1.5px solid var(--pet-popover-outline)`，底色 `var(--pet-popover-surface)`，不画气泡尖角（与主对话气泡形成层级区分）。
  - **绝不塞入终端日志流**。
- **单行构成**：
  - 左侧：6px 活动指示点（`--pet-popover-focus`，`status === 'running'` 时柔和呼吸脉冲；`reducedMotion` 下静止实心点） + 1 行截断文本（优先展示 `activity.label`，缺失时回退工具中文名映射；`text-overflow: ellipsis; white-space: nowrap`）。
  - 右侧：
    - 展开按钮（`data-testid="pet-activity-toggle"`，`aria-expanded`，`title="查看执行摘要"`）：点击向下展开紧凑摘要抽屉（最多 3 行：工具中文名 + `toolName`、已耗时 `Math.floor((now - startedAt)/1000)s`、阶段说明 `执行中 / 等待审批 / 等待你的答复`；若 `shell_exec > 5s` 已升级为 `TaskSupervisor` 后台任务，标注 `已转后台运行 · 可继续对话` 并提供 `[去对话页查看]` 快捷按钮调用 `window.petSettings.open({ view: 'conversation' })`）。
    - `[停止]` 按钮（`data-testid="pet-activity-stop"`，高对比细边按钮，`min-height: 24px`）：前台工具调用 `companion.stopForeground()`，后台任务调用 `companion.stopTask(taskId)`；请求期间置 `aria-busy="true"` 显示 `停止中…`。
- **与桌宠状态（`AvatarStage`）及 `reducedMotion` 联动**：

| 运行阶段 | 桌宠 `PetState` | 进度条表现 | `reducedMotion` 降级 |
| --- | --- | --- | --- |
| 前台工具执行中 | `thinking` | 脉冲点 + `正在<工具中文名>…` + `[停止]` | 静止实心点，取消脉冲与抽屉过渡动画 |
| 挂起等待审批 / `ask_user` | `listening`（警觉等待用户） | 暂停脉冲，显示 `等待你确认：<工具名>`（隐藏重复停止钮或保留中止整轮） | 静止指示点，状态文字即时切换 |
| 长命令 `>5s` 转后台、前台已空闲 | 回到 `idle` / `replying` | 降为低打扰态 `后台运行中：<标题> · 18s [停止]`，不阻塞继续聊天 | 同上，耗时数字每秒静默更新 |
| 工具完成且无后台任务 | `replying` → `idle` | 进度条移除并触发 `onGeometryChange` 重算命中区 | 无淡出动画，立即移除 |

#### 工具名中文映射表（供 `shared/agent-labels.ts` 复用）

| 工具 ID | 活动条动词 | 审批卡工具类型标签 |
| --- | --- | --- |
| `fs_read` / `fs_list` / `fs_search` | `读取文件` / `查看目录` / `搜索文件` | `读取越界文件`（仅越界触发审批） |
| `fs_write` / `fs_edit` | `写入文件` / `编辑文件` | `写入文件` / `编辑文件` |
| `shell_exec` | `执行命令` | `执行命令` |
| `web_fetch` | `联网获取` | `网络请求` |
| `skill_read` | `加载技能` | —（只读自动放行） |
| `image_generate` | `生成图像` | `图像生成` |
| `avatar_validate` / `avatar_install` | `校验形象` / `安装形象` | `安装形象包` |
| `model_list` / `model_switch` | `查询模型` / `切换模型` | `切换对话模型` |
| `workspace_info` / `workspace_request_change` | `查看工作区` / `申请更换工作区` | —（走 `workspace-pick` 交互卡） |

---

### 2.4 原语四：输入框增强（[PetComposer.tsx](../../../apps/desktop/src/renderer/pet/PetComposer.tsx)）

在不破坏既有单行输入（`34px` 文本域）与展开多行（`90px`）测试断言的前提下（见 [pet.a11y.test.ts](../../../apps/desktop/src/renderer/pet/pet.a11y.test.ts#L719-L729)），通过 `.pet-root__compose:has(...)` 在有附件、有技能浮层或展开时平滑扩宽至 `min(340px, 100%)`：

1. **顶部极简状态胶囊栏（`.pet-composer__context`，置于输入行上方、收起按钮 `×` 左侧留足 `24px` 右内边距）**：
   - 两枚紧凑胶囊按钮（`height: 22px`, `font-size: 12px`, `border-radius: 999px`）：
     - **工作区胶囊**（`data-testid="pet-composer-workspace"`）：文件夹微图标 + 目录名（如 `dsh-pet`，未设时显示 `未选工作区`，`max-width: 112px` 截断，`title` 为完整路径）。点击直接触发 Main 原生目录选择器更换工作区（远端不可选时提示并跳转权限页）。
     - **权限档位胶囊**（`data-testid="pet-composer-preset"`）：如 `工作区 · 需询问` / `只读 · 需询问` / `工作区 · 自动` / `完整权限`（高风险态用 `--pet-error` 文字与边框醒目标注）/ `自定义`。点击调用 `window.petSettings.open({ view: 'permissions' })` 直达权限与数据页。
2. **已选 Skill 标签与附件芯片区（`.pet-composer__chips`，仅在选中 Skill 或存在附件时出现）**：
   - **已选 Skill 芯片**（`data-testid="pet-composer-skill-chip"`）：`/pet-avatar-creator` + `×` 移除键（清除 `skillHint`）。
   - **附件芯片列表**（上限严格复用 [companion-origin.ts](../../../packages/contracts/src/companion-origin.ts) 与 [companion-material.ts](../../../packages/contracts/src/companion-material.ts) 常量：最多 **4** 个、单图 **`<= 8 MB`**、单文件/单次总计 **`<= 32 MB`**）：
     - 图片芯片展示 `20×20px` 本地缩略图（卸载或移除时必须 `URL.revokeObjectURL`）+ 文件名截断 + 大小；普通文件展示文档图标 + 文件名 + 大小。
     - 状态分三档：`uploading`（显示 `上传中…` 并禁用发送）、`ready`（正常芯片）、`failed`（`--pet-error-soft` 底色 + `[重试]` 钮）。每枚芯片带独立 `×` 删除按钮（`aria-label="移除 <文件名>"`）。
   - **诚实提示条（非阻塞 / 阻塞分明）**：
     - 超数量/超大小/不支持格式：立即在芯片下方显示 `role="alert"` 短句（如 `单张图片不能超过 8 MB，未添加。` / `单次最多附加 4 个文件。`）。
     - **当前模型不支持图片（`activeModel.supportsImages === false` 或脚本模式）且用户附加了图片**：立即在输入区上方展示诚实提示（`role="status"`，警告底色）：
       > 「当前模型（`<modelLabel>`）不支持图片输入，图片不会被模型读取。可在右键菜单切换支持图片的模型。」
       - 若消息**仅含图片无文字**且 `!supportsImages`，保持可移除图片或附文字，绝不静默丢图或假装模型已看到图片。
3. **输入行按钮增强（`.pet-bubble__compose`）**：
   - 文本域左侧增加 `24×28px` 附件图标按钮（`data-testid="pet-composer-attach"`，`aria-label="添加图片或文件"`，`title="添加图片或文件（也可直接拖入或粘贴图片）"`）。
   - 支持**拖拽上传**（拖入 `.pet-composer` 时加 `data-drop-active="true"` 虚线高亮框 + 顶部提示 `松手添加附件`）与**剪贴板粘贴图片**（`onPaste` 捕获 `image/*`）。
   - 保持既有 `[展开/收起]`、`[连接状态说明图标]`、`[发送]` 按钮；`canSubmit` 扩展为 `(text.trim() !== '' || readyAttachments.length > 0) && !hasUploadingOrFailedAttachment`；仅在 `outcome === 'accepted'` 时清空文本、附件芯片与 `skillHint`。
4. **`/` 轻量 Skill 选择浮层（`PetSkillPicker`，`data-testid="pet-skill-picker"`）**：
   - **触发条件**：文本域值以 `/` 开头且尚未出现空白字符（正则 `/^\/([^\s]*)$/`），过滤 `snapshot.skills` 中 `valid && enabled` 的技能（含内置 `pet-avatar-creator` 及用户/工作区技能）。
   - **定位与防裁切**：在 `.pet-composer` 内部上方以正常流面板呈现（位于 `.pet-composer__context` 下方、`.pet-bubble__compose` 上方，`max-height: 168px; overflow-y: auto`），天然纳入 `.pet-composer` 的 `popoverHitShape()`，绝不会被透明窗口顶边裁切或落入穿透区。
   - **列表项构成（`role="listbox"` / `role="option"`）**：
     - 首行：等宽 `/<name>`（如 `/pet-avatar-creator`）+ 来源微标签（`内置` / `用户` / `工作区`）。
     - 次行：1 行截断 `description`（`12px`，`--pet-popover-muted`）。
     - 无匹配时显示 1 行静态提示 `没有匹配的技能`（此时按 Enter 按普通文本发送）。
   - **键盘规则**：`ArrowUp` / `ArrowDown` 移动高亮（`aria-activedescendant`）；`Enter` / `Tab` 选中技能并写入 `skillHint` 芯片同时清空 `/prefix`；`Escape` 仅关闭浮层并 `stopPropagation()`，不关闭输入框；若用户直接手打 `/pet-avatar-creator 帮我生成形象` 回车提交，发送前同样识别首个已知 `/skill-name` 填充 `skillHint`。

---

## 3. 右键桌宠菜单（[PetMenu.tsx](../../../apps/desktop/src/renderer/pet/PetMenu.tsx)）升级

保持 `PetMenu` 现有紧凑头部（头像更多开关 + 名称/连接状态 + 设置/退出按钮）与 3 列圆形快捷操作网格（`chat / theme / sound / roam / dress / hide`）**完全不改位、不破坏肌肉记忆**，仅做最小增量升级：

- **宽度微调**：`.pet-root__panel` 从 `min(216px, calc(100% - 24px))` 适度放宽至 **`min(240px, calc(100% - 24px))`**，继续满足 `max-height: calc(100% - 16px); overflow-y: auto` 与退出按钮在正常流内不隐藏（符合 [pet.a11y.test.ts](../../../apps/desktop/src/renderer/pet/pet.a11y.test.ts#L709-L718)）。
- **新增「工作区与模型」紧凑区（`.pet-menu__context`，置于 `.pet-menu__grid` 正下方、细分隔线隔开）**：

```text
┌─────────────────────────────────────┐
│ [头像⌄]  大肥鱼           [⚙] [⏻] │  <- 既有 Header（不变）
│          已连接                     │
├─────────────────────────────────────┤
│    (💬)      (☀)      (🔊)          │  <- 既有 3 列快捷按钮（不变）
├─────────────────────────────────────┤
│ 📁 dsh-pet                   [更换] │  <- 新增：当前工作区行（hover 看完整路径）
│ ◈ deepseek-chat · Magpie        ⌄   │  <- 新增：当前模型行（点击内联展开切换列表）
│   ┌───────────────────────────────┐ │  <- 仅展开时显示（正常流内可滚，不越窗）
│   │ Magpie 模型                   │ │
│   │  ✓ deepseek-chat          图  │ │
│   │    deepseek-reasoner          │ │
│   │ 自定义供应商                  │ │
│   │    gpt-4o · OpenAI        图  │ │
│   │ ───────────────────────────── │ │
│   │  管理模型网关…                │ │
│   └───────────────────────────────┘ │
├─────────────────────────────────────┤
│ [插件设置]  /  [更多折叠项]         │  <- 既有底部项（不变）
└─────────────────────────────────────┘
```

### 3.1 两行详细规格

1. **当前工作区行（`data-testid="pet-menu-workspace-row"`）**：
   - 左侧：14px 文件夹图标 + 目录名（如 `dsh-pet`；未设置显示 `未设工作区`；远端无本机桥显示 `远端工作区`），`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`，`title` 绑定完整路径。
   - 右侧：`[更换]` 按钮（`data-testid="pet-menu-workspace-change"`，`min-height: 26px; padding: 0 8px; font-size: 12px`）。点击调用 Main 原生目录选择器并保存至 `/api/agent-policy`；进行中显示 `切换中…`（`aria-busy="true"`）；断线或远端不可编辑时 `disabled` 并给 `title` 说明。
2. **当前模型行与内联切换列表（`data-testid="pet-menu-model-row"`）**：
   - 触发行按钮（`data-testid="pet-menu-model-toggle"`，`aria-expanded={modelOpen}`, `aria-controls={modelListId}`）：
     - 左侧：14px 模型芯片图标 + 当前生效模型名（如 `deepseek-chat`）+ 柔和来源后缀（`Magpie` 或自定义供应商名；脚本模式显示 `脚本演示`；未配置显示 `未配置模型`），完整信息在 `title`。
     - 右侧：展开箭头 `⌄`。
   - **内联列表（`data-testid="pet-menu-model-list"`，`max-height: 164px; overflow-y: auto`）**：
     - 严格置于 `.pet-menu` 正常流内部，**不使用侧向悬浮子菜单**，避免靠近屏幕边缘被 380px 窗口裁切或命中区错位。
     - 数据来源：合并当前可用的 **Magpie 目录模型** 与 **已配置的手动自定义供应商模型**，按分组小标题（`Magpie 模型` / `自定义供应商`）排列。
     - 单项按钮（`data-testid="pet-menu-model-option-<connectorId>-<modelId>"`）：左起选中勾 `✓`（当前 applied 模型）+ 模型名（截断）+ 可选 `图` 微徽标（当 `supportsImages === true`）。
     - **点击切换语义**：走与设置台完全一致的 `companion.saveModel(...)` CAS 提交；若前台正在生成（`agent.status === 'busy'`），按钮禁用并提示 `正在回复，请稍候切换`；离线时禁用；失败时在菜单底部 `.pet-menu__error`（`role="alert"`）诚实回报原因，不篡改选中态。
     - **无可用模型空态**：列表内展示 `暂无可用模型` + 按钮 `[配置模型网关]`（`data-testid="pet-menu-model-configure"`），点击调用 `window.petSettings.open({ section: 'model' })` 并关闭菜单。
     - **底部管理入口**：有模型时列表末行保留静默按钮 `[管理模型网关…]` 跳转 `model` 页（`window.petSettings.open({ section: 'model' })`）。

---

## 4. 设置台 3 个页面扩展规范（沿用 `minimal-ui` / `@pet/ui-kit`）

### 4.1 模型网关页（[model.tsx](../../../apps/desktop/src/renderer/console/pages/model.tsx)，复刻 DSH 风格）

改造原仅包一层 `ModelCard` + `ModelDialog` 的结构，改为上下两张清晰主卡 + 顶部真实生效概览（遵循 [model-settings.md](../../spec/frontend/model-settings.md) 全部 CAS 与凭据契约）：

#### 区块 A · 当前生效状态条（置于页顶或并入首个卡片头部）

- 严格区分 **已保存（desired）**、**已应用（applied）**、**已启用（enabled）** 与 **已验证（verified）** 四类服务端事实，绝不因保存返回 200 就画「已验证」。
- 展示：当前生效网关与模型名 + `<Status>` 标签 + 能力徽标（`.badge`：`支持图片` / `仅文本`；如有 Magpie 图像模型另显 `生图已就绪` / `生图未配置`）。
- 断线时顶部展示 `.config-banner--warn`：「Agent 当前未连接，以下为上次读取的配置，暂不可保存或测试。」。

#### 区块 B · Card 1：`Magpie 网关（默认内置）`（`data-testid="model-magpie-card"`）

1. **头部**：标题 `Magpie 网关（默认内置）` + 右侧 `<Status>`（`已连接` / `未启动` / `未接入`）。
2. **文本对话模型子区**：复用 [MagpieModelPicker.tsx](../../../apps/desktop/src/renderer/shared/MagpieModelPicker.tsx)（设置台标准密度：来源下拉、文本模型下拉、`[刷新目录]`、`[保存并启用]`、`[测试模型]`、真实状态与错误区）。
3. **图像生成模型子区**（以 `1px solid var(--line)` 分隔，不另套圆角卡）：
   - 标题行：`图像生成模型` + `<Status tone={imageReady ? 'ok' : 'warn'}>`（`已就绪` / `未配置图像模型`）。
   - 控件行：原生 `<Select>`（数据来自 `snapshot.imageModels` / `/api/model/image-catalog`，见 [companion-model.ts](../../../packages/contracts/src/companion-model.ts#L68-L75)，选项包含 `models[]` 并回显 `defaultModelId`，`status !== 'ready'` 时禁用并显示真实空态原因）+ `[刷新目录]`（`size="small"`）。
   - 说明文案（`.card__note`）：「内置形象创作技能（`pet-avatar-creator`）默认调用 Magpie 图像生成接口。若未配置图像模型，生图时会明确提示先到 Magpie 完成配置。」

#### 区块 C · Card 2：`手动自定义供应商`（`data-testid="model-manual-card"`，DSH 风格）

1. **头部**：标题 `手动自定义供应商` + 右侧主按钮 `[新增供应商]`（`variant="primary" size="small" icon={<Icon name="plus" />}`, `data-testid="manual-provider-add"`）。
2. **说明**：`.card__note` — 「添加任意 OpenAI 兼容接口。API Key 仅写入本机凭据代理，保存后不回显明文。」
3. **空态**：`.plugin-empty` 虚线块 +「尚未配置自定义供应商。」+ `[新增供应商]`。
4. **供应商列表（每项为 `.manual-provider` 细边分组块，支持折叠/展开编辑，不套 20px 白卡）**：
   - **折叠态摘要行**：供应商名称 + Base URL（等宽次要色）+ 密钥状态（`已保存 Key` / `未设 Key` / `免 Key`）+ 生效标记（`<Status tone="ok">当前使用</Status>`，仅 applied 时）+ 动作按钮：`[编辑]` / `[收起]`、`[设为当前]`、`[删除]`（`IconButton variant="danger"`，弹出 `@pet/ui-kit` `<Dialog>` 二次确认，初始焦点落 `[取消]`）。
   - **展开态编辑表单（字段逐一锁定，零歧义）**：
     - **名称（`label`）**：`<Field label="名称">`（必填，占位 `如 DeepSeek 官方 / 自建网关`）。
     - **Base URL（`baseUrl`）**：`<Field label="Base URL" hint="填写 OpenAI 兼容接口地址，仅支持 HTTPS 或本机回环地址。">`（`type="url"`，占位 `https://api.deepseek.com/v1`）。
     - **鉴权与 API Key**：
       - 单行 `<Switch label="需要 API Key" />`（对应 `authMode: 'api-key' | 'none'`）。
       - 开启时展示 `<Field label="API Key" hint="仅用于写入凭据代理，不会回显明文；留空表示保持现有密钥不变。">`：
         - `.model-inline` 组合行：`<input type="password">`（带只对本次未提交输入生效的显示/隐藏眼图标按钮）+ 右侧 `[清除已存 Key]` 按钮（仅在 `credential.available && credential.writable` 时出现；空输入框提交**绝不等同于删除**）。
         - 严格遵守 [model-settings.md](../../spec/frontend/model-settings.md)：草稿中的 Key 只留组件内存，在提交派发、`baseUrl` 变更或切换 `authMode` 时立即清空。
     - **模型列表与 `[获取模型]`**：
       - 工具行：小标题 `模型列表` + `[获取模型]`（`data-testid="manual-provider-fetch-models"`，调用 `fetchModels({ connectionId, command: { providerId, expectedConfigRevision, expectedCredentialVersion } })`，见 [companion-model.ts](../../../packages/contracts/src/companion-model.ts#L56-L66)；由于拉取使用已保存供应商的凭据绑定，当供应商尚未保存或 `baseUrl`/Key 有未保存草稿时，按钮旁给柔和提示「请先保存供应商配置再获取模型」或禁用防误发；不触发推理，10s 超时，成功回显 `已获取 N 个模型`，失败展示真实原因）+ `[手动添加模型]`（`variant="ghost" size="small"`，允许在远端无 `/models` 时手填模型 ID）。
       - **逐项模型配置行（`.manual-model-row`）**：
         - 单选圆点（设为该供应商默认模型）+ 模型 ID（等宽只读或手动项可编辑）+ 可选显示名。
         - 3 项精确元数据控件（宽屏 3 列齐排，`<= 720px` 自动折为单/双列防溢出）：
           1. **`上下文长度`**（`contextWindow`）：`type="number"`, `min={1024}`, `max={2000000}`, `step={1024}`, 占位 `128000`
           2. **`最大输出 Token`**（`maxOutputTokens`）：`type="number"`, `min={256}`, `max={256000}`, `step={256}`, 占位 `8192`
           3. **`支持图片`**（`supportsImages`）：紧凑原生开关/勾选框（`role="switch"`, 标签 `支持图片`）
         - 末尾删除该模型图标按钮（`IconButton` `x`）。
     - **底部操作与探针状态行（`.card__foot`）**：
       - `[保存]`（`variant="primary"`, `data-testid="manual-provider-save"`）：按草稿捕获的 `profileRevision` / `configRevision` 走 CAS 保存；有新输入 Key 时串联写凭据；未改非密字段仅填 Key 时只发一次凭据请求。
       - `[保存并启用]`（当该供应商非当前激活连接时提供）。
       - `[测试模型]`（`data-testid="manual-provider-test"`）：仅在已保存且当前有选中模型时启用，发 `POST /api/model/test` 显式探针（`Reply with OK.`）。
       - **真实状态标签（`role="status"`, `data-testid="manual-provider-check-status"`）**：
         - `未测试`（`muted`）/ `正在测试连接…`（`warn`）/ `连接测试通过 · <elapsedMs>ms`（`ok`）/ `连接测试失败：<error>`（`danger`）/ `配置已修改，请先保存再测试`（`warn`）。
       - **外部冲突恢复条**：若服务端 `profileRevision` / `configRevision` 在编辑期间变更，保留用户输入并显示 `.config-banner--warn` + `[同步最新基线]` 按钮（只刷新基线不清空草稿）。

---

### 4.2 权限与数据页（[permissions.tsx](../../../apps/desktop/src/renderer/console/pages/permissions.tsx)）

在既有桌面插件安全区块**上方**新增 3 张 Agent 权限与审计卡片，并与外壳顶部的 [ApprovalNotice](../../../apps/desktop/src/renderer/console/console-approvals.tsx) 汇总计数打通（`totalPending = pluginPending + agentPending`）：

#### Card 1 · `Agent 待审批请求`（`data-testid="agent-approval-queue"`）

- 与桌宠气泡**单份队列双向同步**（同一来源 `companion.state.snapshot.pendingApprovals`）；在气泡或设置台任一处提交决定，另一处随快照推送立即收敛。
- 无待审批时显示柔和空态 `没有等待审批的 Agent 操作`；有待审批时逐行渲染：
  - 工具类型标签 + 风险 `<Status>` + `summary` + 等宽 `target`（超长可展开）+ 等宽倒计时（`剩余 Xs` / `已超时，等待结果`）。
  - 右侧操作：`[仅本次允许]`（`variant="primary"`）、`[拒绝]`、可展开的 `[拒绝并说明]` 短输入框（与气泡审批卡能力完全对齐）。

#### Card 2 · `Agent 工作区与操作权限`（`data-testid="agent-policy-card"`）

1. **当前工作区行**：
   - 左：`工作区目录` + 等宽完整路径（`overflow-wrap: anywhere`；未配置显示 `尚未选择工作区`）+ 说明 `更换工作区会立即递增策略代次并作废旧的待审批项。`
   - 右：`[更换文件夹]`（`data-testid="agent-workspace-pick"`，调 Main 原生目录选择器）+ 静默 `[使用默认目录]`（非默认时显示）。远端模式不可本地选择时禁用并说明。
2. **4 档命名预设（`.choices` 2×2 原生单选卡片网格，严格复用 [permissions.tsx](../../../apps/desktop/src/renderer/console/pages/permissions.tsx#L321-L342) 的形态）**：
   - 标题行：`权限预设` + 右侧当前派生状态（当下方两维组合不匹配 4 档之一时显示 `<Status tone="warn" data-testid="agent-policy-custom-badge">自定义</Status>`，且 4 张单选卡均不勾选）：
     1. **`只读安全`**（`safe-readonly`）：`read-only` + `ask` — `仅自动读取工作区文件，写文件与命令前一律询问。`
     2. **`工作区协作（推荐）`**（`workspace-ask`，默认）：`workspace-write` + `ask` — `限制在工作区内操作，写入与命令执行前逐次询问。`
     3. **`工作区自动`**（`workspace-auto`）：`workspace-write` + `auto-workspace` — `工作区内读写自动放行；越界、高危命令或联网仍询问。`
     4. **`完整权限`**（`full-access`，标注高风险）：`full-access` + `ask` — `允许访问工作区外路径与系统命令，需二次确认开启。`
3. **底部两维细调旋钮 + 网络策略（同卡内以 `1px solid var(--line)` 分隔，使用既有 `.segmented` 原生分段单选）**：
   - **操作范围（`scope`）**：`只读`（`read-only`） | `工作区`（`workspace-write`） | `完整路径`（`full-access`）
   - **审批策略（`approval`）**：`每次询问`（`ask`） | `工作区自动`（`auto-workspace`） | `从不询问`（`never`）
   - **网络访问（`networkPolicy`）**：`禁止联网`（`deny`） | `联网前询问`（`ask`） | `自动允许`（`allow`）
   - 说明：任意旋钮修改先经 CAS（`expectedRevision`）写入 `updateAgentPolicy`；预设派生与反向映射**直接导入** `@pet/contracts` 的 `deriveAgentPermissionPreset` 与 `agentPresetToDials`（[agent-policy.ts](../../../packages/contracts/src/agent-policy.ts#L41-L56)）；若触及 `full-access` 或 `never`，先拦截弹窗确认，确认后随命令附带 `confirmFullAccess: true`。
4. **切换至高风险权限的二次确认 `Dialog`（`data-testid="agent-full-access-dialog"`）**：
   - 触发条件：点选 `完整权限` 预设、将 `scope` 切至 `full-access`，或将 `approval` 切至 `never`。
   - 复用 `@pet/ui-kit` `<Dialog>`（原生 `showModal`、Tab 回绕、Escape 关闭还原原选项）：
     - 标题：`确认开启高风险权限？`
     - 正文：清楚列出即将放宽的边界（工作区外路径访问 / 跳过执行前审批）、潜在文件改动风险，以及「随时可切回「工作区协作」立即生效」。
     - 页脚：`<Button data-autofocus onClick={cancel}>取消</Button>`（**强制初始焦点给取消**）+ `<Button variant="danger" data-testid="agent-full-access-confirm" onClick={confirm}>确认开启</Button>`。

#### Card 3 · `Agent 工具审计`（`data-testid="agent-audit-card"`）

- 严格复用既有 `AuditSection` 的表格与按钮样式（[permissions.tsx](../../../apps/desktop/src/renderer/console/pages/permissions.tsx#L441-L539)），分页对接 [agent-approval.ts](../../../packages/contracts/src/agent-approval.ts#L80-L99) 的游标分页 `AgentAuditPage`（`entries` + `next: string | null`）。
- 顶栏右侧：`[刷新]` + 3 枚紧凑过滤胶囊（`全部` / `审批` / `拒绝或失败`）。
- 表格 4 列（`overflow-wrap: anywhere`）：`时间`（`HH:mm:ss`） | `工具`（中文名 + 等宽 `toolName`） | `风险与摘要`（`riskTier` 标签 + `#<shortDigest(targetHash)>` 与可选错误码文案） | `事件`（`<Status>`：`请求` / `已允许` / `已拒绝` / `已超时` / `已取消` / `开始执行` / `已完成` / `失败`）。
- 底部：`已加载 N 条` + `[加载更多]`（当 `page.next !== null` 时可用；全部加载完毕显示 `没有更早的记录`）。

> **既有插件安全区保留**：原「待审批请求」「来源信任」「恢复内置功能」「审计」「本地数据」保持在下方完整保留，仅将原插件审批卡与审计卡标题微调为 `插件待审批请求` 与 `插件权限审计` 以避免语义混淆。

---

### 4.3 技能管理区块（[plugins.tsx](../../../apps/desktop/src/renderer/console/pages/plugins.tsx)）与对话页（[conversation.tsx](../../../apps/desktop/src/renderer/console/pages/conversation.tsx)）

#### A · 技能管理区块（置于 `plugins.tsx` 顶部 `RunSection` 下方）

- 以单张 `<Card title="Agent 技能（Skills）" testId="skills-card">` 呈现，同时将新插件（`pet.agent-tools`、`pet.skill-filesystem`、`pet.tool-avatar`、`pet.model-connection-manual`）补入 `MODULES` 对应分组，不落入「其他」。
- **卡片头部右侧动作**：
  - `[刷新]`（`data-testid="skills-refresh"`，重新读取 `/api/skills`）
  - `[打开用户技能目录]`（`data-testid="skills-open-user-dir"`，`icon={<Icon name="folder" />}`，经 Main IPC 打开 `<userData>/skills`；远端模式禁用并给 `title` 说明）。
- **三级分组列表**（沿用 `.plugin-module` + `.plugin-rows` 细分隔线，不嵌套卡片）：
  1. **工作区技能**（`<workspace>/.agents/skills` · 同名优先覆盖下级）
  2. **用户技能**（`<userData>/skills` · 无条目时提示「将含 `SKILL.md` 的目录放入用户技能文件夹后点击刷新即可加载。」）
  3. **内置技能**（`<appResources>/skills` · 包含内置 `pet-avatar-creator`）
- **单条 Skill 行（`data-testid="skill-row-<tier>-<name>"`）**：
  - 名称（等宽 `name`，如 `pet-avatar-creator`）+ 层级微标签（`.plugin-row__tag`：`工作区` / `用户` / `内置`）+ 同名覆盖提示（`覆盖下级` / `已被上级覆盖`）。
  - 描述：`description`（`.plugin-row__note`）。
  - 状态与开关：`<Status>`（`已启用` / `已停用` / `校验失败`）+ 原生开关 `<input type="checkbox" role="switch" data-testid="skill-toggle-<tier>-<name>">`（调用 `POST /api/skills` 切换启用；校验失败或断线时禁用）。
  - **校验错误提示**：`!skill.valid` 时行内展示 `role="alert"` 红色具体错误（如 `缺少 frontmatter description` / `检测到符号链接` / `SKILL.md 超过 64 KiB`），开关锁定为关闭。

#### B · 对话页扩展（[conversation.tsx](../../../apps/desktop/src/renderer/console/pages/conversation.tsx)）

1. **审批 / 澄清同步提示条**：
   - 当 `pendingApprovals.length > 0` 或 `pendingPrompts.length > 0` 时，在 `.chat-composer` 正上方嵌入一张紧凑内联处理卡（`data-testid="conversation-approval-card"` / `data-testid="conversation-prompt-card"`），交互能力与桌宠气泡完全一致（`[仅本次允许]` / `[拒绝]` / `[拒绝并说明]`、`ask_user`、`workspace-pick`），任一处决策另一处立即收敛。
2. **工具活动单行条**：
   - 运行中在 `.chat-composer` 上方显示与气泡同语义的单行工具进度条与 `[停止]` 按钮。
3. **消息附件渲染**：
   - `MessageRow` 支持渲染 `message.materials`（用户上传的参考图/文件显示缩略图或文件名+大小；助手产物复用既有 `saveMaterial` 下载）。
4. **输入区增强（镜像 `PetComposer`）**：
   - `.chat-composer` 左侧加附件按钮（`data-testid="conversation-attach"`），支持拖入文件、粘贴图片、最多 4 个附件芯片展示与移除，共享完全一致的大小校验和 `!supportsImages` 诚实警告条。
   - 输入 `/` 弹出与 `PetComposer` 同源的轻量 Skill 选择列表（`data-testid="conversation-skill-picker"`）及已选 Skill 芯片。
   - `.chat-send-state` 状态行补充实时上下文：`<modelLabel> · 工作区：<workspaceBasename> · <presetLabel> · Enter 发送，Shift + Enter 换行`。

---

## 5. DOM `data-testid`、键盘无障碍与组件拆分清单（WP7b 落地蓝图）

### 5.1 推荐组件拆分与严格状态来源

> **红线**：以下所有 UI 组件均只消费 props / hooks 投影，**绝不**直接写本地配置、存明文密钥、构造本地路径或绕过 `connectionId` 栅栏。

| 路径 | 职责 | 状态与动作来源 |
| --- | --- | --- |
| `apps/desktop/src/renderer/shared/agent-labels.ts`（新增纯函数） | 工具中文名、8 档 `AgentToolRiskTier` 标签/语气、4 档预设中文说明、审计事件文案（预设派生复用 `@pet/contracts` 的 `deriveAgentPermissionPreset`） | 纯函数，零副作用 |
| `apps/desktop/src/renderer/shared/attachment-rules.ts`（新增纯函数） | 附件数量（`<=4`）、单图（`<=8MB`）、总大小（`<=32MB`）、MIME 校验与 `!supportsImages` 提示推导 | 引用 `@pet/contracts` 常量 |
| `apps/desktop/src/renderer/shared/skill-filter.ts`（新增纯函数） | `/prefix` 识别、启用技能过滤排序、提交前首 token 解析为 `skillHint` | 纯函数，Pet 与 Console 共享 |
| `apps/desktop/src/renderer/shared/use-attachments.ts`（新增 hook） | 管理待发送附件列表、本地预览 URL 生命周期释放、经 `companion.uploadMaterial` 上传与重试 | 消费 `CompanionView` |
| `apps/desktop/src/renderer/pet/FirstRunWorkspaceStep.tsx`（新增） | Step 3 选择文件夹 / 默认工作区 / 路径确认回显 | 投影 `useAgentPolicy()` + `useFirstRun()` |
| `apps/desktop/src/renderer/pet/FirstRunModelStep.tsx`（新增） | Step 2 路线选择（Magpie vs 手动）+ 手动配置实时等待态 + 嵌入 `MagpieModelPicker` | 投影 `companion.state.snapshot.model` + `window.petSettings` |
| `apps/desktop/src/renderer/pet/PetApprovalCard.tsx`（新增） | 一次性审批卡（展开详情、300ms 防误触、拒绝并说明、超时/断线收敛） | 投影 `snapshot.pendingApprovals[0]` |
| `apps/desktop/src/renderer/pet/PetPromptCard.tsx`（新增） | 单步 `ask_user` 与 `workspace-pick` 卡片 | 投影 `snapshot.pendingPrompts[0]` |
| `apps/desktop/src/renderer/pet/PetActivityStrip.tsx`（新增） | 单行工具活动进度条 + 简要摘要抽屉 + `[停止]` | 投影 `snapshot.toolActivity` & 后台 `tasks` |
| `apps/desktop/src/renderer/pet/PetSkillPicker.tsx`（新增） | `/` 轻量技能浮层（键盘上下选中 + 过滤） | 投影 `snapshot.skills` |
| `apps/desktop/src/renderer/pet/PetComposer.tsx`（扩展） | 状态胶囊、附件上传芯片与拖放/粘贴、接入 `PetSkillPicker` | `props` 投影（`workspace`, `preset`, `supportsImages`, `skills`） |
| `apps/desktop/src/renderer/pet/PetMenu.tsx`（扩展） | 新增「当前工作区」行与「当前模型」内联切换列表 | `props` 投影（`workspace`, `activeModel`, `availableModels`, 回调） |
| `apps/desktop/src/renderer/console/pages/ManualProvidersCard.tsx`（新增） | DSH 风格自定义供应商 CRUD、获取模型、每模型元数据、`[测试模型]` 与凭据写清 | 消费 `CompanionView` + `model-settings.md` CAS 规则 |
| `apps/desktop/src/renderer/console/pages/model.tsx`（扩展） | 组合「生效概览 + Magpie（文本+生图）+ `ManualProvidersCard`」 | 消费 `CompanionView` |
| `apps/desktop/src/renderer/console/pages/AgentPermissionsSection.tsx`（新增） | Agent 待审批队列 + 工作区 + 4 档预设 + 两维旋钮 + 高风险确认 `Dialog` + Agent 审计分页表 | 消费 `CompanionView` / `useAgentPolicy()` |
| `apps/desktop/src/renderer/console/pages/permissions.tsx`（扩展） | 顶部挂载 `AgentPermissionsSection`，保留下方插件安全区 | 消费 `CompanionView` + `security` |
| `apps/desktop/src/renderer/console/pages/AgentSkillsCard.tsx`（新增） | 三级 Skill 分组列表、启用开关、校验错误、打开用户目录 | 消费 `CompanionView` |
| `apps/desktop/src/renderer/console/pages/plugins.tsx`（扩展） | 顶部挂 `AgentSkillsCard`，补齐 `MODULES` 新插件 ID | 消费 `snapshot` + `CompanionView` |
| `apps/desktop/src/renderer/console/pages/conversation.tsx`（扩展） | 镜像审批/问答条、工具进度条、附件芯片、`/` 技能浮层与上下文底栏 | 复用 `use-attachments.ts` & `skill-filter.ts` |

### 5.2 关键 `data-testid` 清单

| 模块 | `data-testid` | 元素 |
| --- | --- | --- |
| **首次引导** | `first-run-step-label` | 顶部步骤标签（`第 X/4 步`） |
| | `first-run-model-magpie` / `first-run-model-manual` | Step 2 双分流选项按钮 |
| | `first-run-model-manual-wait` / `first-run-model-manual-continue` | 手动等待状态盒 / 点亮后的「进入下一步」 |
| | `first-run-model-reopen-console` / `first-run-model-back` | 再次打开模型网关 / 返回重选 |
| | `first-run-workspace-pick` / `first-run-workspace-default` | Step 3 选择文件夹 / 使用默认工作区 |
| | `first-run-workspace-preview` / `first-run-workspace-continue` / `first-run-workspace-repick` | 已选路径回显 / 继续 / 重新选择 |
| **气泡原语** | `pet-approval-card` / `pet-approval-risk` / `pet-approval-target` / `pet-approval-expand` | 审批卡片主体 / 风险标签 / 目标预览 / 展开详情 |
| | `pet-approval-allow` / `pet-approval-deny` / `pet-approval-deny-reason-toggle` | 仅本次允许 / 拒绝 / 展开拒绝原因 |
| | `pet-approval-deny-reason-input` / `pet-approval-deny-reason-submit` | 拒绝理由输入框 / 提交拒绝 |
| | `pet-prompt-card` / `pet-prompt-option-<index>` / `pet-prompt-input` / `pet-prompt-submit` / `pet-prompt-cancel` | `ask_user` 卡片与交互控件 |
| | `pet-prompt-workspace-pick` / `pet-prompt-workspace-cancel` | `workspace-pick` 卡片动作 |
| | `pet-activity-strip` / `pet-activity-toggle` / `pet-activity-drawer` / `pet-activity-stop` | 1 行工具进度条、摘要抽屉与停止按钮 |
| **输入框增强** | `pet-composer-workspace` / `pet-composer-preset` | 顶部工作区胶囊 / 权限档位胶囊 |
| | `pet-composer-attach` / `pet-attachment-chip-<id>` / `pet-attachment-remove-<id>` | 附件按钮 / 芯片 / 移除 |
| | `pet-composer-image-unsupported` | 当前模型不支持图片时的诚实提示 |
| | `pet-skill-picker` / `pet-skill-option-<name>` / `pet-composer-skill-chip` | `/` 技能浮层、选项与已选芯片 |
| **右键菜单** | `pet-menu-workspace-row` / `pet-menu-workspace-change` | 工作区行 / 更换按钮 |
| | `pet-menu-model-row` / `pet-menu-model-toggle` / `pet-menu-model-list` | 模型行 / 展开触发 / 内联切换列表 |
| | `pet-menu-model-option-<connectorId>-<modelId>` / `pet-menu-model-configure` | 模型切换项 / 空态去配置按钮 |
| **设置台·模型** | `model-active-summary` / `model-magpie-card` / `model-magpie-image-select` | 生效概览 / Magpie 卡 / 图像模型选择 |
| | `model-manual-card` / `manual-provider-add` / `manual-provider-<id>` | 自定义供应商卡 / 新增 / 供应商块 |
| | `manual-provider-name` / `manual-provider-base-url` / `manual-provider-api-key` / `manual-provider-clear-key` | 供应商表单字段与清 Key |
| | `manual-provider-fetch-models` / `manual-model-row-<modelId>` | 获取模型 / 逐模型行 |
| | `manual-model-ctx-<modelId>` / `manual-model-max-out-<modelId>` / `manual-model-images-<modelId>` | 上下文长度 / 最大输出 / 支持图片开关 |
| | `manual-provider-save` / `manual-provider-test` / `manual-provider-check-status` / `manual-provider-delete-<id>` | 保存 / 测试模型 / 状态 / 删除 |
| **设置台·权限** | `agent-approval-queue` / `agent-approval-allow-<id>` / `agent-approval-deny-<id>` | Agent 审批队列与决策按钮 |
| | `agent-policy-card` / `agent-workspace-pick` / `agent-policy-custom-badge` | 工作区与策略卡 / 更换目录 / 自定义派生态 |
| | `agent-preset-<id>` / `agent-dial-scope-<v>` / `agent-dial-approval-<v>` / `agent-dial-network-<v>` | 4 档预设 / 两维旋钮 / 网络策略 |
| | `agent-full-access-dialog` / `agent-full-access-confirm` | 高风险权限二次确认对话框与确认钮 |
| | `agent-audit-card` / `agent-audit-refresh` / `agent-audit-filter-<kind>` | Agent 审计表与过滤 |
| **设置台·技能与对话** | `skills-card` / `skills-open-user-dir` / `skill-row-<tier>-<name>` / `skill-toggle-<tier>-<name>` | 技能管理卡、目录入口与开关 |
| | `conversation-approval-card` / `conversation-attach` / `conversation-skill-picker` | 对话页镜像审批、附件与技能浮层 |

### 5.3 键盘无障碍速查表

| 交互表面 | 初始焦点 | `Escape` 行为 | 其他关键键盘规则 |
| --- | --- | --- | --- |
| `PetApprovalCard` | 仅窗口已聚焦时落卡片容器（`tabIndex=-1`）；**绝不聚焦 `[仅本次允许]`** | 卡片本体 `closable: false` 不关闭；展开拒绝理由输入框时仅收起输入框并归还焦点 | 300ms 防误确认窗；Tab 顺序：`[展开详情]` → `[拒绝]` → `[拒绝并说明]` → `[仅本次允许]` |
| `PetPromptCard` | 窗口已聚焦时落卡片容器或首个安全控件 | `closable: false` 不隐藏卡片 | `ask_user` 输入框内 Enter 提交（IME 组词 `isComposing/229` 除外） |
| `PetSkillPicker` | 焦点始终留在 `PetComposer` 的 `<textarea>`，用 `aria-activedescendant` 指向高亮项 | **仅关闭浮层**（`stopPropagation()`），不关 `PetComposer` | `ArrowUp`/`ArrowDown` 循环移动；`Enter`/`Tab` 选中填入芯片 |
| `PetMenu` 模型列表 | 展开后焦点留在触发钮，Tab 顺次进入列表项 | 列表展开时先收起列表；已收起时关闭菜单并把焦点还给桌宠角色 | 所有按钮带可见 `:focus-visible` 焦点环 |
| 高风险确认 `Dialog` | `data-autofocus` 强制落在 **`[取消]`** | 关闭对话框且不改动原权限策略，焦点还原至触发控件 | 原生 `<dialog>` Tab 首尾回绕 |

### 5.4 WP7b 必测用例清单

1. **首次引导状态机测试**（扩展 `first-run.test.ts` + 新增 `first-run-flow.test.tsx`）：
   - 完整 4 步正向流（部署 → Magpie 选模测试 → 选工作区 → 语音跳过）。
   - Step 2 点 `[手动配置供应商]` 调用 `window.petSettings.open({ section: 'model' })` 后进入等待态；收到 `verified` 快照自动点亮 `[进入下一步]`；断线或测试失败保持禁用并报实话。
   - Step 3 原生选择器取消不报错、使用默认工作区正常回显路径并推进；重启恢复精确回到未完成步骤（`pendingLocalModel` / `pendingLocalWorkspace` / `pendingLocalVoice`）。
2. **桌宠气泡原语组件测试**（新增 `pet-agent-primitives.test.tsx`）：
   - 审批卡：`closable=false` 下无关闭钮且 Esc 无效；初始焦点不在 `[仅本次允许]`；300ms 内误点允许不派发；`[拒绝并说明]` 带理由提交；断线/超时自动禁用；被设置台处理后快照移除立即收敛。
   - `ask_user` / `workspace-pick` 卡片单步提交与取消；远端模式禁选本机目录。
   - `PetActivityStrip` 单行截断、摘要展开、`[停止]` 调 `stopForeground`/`stopTask`、`reducedMotion` 停动画。
   - `PetComposer`：附件上限（>4、>8MB 图、>32MB 总）诚实报错；`supportsImages=false` 附图片时展示诚实警告；`/` 触发 `PetSkillPicker` 的上下键/Enter/Esc 隔离（不关输入框）。
3. **右键菜单测试**（扩展 `pet-menu.test.tsx`）：
   - 展示当前工作区名 + `title` 完整路径 + 点 `[更换]` 触发回调；展开模型列表覆盖 Magpie 与手动供应商；点击模型触发切换；无可用模型时展示 `[配置模型网关]`。
4. **设置台页面测试**（扩展 `app-pages.test.tsx` + 新增 `model-manual.test.tsx` / `agent-permissions.test.tsx` / `skills-section.test.tsx`）：
   - 手动供应商：新增/编辑/删除、API Key 写入不回显且改 `baseUrl` 自动清空、空输入不删旧 Key、`[获取模型]`、每模型 `contextWindow`/`maxOutputTokens`/`supportsImages` 编辑、`[测试模型]` 与外部 CAS 冲突保留草稿。
   - 权限页：4 档预设与两维旋钮联动、不匹配组合派生 `自定义` 徽标、切 `完整权限`/`full-access`/`never` 弹确认 `Dialog` 且初始焦点在 `取消`、Agent 审批队列双向收敛、审计分页与过滤。
   - 技能区块：三级目录分组、`pet-avatar-creator` 内置展示、校验失败禁用开关并显示 `role="alert"`。
5. **既有回归门禁（不可破坏）**：
   - `apps/desktop/src/renderer/pet/pet.a11y.test.ts`（所有 WCAG 对比度、最小字号、气泡/退出不可隐藏与 `App.tsx` 命中区规则全绿）。

---

## 6. 下游契约对齐交接点（已核对 WP0 实时落盘契约，供 WP7a / WP7b 直接消费）

本规范已对照 WP0 实时产出的 [agent-policy.ts](../../../packages/contracts/src/agent-policy.ts)、[agent-approval.ts](../../../packages/contracts/src/agent-approval.ts)、[agent-skill.ts](../../../packages/contracts/src/agent-skill.ts)、[companion-model.ts](../../../packages/contracts/src/companion-model.ts)、[companion.ts](../../../packages/contracts/src/companion.ts)、[console.ts](../../../packages/contracts/src/console.ts) 与 [desktop-companion.ts](../../../packages/contracts/src/desktop-companion.ts) 完成口径对齐。以下 6 项为 WP7a（及必要时的 WP0 小补丁）和 WP7b 的精确交接点：

1. **`SettingsLauncher` 目标页对齐（[console.ts](../../../packages/contracts/src/console.ts#L98-L130)）**：
   - WP0 已新增 `SettingsSectionOpenRequest`（`{ section: 'model' }`），故模型页跳转统一调用 `window.petSettings.open({ section: 'model' })`（WP7a Main 侧将其归一为 `navigate({ view: 'model' })`）。
   - **待补缺口**：`STATIC_SETTINGS_DESTINATIONS` 当前仍缺 `'permissions'`（`PetComposer` 权限胶囊需直达权限页）。建议 WP0/WP7a 将 `'permissions'`（及 `'model'`）补入 `STATIC_SETTINGS_DESTINATIONS`，使 `{ view: 'permissions' }` 与 `{ section: 'model' }` 均被合法放行（[console-app.tsx](../../../apps/desktop/src/renderer/console/console-app.tsx#L174) 已按 `request.view` 直接分发）。
2. **Step 3 首次引导工作区持久化与默认工作区桥方法（[desktop-companion.ts](../../../packages/contracts/src/desktop-companion.ts#L72-L130)）**：
   - WP0 当前 `DeploymentChoice` 仅有 `pendingLocalModel?: true` 与 `pendingLocalVoice?: true`，`DesktopCompanionAgentBridge` 仅有 `pickWorkspaceDirectory`（无一键默认工作区接口）。
   - 建议 WP7a（必要时同步补契约）补充：① `DeploymentChoice.pendingLocalWorkspace?: true` + `completeLocalWorkspaceSetup({ connectionId })` 支撑 Step 3 重启续接与 QQ 邀请门控；② `useDefaultWorkspace({ connectionId, expectedRevision })`（或复用 `pickWorkspaceDirectory` 的显式 `useDefault: true` 参数）及默认路径只读展示字段，避免渲染层自行拼接 `<userData>/workspace`。
3. **手动模型凭据写入与 Agent 审计分页读取桥方法（WP7a）**：
   - `DesktopCompanionAgentBridge` 已就绪 `uploadMaterial`、`updateAgentPolicy`、`pickWorkspaceDirectory`、`decideAgentApproval`、`answerAgentPrompt`、`readSkills`、`toggleSkill`、`openUserSkillsDirectory`、`fetchModels`。
   - **待补缺口**：设置台「模型网关」页写/清自定义供应商 API Key 需暴露 `writeModelCredential({ connectionId, command: CompanionModelCredentialCommand })`（绝不回显明文）；设置台「权限与数据」页的 Agent 审计分页表需暴露 `readAgentAudit({ connectionId, cursor?, limit? }) => Promise<Result<AgentAuditPage>>`；设置台「模型网关」页主动刷新生图目录可复用 `refresh()` 或补 `readImageCatalog({ connectionId })`。
4. **手动模型验证收口（`completeAgentSetup`）**：
   - 现有 `use-companion.ts` 中 `completeAgentSetup(proof)` 仅校验 `verifiesMagpieModel`；WP7a/WP7b 需允许当 `desired.mode === 'model'` 且 `applied` 绑定已通过真实网络测试（`check.state === 'verified' && check.evidence === 'network' && sameModelBinding(check.binding, applied)`）时，无论是 Magpie 还是手动供应商，均可通过 `commandId` 完成 Step 2 收口。
5. **`PetState` 与 `RoamController` 同步**：
   - [companion-state.ts](../../../apps/desktop/src/renderer/shared/companion-state.ts) 的 `petStateOf` 在存在 `pendingApprovals.length > 0 || pendingPrompts.length > 0` 时优先返回 `'listening'`，在存在 `toolActivity` 运行项时返回 `'thinking'`；`App.tsx` 的 `roamContext` 在上述任一条件成立时暂停漫游。
6. **设置台顶部审批横幅汇总**：
   - [console-app.tsx](../../../apps/desktop/src/renderer/console/console-app.tsx#L213) 的 `pendingApprovals` 改为汇总 `插件待审批 + Agent 待审批`，保证用户在任意设置页都能一键跳转 `permissions` 处理。

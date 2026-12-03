# PRD: 内置 Agent 能力闭环（执行工具 · 标准 Skill · 权限审批 · 模型网关与气泡引导）

> 状态：**需求已确认（2026-12-01）· 准备进入 Wave 0 实施**。
> 关联架构基线：[ADR-0010](../../spec/shared/adr/0010-unified-plugin-model.md) · [ADR-0012](../../spec/shared/adr/0012-dsh-style-trust-and-permissions.md) · [ADR-0015](../../spec/shared/adr/0015-independent-continuous-agent-runtime.md) · [ADR-0016](../../spec/shared/adr/0016-cloud-service-and-pluggable-features.md) · [ADR-0017](../../spec/shared/adr/0017-pet-entry-and-agent-lifecycle.md) · [开源调研](research/oss-agent-comparison.md)

## 1. 产品目标与核心解耦原则

把 `dsh-pet` 的内置桌宠 Agent 升级为**功能完整的标准 Agent**，并在整体架构上严格保持三大能力域彼此解耦（统一插件思想）：

- **Agent 运行时层（`companion-runtime` / `companion-service`）**：独立持有身份、状态、工具注册表、Skill 注册表、两维权限与一次性审批网关、异步任务与审计；通过抽象端口对接模型能力、图像生成能力与可替换的 Harness（当前为 `harness-cortico`）。
- **模型网关层（可替换连接插件）**：`model-connection-magpie`（默认内置网关）与新增的手动 OpenAI-compatible 供应商插件彼此独立、热插拔，统一向运行时暴露文本推理、模型目录/元数据（上下文长度、最大输出 token、是否支持图片）与图像生成能力；Agent 内核不硬编码 Magpie 实现细节。
- **桌宠交互与外壳层（`apps/desktop` 气泡 / 右键菜单 / 设置台）**：保持桌宠优先的产品形态，不改造成通用聊天 IDE；气泡负责首次引导、日常对话、轻量进度、单步澄清与一次性审批；右键菜单提供工作区与模型的快捷查看和切换；设置台作为完整管理与查看同一份配置的后台入口。

## 2. 已确认的产品决策（2026-12-01 锁定）

1. **首次引导选工作区 + 三入口查看与切换**：首次启动后的气泡引导阶段即引导用户选择工作区路径（支持原生目录选择器或一键使用推荐目录）；后续可通过 **① 与桌宠对话、② 设置页、③ 右键桌宠菜单（`PetMenu`）** 查看当前工作区并随时更换。
2. **Magpie 优先 + 手动供应商 + 图像生成 + 首次环境引导 + 模型三入口切换**：
   - 首次引导气泡提示需要模型网关环境（如“我需要 Magpie 作为内置模型网关，先为我配置好一个模型，然后进行交流吧。”），下方给出两个选项：
     - **安装配置 Magpie**：沿用现有接入机制将桌宠 Agent 接入 Magpie，从 Magpie 模型列表选用；
     - **手动配置供应商**：直接跳转至设置台「模型网关」页，支持复刻 DSH 风格的新增自定义供应商（`baseUrl`、`apiKey`、拉取远端模型列表、测试连接，以及配置上下文长度 `contextWindow`、最大输出 `maxOutputTokens`、是否支持图片 `supportsImages` 等元数据）。
   - **模型查看与切换支持三入口**：① 模型网关设置页、② 右键桌宠菜单（`PetMenu`）、③ 在气泡内与 Agent 对话让 Agent 自主查询并切换可用模型（受权限与安全回合边界管控，不打断正在提交的当前回复）。
   - **内置 `pet-avatar-creator` 生图能力**：默认消费模型网关（Magpie）提供的图像生成接口；当 Magpie 未配置图像生成模型或网关未就绪时，诚实提醒用户前往 Magpie 配置，绝不伪造生图成功。
3. **Windows 本地权限隔离方式**：采用与 DSH / `ADR-0012` 一致的「工作区边界路径强校验 + 受控工作目录 + 写/命令前逐次审批」方案；远端 Linux 服务继续复用 `cloud-exec` Docker 沙箱。

## 3. 用户可见结果与验收锚点（A1–A9）

### A1 · 首次启动完整气泡引导闭环
- 全新资料启动桌宠后，按顺序在气泡内完成引导（遵循 `ADR-0017`，每步展示真实启动/连接/保存结果，成功后推进）：
  1. **部署方式**：本地部署（默认）或连接远端 Agent（气泡内填远端地址与管理令牌）。
  2. **模型网关配置**：弹出「安装配置 Magpie」与「手动配置供应商」两项；选前者走 Magpie 接入与选模（未安装/未启动时给出真实状态与安装/重试指引）；选后者直达「模型网关」设置页完成配置与测试，回到桌宠自动识别就绪。
  3. **选择工作区路径**：气泡引导用户选择本机文件夹作为当前工作区（或一键启用推荐工作区 `<userData>/workspace`）。
  4. **语音补配（可跳过）**：衔接既有语音引导，完成后进入日常对话。

### A2 · 模型网关双路线与三入口切换（含 Agent 自切模型）
- **Magpie 网关插件**：继续支持 `handoff` 与 `local-gateway`（`127.0.0.1:3425/v1`），同时扩展识别 Magpie 返回的**图像生成模型**及文本模型元数据，通过解耦能力向工具层暴露图像生成接口。
- **手动自定义供应商插件（DSH 风格设置页）**：在「设置 → 模型网关」支持新增/编辑/删除自定义 OpenAI-compatible 供应商，输入 `baseUrl`、`apiKey`（走凭据代理安全存放，绝不明文回传前端），点击「获取模型」拉取列表、点击「测试模型」做真实连通性探针，并为模型配置 `contextWindow`（上下文长度）、`maxOutputTokens`（最大输出 token）与 `supportsImages`（是否支持图片输入）。
- **三入口切换**：设置台模型页、右键桌宠菜单（`PetMenu` 直接显示当前模型并可切换）、以及气泡对话中调用 Agent 的 `model_list` / `model_switch` 工具完成切换（切换请求即时校验目标模型有效性并受权限策略约束，在当前回复提交后的安全边界完成热重建，下一轮对话即生效）。

### A3 · 工作区三入口管理与两维权限预设（DSH 范式）
- 当前工作区可在 **设置台、右键桌宠菜单（`PetMenu`）与气泡对话（通过受控目录选择/宿主工具）** 查看与更换；更换工作区立即递增 `policyEpoch` 并作废旧的待审批项。
- 两维权限旋钮组合为命名预设（不匹配时派生显示 `custom`）：
  - **只读安全**：`read-only` + `ask`
  - **工作区协作（推荐默认）**：`workspace-write` + `ask`
  - **工作区自动**：`workspace-write` + `auto-workspace`
  - **完整权限（高风险）**：`full-access` + `ask` 或 `never`（切换必须二次确认风险，永不默认开启）

### A4 · 气泡内一次性审批与审计（Fail-Closed）
- 超出自动放行范围的工具调用（写文件、执行命令、越界读取、联网、切换模型/工作区或安装形象）挂起并推送结构化审批卡片到 **桌宠气泡** 与 **设置台「权限与数据」页**（单份队列，任一处决策另一处立即收敛）。
- 卡片展示工具类型、精确目标（路径/完整命令）与影响等级，提供 **[仅本次允许]** / **[拒绝]** / **[拒绝并说明理由]**。
- 严格遵循 `ADR-0012` 与 DSH 空椅子原则：无在线应答端、超时、取消任务或 `policyEpoch` 变更时一律 **fail-closed 拒绝**；全部请求与结果写入可查审计记录。

### A5 · 完整标准工具集与 Superagent 异步响应
- 动态工具注册表替代 `harness-cortico` 硬编码 5 工具，按插件思想拆分提供：
  - **文件系统**：`fs_read`（文本行切片 + 图片读取）、`fs_list`、`fs_search`、`fs_write`、`fs_edit`（全部 `realpath` 校验防穿越/防符号链接逃逸）。
  - **命令执行**：`shell_exec`（Windows PowerShell / POSIX bash，固定工作区 `cwd`；≤ 5s 同步返回，超时自动升级为 `TaskSupervisor` 后台任务 + spill-file 日志溢出 + 进程树终止，不阻塞桌宠前台交互）。
  - **Skill / 澄清 / 联网**：`skill_read`、`ask_user`（气泡单步提问）、受网络策略管控的 `web_fetch`。
  - **产品能力桥（解耦插件）**：`model_list` / `model_switch`、`workspace_info` / `workspace_request_change`、`image_generate`（默认走 Magpie 图像生成能力，未配置时明确提示）、`avatar_validate` / `avatar_install`。

### A6 · 标准 Open Agent Skills 体系（`agentskills.io` + DSH）
- 兼容标准 `SKILL.md`（YAML frontmatter + Markdown 正文 + `references/` / `scripts/` / `assets/`）。
- 三级发现与覆盖优先级：`<workspace>/.agents/skills`（兼容 `.dsh/skills`）> `<userData>/skills` > `<appResources>/skills`（内置目录）。
- 三阶段渐进披露：首轮仅注入精简目录（`name` + `description`），命中后通过 `skill_read` 加载正文与参考文档；气泡支持 `/skill-name` 快捷触发。

### A7 · 气泡多模态输入与轻量执行反馈
- `PetComposer` 与设置台对话页支持上传/拖入参考图与文件（经鉴权 `/api/materials` 上传，随消息附带 `materialIds`）。
- 工具运行中在气泡展示紧凑单行进度条与停止按钮，同步联动桌宠 `thinking` 等状态。

### A8 · 内置 `pet-avatar-creator` 对话造形象闭环
- 构建脚本直接从仓库单一真源 `.agents/skills/pet-avatar-creator/` 打包进应用 `dist/skills/pet-avatar-creator/`。
- 用户在气泡发设定图并对话要求创建形象时：Agent 激活 `pet-avatar-creator` → 气泡单步确认参数 → 调用 Magpie 生图工具（未配置时明确引导去 Magpie 配图模）或使用用户提供素材 → 跑 `process_avatar` / `avatar_validate` → 审批后调用 `avatar_install` 安装进 `<userData>/avatars/<id>` 并可立即切换。

### A9 · 本地与远端部署语义一致
- 本地模式在桌宠管理的本机 `companion-service` 中运行，退出桌宠时一并有序停止；远端模式在远端服务端运行，未连接 `local-plugin-host` 时不编造本机目录/安装能力，断线时审批一律 fail-closed。

## 4. 非目标（首期明确不做）

- 不把桌宠气泡做成多标签代码 IDE 或终端仿真器。
- 不引入第二套插件管理器、第二套数据库或暴露底层 Execution Session 给用户管理。
- 不强制捆绑完整 Python/ComfyUI/GPU 权重进 Electron 安装包（保持轻量，按实测探测并诚实回报）。
- 不做静默的 AI 自动放行危险命令。

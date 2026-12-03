# Multi-Agent Implementation Plan & Division of Labor

> Status: **Approved Direction (2026-12-01) — Launching Wave 0**.
> Strictly follows [.trellis/spec/shared/multi-agent-workflow.md](../../spec/shared/multi-agent-workflow.md) and live `orchestrator_capabilities` verified on `2026-12-01`.
> Keeps **Agent Runtime**, **Desktop Pet Shell**, and **Model Gateways** strictly decoupled as modular plugins (`ADR-0010`/`0015`/`0016`/`0017`).

## 1. Agent Role & Live Model Allocation

| Role | Provider / Model ID | Effort Option | Assigned Responsibility |
| --- | --- | --- | --- |
| **Antigravity 总指挥** | `antigravity` / `gemini-4-neon` | `thought_level: xhigh` | 规划维护、波次派单、跨包集成协调、门禁抽检与实机验收汇总 |
| **Antigravity 复杂交互设计子智能体** | `antigravity` / `gemini-4-neon` | `thought_level: xhigh` | L3 0→1 视觉与交互定稿（首次气泡引导、审批/问答卡片、单行工具进度、右键菜单工作区/模型切换器、DSH 风格模型网关配置页） |
| **Codex 核心编码与独立验收官** | `codex` / `gpt-6.2-sol` | `reasoningEffort: xhigh` / `max` | 跨层契约、权限/审批安全网关、文件与 Shell 工具边界、自定义供应商与 Magpie 图像能力接口、Cortico 动态适配、服务端 HTTP/SSE 路由、Desktop Main/Preload 封闭桥，以及 3 道**只读独立审查门禁** |
| **DSH Magpie 执行主力** | `dsh` / `["magpie","group/deepseek-v4.1-flash"]` | `reasoning_effort: xhigh` / `max` | 标准 Skills 插件（`skill-filesystem`）、`tool-avatar` 与内置 Skill 打包、按定稿规范落地气泡/右键菜单/设置台（模型网关、权限审计、Skill 列表、对话附件）UI 与组件单测、Phase 4 提交与归档 |

---

## 2. Work Package Decomposition (4 Waves, 9 WPs + 3 Independent Read-Only Codex Review Gates)

```mermaid
flowchart LR
  W0["Wave 0: WP0 Contracts + WP1-UX Full Surface Design"] --> W1["Wave 1: WP2 Policy/Approval + WP3 Skills Plugin + WP4 Agent Tools + WP4b Model Gateways (Manual + Magpie Image)"]
  W1 --> R1["Gate R1: Codex Read-Only Core & Security Review"]
  R1 --> W2["Wave 2: WP5 Cortico Dynamic Harness + Service API/SSE + Self-Switch + WP6 Avatar/Image Tools & Packaging"]
  W2 --> R2["Gate R2: Codex Read-Only Runtime & Wire Review"]
  R2 --> W3["Wave 3: WP7a Desktop Main/Preload Bridge -> WP7b First-Run, Bubble, PetMenu & Console UI"]
  W3 --> R3["Gate R3: Codex Full Review + Live Windows Electron E2E"]
```

### Wave 0 · 契约地基与全界面交互定稿（2 路并行，`isolation: "shared"`，目录严格互斥）

| WP | 级别 | 承担者 / 模型 / 强度 | 独占授权目录 | 核心交付 | 必跑门禁 |
| --- | --- | --- | --- | --- | --- |
| **WP0 · 跨层契约与 AJV 校验** | L3 | Codex `gpt-6.2-sol` (`xhigh`) | `packages/contracts/src/` | 新增 `agent-policy.ts`（工作区、两维权限、网络策略、预设派生）、`agent-approval.ts`（一次性审批、`ask_user`、`workspace-pick`、审计分页）、`agent-skill.ts`（三级 Skill 目录 DTO）；扩展 `companion-model.ts`（模型元数据 `contextWindow`/`maxOutputTokens`/`supportsImages`、手动供应商配置、`/models` 拉取、Magpie 图像模型目录）、`companion.ts` & `desktop-companion.ts`（`materialIds`、`skillHint`、`pendingApprovals`、`pendingPrompts`、`toolActivity`、`workspace`、`settingsLauncher` 支持指定打开 `model` 等分区）；补齐 AJV schema 与单测。 | `pnpm --filter @pet/contracts typecheck`、`pnpm --filter @pet/contracts test`、`pnpm lint` |
| **WP1-UX · 桌宠气泡、右键菜单、首次引导与模型页 0→1 设计定稿** | L3 | Antigravity 设计子智能体 `gemini-4-neon` (`xhigh`) | `.trellis/tasks/12-01-agent-capability-closure/design-bubble-ux.md`（仅文档，不改源码） | 完整定稿：① 首次气泡引导 4 步流（部署 → Magpie/手动供应商两选项 → 工作区选择 → 语音），包括点“手动配置供应商”跳转模型页后气泡的等待与自动就绪态；② 气泡内 4 项轻量 Agent 原语（一次性审批卡、`ask_user`/`workspace-pick` 卡、单行工具进度条、附件芯片 + `/skill` 浮层）；③ 右键 `PetMenu` 展示与快捷更换当前工作区与当前模型的紧凑布局；④ 复刻 DSH 风格的「模型网关」设置页（Magpie 目录 + 自定义供应商 `baseUrl`/`apiKey`/获取模型/测试/上下文长度/最大输出 token/图片支持）与「权限与数据」页的 Agent 工作区/两维预设/审批/审计布局，严格兼容现有 `minimal-ui` 与 `pet.css`。 | 文档结构完整、覆盖键盘/焦点/小窗防溢出/无障碍与 `reducedMotion` |

---

### Wave 1 · 解耦核心引擎与能力插件（分 2 批并行，每批 ≤ 3 个，`isolation: "shared"`，目录严格互斥）

| WP | 级别 | 承担者 / 模型 / 强度 | 独占授权目录 | 核心交付 | 必跑门禁 |
| --- | --- | --- | --- | --- | --- |
| **WP2 · Agent 权限网关、审批代理、工具注册表与后置切换队列** | L3/L4 | Codex `gpt-6.2-sol` (`max`) | `packages/companion-runtime/src/` | 实现两维权限评估（含 `custom` 派生）、`policyEpoch` 作废、fail-closed 审批与问答队列、结构化审计存储、动态 `ToolRegistry`、`SecretRedactor` 脱敏包装，以及供 `model_switch` 使用的回合结束后安全控制队列（`post-turn control hook`）。 | `pnpm --filter @pet/companion-runtime typecheck`、`test` |
| **WP3 · 标准 Skills 引擎插件（`agentskills.io` + DSH）** | L2 | DSH Magpie (`xhigh`) | `plugins/skill-filesystem/`（新增包） | 实现三级扫描（工作区 > 用户 > 内置）、YAML frontmatter 严格校验、无符号链接路径限制、3 阶段按需加载工具 `skill_read({ name, resource? })`，并以本仓 `.agents/skills/pet-avatar-creator/` 做真实解析回归测试。 | `pnpm --filter @pet/skill-filesystem typecheck`、`test`、`pnpm lint` |
| **WP4a · 标准执行工具插件（FS / Shell / Ask / Web / Workspace / Model）** | L3 | Codex `gpt-6.2-sol` (`max`) | `plugins/agent-tools/`（新增包） | 实现 `fs_read`（行切片+图片）、`fs_list`、`fs_search`、`fs_write`、`fs_edit`（`realpath` 防穿越）；`shell_exec`（Windows PowerShell / POSIX bash，5s 前台转 `TaskSupervisor` 后台 + spill-file + 进程树清理）；`ask_user`、`web_fetch`、`workspace_info` / `workspace_request_change`、`model_list` / `model_switch`；附风险分类器与安全回归单测。 | `pnpm --filter @pet/agent-tools typecheck`、`test`、`pnpm lint` |
| **WP4b · 解耦模型网关升级（手动自定义供应商插件 + Magpie 图像生成能力）** | L3 | Codex `gpt-6.2-sol` (`xhigh`) | `plugins/model-connection-manual/`（新增包）、`plugins/model-connection-magpie/src/` | 新增 DSH 风格自定义 OpenAI-compatible 供应商插件（支持 `baseUrl`、`apiKey` 凭据租约、拉取 `/models`、测试探针、保存 `contextWindow`/`maxOutputTokens`/`supportsImages` 元数据）；升级 `model-connection-magpie` 暴露图像模型目录与解耦的 `companion.model.image@1` 生图能力（未配置图像模型时返回明确 `not-ready` 指引）。 | `pnpm --filter @pet/model-connection-manual test`、`pnpm --filter @pet/model-connection-magpie test`、`pnpm lint` |

> **Gate R1（强制独立审查）**：新起只读 Codex (`gpt-6.2-sol`, `xhigh`) 审查 Wave 0 + Wave 1 全部契约、路径穿越/符号链接边界、fail-closed 审批与模型凭据安全；`APPROVE` 后进入 Wave 2。

---

### Wave 2 · Harness 动态化、服务端协议与内置形象 Skill 闭环（2 路并行，`isolation: "shared"`）

| WP | 级别 | 承担者 / 模型 / 强度 | 独占授权目录 | 核心交付 | 必跑门禁 |
| --- | --- | --- | --- | --- | --- |
| **WP5 · Cortico 动态化、服务端 HTTP/SSE 与模型自切接入** | L3 | Codex `gpt-6.2-sol` (`xhigh`) | `plugins/harness-cortico/`、`apps/companion-service/src/`、`plugins/text-client/src/` | 改造 `harness-cortico` 消费动态 `ToolRegistry` + `SkillRegistry`（第 1 阶段目录注入 + 可配置轮次 + `supportsImages` 校验 + 审批/澄清挂起与中断）；在 `companion-service` 注册 `model-connection-manual` / `skill-filesystem` / `agent-tools` / `tool-avatar`，接通 `/api/materials` 上传、`/api/agent-policy`、`/api/approvals`、`/api/prompts`、`/api/audit`、`/api/skills`、`/api/model/fetch-models`、`/api/model/image-catalog`、回合后安全模型热切换及 SSE 推送。 | `pnpm --filter @pet/harness-cortico test`、`pnpm --filter @pet/companion-service test`、`pnpm --filter @pet/text-client test` |
| **WP6 · `tool-avatar`（含 Magpie 生图桥）与内置 Skill 打包** | L2 | DSH Magpie (`xhigh`) | `plugins/tool-avatar/`（新增包）、`apps/desktop/build.mjs`、`apps/desktop/package-portable.mjs` | 实现 `image_generate`（通过抽象 `companion.model.image@1` 默认走 Magpie 生图，缺配置时给明确引导提示）、`avatar_validate`、`avatar_install`（走 `host-effect` 审批，不绕过 `AvatarRegistry`）；在 `build.mjs` 与便携版组装中直接将 `.agents/skills/pet-avatar-creator/` 打包进 `dist/skills/pet-avatar-creator/`（单一真源）。 | `pnpm --filter @pet/tool-avatar test`、`pnpm --filter @pet/desktop build`、`pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu` |

> **Gate R2（强制独立审查）**：新起只读 Codex (`gpt-6.2-sol`, `xhigh`) 审查 Wave 2 的 Harness 循环、延迟模型切换防死锁、HTTP/SSE 鉴权与素材上传边界、以及构建产物一致性；`APPROVE` 后进入 Wave 3。

---

### Wave 3 · 桌面宿主桥接与全表面 UI 落地（WP7a → WP7b）

| WP | 级别 | 承担者 / 模型 / 强度 | 独占授权目录 | 核心交付 | 必跑门禁 |
| --- | --- | --- | --- | --- | --- |
| **WP7a · Desktop Main / Preload 封闭桥接** | L3 | Codex `gpt-6.2-sol` (`xhigh`) | `apps/desktop/src/main/`、`apps/desktop/src/preload/` | 在封闭 IPC 桥接入：原生目录选择器（首次引导/右键菜单/设置台/对话触发的工作区选择均只走 Main）、素材上传、权限预设与审批/问答提交、Skill 目录读取与打开用户目录、手动模型供应商拉取与保存、支持 `petSettings.open({ section: 'model' })` 精准跳转模型页、以及 `avatar_install` 宿主承接；保留严格帧/角色/凭据红线。 | `pnpm --filter @pet/desktop typecheck`、Main/preload vitest（`--maxWorkers=4`） |
| **WP7b · 首次气泡引导、气泡 Agent 交互、右键菜单与设置台 UI** | L2 | DSH Magpie (`max`) | `apps/desktop/src/renderer/pet/`、`apps/desktop/src/renderer/console/`、`apps/desktop/src/renderer/shared/` | 严格按 WP1-UX 定稿落地：① 首次引导（部署 → Magpie/手动供应商两选项 → 选工作区 → 语音）；② 气泡审批卡、`ask_user`/`workspace-pick` 卡、单行进度条、附件上传与 `/skill` 触发；③ 右键 `PetMenu` 显示并一键切换工作区与模型；④ 设置台 DSH 风格「模型网关」页（Magpie + 手动供应商配置 `baseUrl`/`apiKey`/获取模型/测试/上下文长度/最大输出 token/图片支持）、「权限与数据」页（工作区 + 两维预设 + 审批队列 + 审计）、Skill 管理区块与对话页附件支持；补全组件测试。 | `pnpm --filter @pet/desktop test -- --maxWorkers=4`、`pnpm lint`、`pnpm format:check` |

> **Gate R3（终审与真实 Windows Electron 实机验收）**：
> 1. 新起只读 Codex (`gpt-6.2-sol`, `max`) 执行全链路 L4 独立深度审查。
> 2. **全新隔离资料双击实机走查**（`chromiumSandbox: true`）：
>    - 首次引导气泡：选本地部署 → 弹出 Magpie vs 手动供应商（分别验证跳转模型页配置自定义供应商 + 获取/测试模型，及接入 Magpie 路径）→ 气泡内选择工作区 → 完成进入对话。
>    - 右键桌宠菜单：查看并更换工作区、查看并切换模型；对话中让 Agent 自行切换模型并在下一轮核对实际生效模型。
>    - 权限与审批：工作区内读文件免问；写文件/跑命令弹出气泡审批卡（测拒绝带理由、仅本次允许、切完整权限二次确认、审计页一致）；长命令 >5s 自动转后台且气泡可继续聊与取消。
>    - 内置 `pet-avatar-creator` 闭环：气泡发设定图唤醒 Skill → 分步确认 → 调用 Magpie 生图接口（验证未配图模时的诚实提醒，以及配好后的生成/校验/审批安装切换全流程）。
>    - 远端模式断线验证空椅子 fail-closed。

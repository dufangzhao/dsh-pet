# Architecture Design: Decoupled Agent, Pet & Model Gateway Closure

> Status: **Confirmed Architecture Blueprint (2026-12-01)** — aligned with [prd.md](prd.md) and [oss-agent-comparison.md](research/oss-agent-comparison.md).
> Preserves `ADR-0001`, `ADR-0010`, `ADR-0012`, `ADR-0015`, `ADR-0016`, `ADR-0017`, and [model-connections.md](../../spec/backend/model-connections.md).

## 1. Three-Pillar Decoupled Plugin Topology

```mermaid
flowchart TB
  subgraph PetPillar["Pillar 1 · Desktop Pet Shell & Surfaces (apps/desktop)"]
    FirstRun["First-Run Bubble (Deploy -> Magpie/Manual Model -> Workspace -> Voice)"]
    Bubble["Pet Bubble (Chat · Attachments · /skill · 1-Line Progress · Approval/Ask Card)"]
    Menu["PetMenu Right-Click UI (Current Workspace + Change · Current Model + Switch)"]
    Console["Settings Console (Model Gateway DSH-style · Permissions & Audit · Skills · Conversation)"]
    Main["Electron Main (Closed IPC · Native Folder Picker · AvatarRegistry · LocalAgentLifecycle)"]
    FirstRun --> Main
    Bubble --> Main
    Menu --> Main
    Console --> Main
  end

  subgraph AgentPillar["Pillar 2 · Independent Agent Runtime (companion-service + companion-runtime)"]
    API["Authenticated HTTP/SSE (/materials · /approvals · /prompts · /agent-policy · /skills · /model/*)"]
    Runtime["CompanionRuntime (Identity · State4 · TaskSupervisor · Post-Turn Control Queue)"]
    Policy["AgentPermissionGate + ApprovalBroker (Scope x Approval · Fail-Closed · policyEpoch · Audit)"]
    Tools["ToolRegistry (Dynamic Schema · Risk Classifier · Sync/Async/Pause Dispatch)"]
    Skills["SkillRegistry (3-Tier Discovery · 3-Stage Progressive Disclosure)"]
    Harness["Replaceable Harness Adapter (plugins/harness-cortico)"]

    API <--> Runtime
    Runtime <--> Policy
    Runtime <--> Tools
    Runtime <--> Skills
    Runtime <--> Harness
    Harness <--> Tools
    Harness <--> Skills
  end

  subgraph ModelPillar["Pillar 3 · Pluggable Model Gateways (companion.model.connection@1 + companion.model.image@1)"]
    Magpie["plugins/model-connection-magpie (Default · Handoff/Local Gateway · Text + Image Gen)"]
    Manual["plugins/model-connection-manual (Custom BaseURL · API Key · Fetch/Test · Context/Tokens/Images)"]
    ModelCtrl["ModelConnectionController (Single Config CAS · Credential Broker · Model Switch)"]
    Magpie --> ModelCtrl
    Manual --> ModelCtrl
  end

  subgraph ToolPlugins["Modular Capability Plugins (ADR-0010)"]
    TFS["plugins/agent-tools (fs_* · shell_exec · ask_user · web_fetch)"]
    TSkill["plugins/skill-filesystem (SKILL.md scanner + skill_read)"]
    TModel["model_list / model_switch + workspace_info / workspace_request_change"]
    TImg["image_generate (Consumes companion.model.image@1 -> Magpie default)"]
    TAvatar["plugins/tool-avatar (avatar_validate · approval-gated avatar_install)"]
  end

  Main <-->|"Bearer HTTP + SSE"| API
  Runtime <--> ModelCtrl
  Tools --> Policy
  Policy --> TFS
  Policy --> TSkill
  Policy --> TModel
  Policy --> TImg
  Policy --> TAvatar
  TImg -.->|"Abstract image capability"| ModelCtrl
  TModel -.->|"Abstract model control"| ModelCtrl
```

### Decoupling Guarantees
- **Agent ↔ Model Gateway**: `CompanionRuntime`, `harness-cortico`, and `image_generate` consume **only** abstract model/image ports from `ModelConnections` / `ModelConnectionController`. Swapping Magpie for a manual OpenAI-compatible provider (or adding another gateway plugin) requires zero changes in Agent core or skills.
- **Agent ↔ Pet UI**: `PetBubble`, `PetMenu`, `FirstRun`, and `Console` talk strictly through frozen Preload facades and authenticated `/api/*` + SSE contracts. Neither `PetMenu` nor `PetBubble` owns Config writes, model secrets, or tool execution loops.
- **Skills ↔ Tools**: `pet-avatar-creator` is a standard `SKILL.md` bundle discovered identically to user/workspace skills; it instructs the Agent to call standard tools (`ask_user`, `image_generate`, `shell_exec` / `avatar_validate`, `avatar_install`) without hardcoding avatar logic into the Agent kernel.

---

## 2. Subsystem Designs

### 2.1 Pluggable Model Gateways: Magpie (Default) + Manual Custom Provider + Image Generation

1. **Extended Model Metadata (`packages/contracts/src/companion-model.ts`)**:
   - Add optional normalized metadata per configured/selected model:
     - `contextWindow?: number` (integer, e.g. `4096..2_000_000`)
     - `maxOutputTokens?: number` (integer, e.g. `256..256_000`)
     - `supportsImages?: boolean` (whether the model accepts multimodal image inputs; `harness-cortico` uses this to avoid sending image bytes to text-only models and instead tell the user honestly)
     - `capabilities?: { readonly chat?: boolean; readonly imageGeneration?: boolean }`
2. **Magpie Connector Upgrade (`plugins/model-connection-magpie`)**:
   - Keep `local-gateway.ts` & `handoff.ts` intact for text chat models, AND add image-generation catalog discovery (inspecting Magpie `/v1/models` entries where `kind === 'image'` or image-generation tags are present, plus optional configured default image model ID).
   - Provide abstract **`companion.model.image@1`** capability calling Magpie's OpenAI-compatible `/v1/images/generations` endpoint via authorized loopback/gateway transport. When Magpie is unlinked or has no image model configured, return typed `not-ready` with a clear actionable reason ("请先在 Magpie 中配置可用的图像生成模型").
3. **New Manual Custom Provider Plugin (`plugins/model-connection-manual`, DSH-Style Parity)**:
   - Registered as an ordinary `ModelConnectionRegistration` (`pet.model-connection-manual/manual`), supporting **multiple saved provider profiles or custom OpenAI-compatible endpoints** (each with `id`, `label`, `baseUrl`, `authMode: 'api-key' | 'none'`, `models[]` containing `{ id, label, contextWindow, maxOutputTokens, supportsImages }`, active `modelId`).
   - Credentials (`apiKey`) flow strictly through existing `POST /api/model/credential` + `CredentialBroker` (slot keyed by connector + provider/baseUrl, never echoed in views, redacted by `SecretRedactor`).
   - New read-only endpoint `POST /api/model/fetch-models` (authorized owner only, bounded response ≤ 512 KiB, 10s timeout, HTTPS or loopback only): fetches remote `<baseUrl>/models` to populate the selectable model list in Settings Console without performing inference.
   - Reuses existing `POST /api/model/test` explicit diagnostic probe (`Reply with OK.`) so manual providers share the exact same `verified` / `failed` check semantics as Magpie (`model-connections.md`).
4. **3-Surface Model Switching & Safe Agent Self-Switch**:
   - **Settings Console (`model.tsx`)**: Full Magpie + Manual provider management (DSH-style model config form: `baseUrl`, `apiKey`, fetch models, test model, `contextWindow`, `maxOutputTokens`, `supportsImages`, active selection).
   - **Right-Click Pet Menu (`PetMenu.tsx`)**: Displays current active model label + compact popover list of ready models (from active Magpie catalog + configured manual provider models) for 1-click switching via `POST /api/model`.
   - **Conversational Agent Self-Switch (`model_list` + `model_switch`)**:
     - `model_list` (`read` tier, auto-allowed): returns available ready models across Magpie & manual providers + currently active model.
     - `model_switch({ connectorId, modelId, source?, catalogRevision? })`: validates target immediately against live `ModelController` catalogs (rejects unknown/unavailable models truthfully), passes through `AgentPermissionGate` (`host-effect` or configurable `model-switch` tier: auto-allowed under `workspace-auto`/`full-access`, or 1-click bubble confirm under `ask`), and **enqueues a deferred post-turn control commit** on `CompanionRuntime`!
     - **Why Deferred Post-Turn Commit?** Per `model-connections.md`, `ModelController.save` rejects busy foreground turns and retires/reconstructs `harness-cortico`. Deferring the physical swap until the current turn finishes committing its `say` reply avoids deadlock, preserves the reply cleanly, reconstructs Core with the new model immediately after turn end, and pushes the updated `CompanionSnapshot.model` over SSE to PetMenu & Console!

---

### 2.2 Workspace Onboarding, 3-Surface Switching & Two-Dial Permission Engine

1. **Workspace Binding & 3-Surface Switching**:
   - Stored in `AgentPermissionPolicy` (`ConfigService` CAS): `workspaceRoot: string | null`, `scope`, `approval`, `networkPolicy`, derived `preset`, `policyEpoch`.
   - **Surface 1 · First-Run Bubble (`use-first-run.ts` / `first-run.ts`)**:
     - Step sequence: `deploy (local/remote)` → `model (Magpie vs Manual Provider)` → `workspace (Select Folder or Use Default <userData>/workspace)` → `voice (optional)`.
     - Choosing "手动配置供应商" opens the Console directly to the `model` tab (`window.petSettings.open({ section: 'model' })`), while the bubble shows live waiting/ready state and advances automatically once a model is configured and ready!
   - **Surface 2 · Right-Click `PetMenu` & Settings Console (`permissions.tsx`)**:
     - `PetMenu` shows current workspace folder basename (with full path tooltip) + `[更换工作区]` button triggering Electron Main's native `dialog.showOpenDialog({ properties: ['openDirectory'] })` (Renderer never passes arbitrary path strings).
     - `permissions.tsx` mirrors full workspace path, 4 named presets (`只读安全` / `工作区协作` / `工作区自动` / `完整权限` + derived `custom`), two-dial controls, network toggle, live pending approvals, and audit log.
   - **Surface 3 · Conversational Agent Tools (`workspace_info` / `workspace_request_change`)**:
     - `workspace_info` (`read` tier): reports current `workspaceRoot` & active permission preset.
     - `workspace_request_change({ reason, suggestedPath? })`: NEVER silently reassigns workspace on model authority! Instead emits an interactive host prompt (`kind: 'workspace-pick'`) into the pet bubble with a `[选择文件夹]` button (which invokes Main's native folder picker) and `[取消]`; once the user picks a folder, Main saves it via `POST /api/agent-policy` and returns the confirmed path to the Agent.
2. **Two-Dial Permission Matrix & Fail-Closed Approval Broker**:
   - Exact matrix as defined in [prd.md](prd.md#a3--工作区三入口管理与两维权限预设dsh-范式) and `oss-agent-comparison.md`:
     - `read-only` × `ask` (`safe-readonly`)
     - `workspace-write` × `ask` (`workspace-ask`, default)
     - `workspace-write` × `auto-workspace` (`workspace-auto`)
     - `full-access` × `ask` / `never` (`full-access`, explicit double-confirm required)
     - Any other combination derives `custom`.
   - **Windows `workspace-write` Enforcement (User Decision #3)**:
     - Every file path resolves via `realpath` (or ancestor `realpath` for new files) and verifies strict containment inside `workspaceRoot`; symlinks/junctions escaping `workspaceRoot` are rejected.
     - `shell_exec` pins `cwd` inside `workspaceRoot`, strips host credentials from env, applies `SecretRedactor` to stdout/stderr, and triggers one-shot approval under `ask` (and for destructive/out-of-workspace commands under `auto-workspace`).
     - Remote Linux deployments continue delegating isolated execution to `plugins/cloud-exec` (Docker).
   - **One-Shot Approval (`ApprovalBroker`)**:
     - Pending approvals live in `CompanionSnapshot.pendingApprovals` + SSE `kind: 'approval'`.
     - Bound to `{ approvalId, taskId, inputId, toolName, riskTier, summary, target, detail, actionDigest, policyEpoch, expiresAt }`.
     - Fail-closed when no owner client is connected, timeout expires, task cancels, or `policyEpoch` increments. Supports `approve`, `deny`, and `deny` with user feedback text. Every request & outcome writes an audit record.

---

### 2.3 Dynamic Tool Registry, Standard Tools & Open Skills

1. **Dynamic `ToolRegistry` & `harness-cortico` Refactor**:
   - Replace hardcoded `toolSchemas` in `plugins/harness-cortico/src/boundary.mjs` & `harness.mjs` with `harnessPorts.listTools()` + `harnessPorts.invokeTool(name, args, ctx)`.
   - Raise configurable step budget (e.g. `soft: 16, hard: 24`) while preserving interruptibility between every tool call so foreground user stop/steer works immediately.
   - Filter image attachments against the active model's `supportsImages` metadata (never blindly crash on text-only models; pass clear notice when image input isn't supported by the active model).
2. **Core Tool Plugins**:
   - `plugins/agent-tools`: `fs_read` (line slices + image inspection), `fs_list`, `fs_search`, `fs_write`, `fs_edit`, `shell_exec` (5s foreground wait → auto-promote to `TaskSupervisor` background task + output spill-file > 16 KiB + process-tree termination on cancel), `ask_user` (bubble single-question pause/resume), `web_fetch` (gated by `networkPolicy`).
   - `plugins/skill-filesystem`: 3-tier scanner (`<workspace>/.agents/skills` & `.dsh/skills` > `<companionDataDir>/skills` > `<bundledResources>/skills`), strict `SKILL.md` frontmatter validation (`name`, `description` ≤ 1024 without `<`/`>`, no symlinks, ≤ 64 KiB), Stage 1 catalog injection into `systemSegments`, Stage 2/3 `skill_read({ name, resource? })`, plus `/skill-name` bubble trigger.
   - `plugins/tool-avatar`: `image_generate({ prompt, size?, count?, outputPath })` (consumes `companion.model.image@1` — defaults to Magpie, honest error guiding Magpie image-model setup if missing), `avatar_validate({ packDir })`, and approval-gated `avatar_install({ packDir, activate? })` handing off verified pack archive/dir through Desktop Main's `AvatarRegistry`.
3. **Single-Source Packaging (`apps/desktop/build.mjs` & `package-portable.mjs`)**:
   - Copy `.agents/skills/pet-avatar-creator/` into `dist/skills/pet-avatar-creator/` (and ship `tools/avatar-pack/{process_avatar,validate_avatar}.py` alongside app resources if present, probing real local Python availability truthfully at runtime).

---

## 3. HTTP/SSE Wire Extensions (`apps/companion-service/src/server.ts`)

| Route | Method | Purpose |
| --- | --- | --- |
| `/api/materials` | `POST` | Authenticated bounded upload (images/docs/JSON/ZIP, MIME sniffed) returning `CompanionMaterialRef` |
| `/api/messages` | `POST` | Extend existing command with optional `materialIds?: string[]` & optional `skillHint?: string` |
| `/api/agent-policy` | `GET` / `POST` | Read/update `AgentPermissionPolicy` (workspace, scope, approval, network) with CAS `expectedRevision` |
| `/api/approvals` | `GET` | List live pending approvals & `ask_user` / `workspace-pick` prompts (also projected in `/api/snapshot`) |
| `/api/approvals/:id/decision` | `POST` | Submit one-shot decision `{ approved, reason?, actionDigest, policyEpoch }` |
| `/api/prompts/:id/answer` | `POST` | Submit user answer for `ask_user` or confirmed path receipt for `workspace-pick` |
| `/api/audit` | `GET` | Paginated Agent tool & approval audit log |
| `/api/skills` | `GET` / `POST` | List discovered 3-tier skills (`valid`, `enabled`, `sourceTier`, `error?`) & toggle enabled state |
| `/api/model/fetch-models` | `POST` | Fetch remote `/models` catalog for manual OpenAI-compatible provider (no inference) |
| `/api/model/image-catalog` | `GET` | List available image-generation models from active gateways (Magpie default) |
| `/api/events` (SSE) | `GET` | Add `approval`, `prompt`, `tool` event kinds + coalesced progress |

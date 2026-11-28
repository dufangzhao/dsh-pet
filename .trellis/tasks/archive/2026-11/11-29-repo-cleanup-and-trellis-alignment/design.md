# 设计方案：仓库深度清理、第一代退场与 Trellis 对齐

## 1. 架构目标与保留边界

清理后仓库只保留一套清晰、统一的持续 Agent 架构：
- **服务端 (`apps/companion-service`)**：15 个活跃服务端插件（`asr-magpie`, `cloud-exec`, `harness-cortico`, `local-host-bridge`, `model-connection-magpie`, `qq-media-codec`, `qq-official`, `qq-onebot`, `qq-participation-magpie`, `shared-qq`, `shared-speech`, `shared-voice`, `state-sqlite`, `text-client`, `tts-magpie`）。
- **桌面端与本地宿主 (`apps/desktop`, `packages/local-host`)**：12 个活跃桌面/本地插件（`audio-capture`, `avatar-default`, `companion-client`, `local-agent-link`, `page-appearance`, `page-conversation`, `page-persona`, `page-qq`, `page-start`, `profile`, `speech-output`, `ui-settings`），其中 `qq-official` / `qq-onebot` 同时供本地宿主加载。
- **兼容性红线**：
  - `plugins/profile` 保留既有配置 schema（version 2）的字段兼容，避免已有 Windows 用户资料加载失败。
  - `packages/contracts` 保持根入口浏览器安全（不引入 Node/Electron/AJV/semver）。
  - 不重写已推送的 Git 历史，不自动 `git push`，不操作远端分支。

## 2. 第一代退场清单

### 2.1 退场插件（10 个）
- 已在共享模式禁用的 7 个：`agent-cortico`, `asr-cloud`, `asr-local`, `chat`, `llm-provider`, `talk-key`, `voice-chat`
- 无生产引用的 3 个桌面旧插件：`page-voice`, `builtin-speech`, `system-tts`

### 2.2 退场桌面主进程与预加载模块
- 主进程：`demo-controller.ts`, `demo-history.ts`, `demo-media-permission.ts`, `demo-readiness.ts`, `demo-request.ts`, `application-controller.ts`, `application-pages.ts`, `application-profile-migration.ts`, `application-request.ts`, `application-updates.ts`, `model-catalog.ts`, `model-connection-controller.ts`, `model-connection-request.ts`, `model-oauth.ts`, `speech-output-controller.ts`, `voice-input-controller.ts`（及全部对应 `.test.ts`）。
- 预加载：`application-bridge.ts`, `demo-bridge.ts`, `model-connection-bridge.ts`, `voice-input-bridge.ts`, `speech-output-bridge.ts`（及对应 `.test.ts`）；从 `preload/index.ts` 移除未在主进程注册的死桥 `petSpeechOutput`。
- 精简保留文件：
  - `apps/desktop/src/main/mvp-readiness.ts`：内联 `files/plugin-data` 与 `VOICE_CAPTURE_PLUGIN_ID` 麦克风规则，移除对 `demo-readiness.ts` 与 `system-tts` 的依赖。
  - `apps/desktop/src/main/application-admission.ts`：保留 `admittedApplicationSource`，移除仅用于第一代的 `startApplicationPlugins`。
  - `apps/desktop/src/main/windows/console-window.ts`：移除 `START_DESIGN_LAB_ARG` 与 `startDesignLab` 参数。
  - `apps/desktop/build.mjs` 与 `apps/desktop/scripts/builtin-admission.ts`：移除已删插件构建步骤并重生成 `builtin-admission.json`。

### 2.3 退场契约 (`packages/contracts/src/`)
- 删除：`design-lab.ts`, `local-asr.ts`, `model-connection.ts`, `model-services.ts`, `voice-input.ts`, `voice-input.test.ts`, `speech-output.ts`, `speech-output.test.ts`, `demo.ts`。
- 迁移保留导出：
  - 将 `CaptureErrorReason` 迁入 `desktop-voice.ts`（并从 `index.ts` 保持导出）。
  - 在 `application.ts` 内联 `SpeechOutputProviderSelection` 类型供 `ApplicationPreferences` / `APPLICATION_PROFILE_SCHEMA` 保持用户资料兼容；从 `APPLICATION_PLUGIN_IDS` 移除 `agent`、`voice`（仅保留 `profile`, `start`, `persona`, `appearance`, `conversation`），清理不再使用的旧 `ApplicationBridge` / `APPLICATION_IPC` / `ApplicationDialog`（先核对无任何活跃测试或生产引用后再删）。

### 2.4 退场渲染器死代码 (`apps/desktop/src/renderer/`)
- 历史视觉探索目录（0 生产引用）：`console/style-families/`, `console/start-designs/`, `console/vendor-icons/`, `console/vendor-icons.ts`, `console/demo/`。
- `console/site-ui/`：仅保留生产使用的 `site-icons.tsx`, `source-status.tsx`, `source-surface.tsx`, `source-extensions.css` 与 `assets/`；删除 `upstream/` 及其余 13 个未用控件/评审源码与测试。
- `console/original-ui/`：仅保留生产使用的 `design-tokens.css`, `kit.css`, `kit.tsx`, `theme-controller.ts`（及对应单测）；删除 `control-board.tsx`, `pet-preview.*`, `theme-studio.*`。
- 其余不可达页面/Hook：`minimal-ui/start.tsx`, `minimal-ui/speech-settings.tsx`, `minimal-ui/use-speech-output.ts`, `pages/demo-console.tsx`, `pages/generic-page.tsx`, `pages/start.css`, `pages/voice.tsx/.test.tsx`, `persona-prompt-editor.tsx/.test.tsx`, `pet-preview.tsx/.css/.test.ts`, `theme-editor.tsx/.css/.test.tsx`, `use-demo.ts/.test.ts`, `use-demo-settings.ts/.test.ts`, `use-application.ts/.test.ts`, `use-model-connection.ts`, `use-voice-input.ts/.test.ts`, `use-stop-all.ts`, `use-theme.ts`（删除前逐一确认 `PET_PALETTES` 等共享常量无活跃消费者，若有则先移入活跃模块如 `palettes.ts`）；`pet/PetDialog.tsx`, `pet/demo-status.*`, `pet/use-application.ts`, `pet/use-demo-status.ts`, `speech-output/playback-owner.tsx`, `speech-output/playback.*`, 过期 `.d.ts` 声明文件。

### 2.5 根目录、QA 与文档
- 删根目录 4 个历史 `.cmd`：`Start-Design-Lab.cmd`, `Start-Website-Style.cmd`, `Preview-Website-Styles.cmd`, `Preview-Minimal-Settings.cmd`；删空临时文件 `apps/desktop/package.json.tmp`。
- 删 `qa/minimal-settings-preview/`, `qa/website-style-previews/`, `qa/fixtures/start-design-baselines/`, `qa/companion-qq-review-*.test.*`（3 个顶层临时文件）、`qa/M0-asr-fixtures.json` 及仅服务第一代与历史视觉探索的旧探针。
- 刷新 `README.md`, `docs/README.md`, `docs/project-overview.html`, `docs/34-plugin-pet-guide.md`, `.gitignore`, `eslint.config.mjs`, `.prettierignore`。

### 2.6 Trellis 规范与任务治理
- 净化 `.trellis/spec/`：移除所有 Drizzle / better-sqlite3 / Zod / React 18 / TanStack Query / Electron Forge / macOS 蓝牙 HID 通用模板（含整个 `big-question/`），重写 `spec/README.md` 与 `shared/backend/frontend/guides` 的 `index.md` 及基础规则文档。
- 归档 3 个过时活跃任务：`00-bootstrap-guidelines`, `11-01-minimal-settings-migration`, `11-13-local-plugin-host-qq-bridge`；刷新 `11-06-unified-companion-architecture` 父路线图；保留 `11-18-qq-client-onboarding`。
- 修复 `.trellis/workspace/index.md`；保留全部归档任务的 Markdown/JSON 文本记录，清理 2026-10 视觉探索与冗余大体积历史 PNG/WAV 二进制。

## 3. 分包与并行边界

为避免多 Agent 并发写冲突，严格按目录划分四个工作包（WP）：
1. **WP4（`.trellis/` 专项，独立并行）**：只改 `.trellis/` 下规范、任务归档、工作区索引与历史二进制瘦身。
2. **WP1（底层退场：插件/契约/桌面主进程与预加载，与 WP4 并行）**：改 `plugins/`、`packages/contracts/`、`apps/desktop/src/main/`、`apps/desktop/src/preload/`、`apps/desktop/build.mjs`、`apps/desktop/scripts/`、根 `package.json`/`pnpm-workspace.yaml`/`pnpm-lock.yaml`、删 `apps/desktop/package.json.tmp`。
3. **WP2（渲染器退场 + 编译与单测修复，在 WP1 后）**：改 `apps/desktop/src/renderer/` 与桌面渲染器测试，确保 `typecheck`、`lint`、`format:check`、`build` 与桌面单测全绿。
4. **WP3（根目录脚本、QA、文档与工程配置，在 WP2 与 WP4 后）**：改根目录 `.cmd`/配置、`qa/`、`docs/`、`README.md`、`THIRD_PARTY_NOTICES.md`，执行全量 Windows 门禁和断链检查。

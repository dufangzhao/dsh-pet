# 仓库整理、第一代退场与 Trellis 规范对齐

## 目标

整理并清理 `dsh-pet` 仓库中的冗余、过时与失效内容，使源码、QA、文档、Git 与 Trellis 全部对齐当前的统一持续 Agent 架构与 Windows 桌宠 MVP 基线，便于后续正式接手开发。

## 已确认范围

1. **第一代纯桌面 Demo 深度退场与旧 UI 探索代码清理**：
   - 拆除已禁用或无生产引用的 10 个第一代内置插件：`agent-cortico`、`asr-cloud`、`asr-local`、`chat`、`llm-provider`、`talk-key`、`voice-chat`、`page-voice`、`builtin-speech`、`system-tts`。
   - 拆除第一代本地桌面 Demo 控制器、旧 IPC 桥接、旧契约与无生产引用的历史视觉探索模块（`style-families/`、`start-designs/`、`site-ui/` 与 `original-ui/` 中未被引用的评审文件、`minimal-ui/start.tsx` 等）。
   - 同步精简 `apps/desktop/build.mjs`、`scripts/builtin-admission.ts`、`builtin-admission.json`、`pnpm-lock.yaml`（移除已删工作区包）与相关单测。
   - 保留 `pet.profile` 既有配置 schema 字段兼容性，不破坏现有用户本地资料。
2. **根目录脚本与 QA 清理**：
   - 删除 4 个失效或历史视觉预览脚本：`Start-Design-Lab.cmd`、`Start-Website-Style.cmd`、`Preview-Website-Styles.cmd`、`Preview-Minimal-Settings.cmd`。
   - 删除 `qa/minimal-settings-preview/`、`qa/website-style-previews/`、`qa/fixtures/start-design-baselines/`、顶层临时评审文件 `qa/companion-qq-review-*.test.*`，以及仅服务第一代 Demo 或历史视觉探索的旧探针。
   - 保留当前活跃的 `qa/Start Pet First Use.cmd`、`qa/first-use-entry/`、共享 Agent/语音/TTS/QQ/本地宿主与内核核心验收探针和夹具。
3. **Trellis 规范、任务与归档治理**：
   - 初始化开发者身份 `kingBZ`，同步 `.trellis/workspace/index.md`。
   - 清理 `.trellis/spec/` 中所有与本项目技术栈不符的 Drizzle/Zod/better-sqlite3/React 18/TanStack Query/Electron Forge/macOS 蓝牙 HID 通用模板（含整个 `big-question/`），重写 `spec/README.md` 与各层 `index.md` / 共享基础规范。
   - 归档已过时或已合入的 3 个活跃任务：`00-bootstrap-guidelines`、`11-01-minimal-settings-migration`、`11-13-local-plugin-host-qq-bridge`；刷新父路线图 `11-06-unified-companion-architecture` 状态；保留 `11-18-qq-client-onboarding` 为当前活跃功能任务。
   - 保留 `.trellis/tasks/archive/` 中全部归档任务的文字与 JSON 记录，清理 2026-10 旧视觉探索与冗余大体积截图/音频二进制以瘦身工作区。
4. **文档、配置与 Git 提交**：
   - 删除空临时文件 `apps/desktop/package.json.tmp`，清理 `.gitignore`、`eslint.config.mjs`、`.prettierignore` 过期条目。
   - 更新 `README.md`、`docs/README.md`、`docs/project-overview.html`，归档/清理 `docs/34-plugin-pet-guide.md` 中已过时的历史风格与第一代 Demo 说明。
   - 在当前 `main` 分支按模块做本地约定式提交（不 push），验证全部 Windows 质量门禁并通过 Trellis 记录和归档本次任务。

## 验收条件

- [x] `pnpm install --frozen-lockfile --ignore-scripts`（更新锁文件后校验一致）、`pnpm -r typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build` 全部通过。
- [x] Windows 可运行工作区单测（`apps/desktop`、`apps/companion-service`、`packages/*`、`plugins/*` 非 Linux 专属包）及 `pnpm test:qa` 通过。
- [x] `.trellis/spec/` 不再残留 Drizzle / better-sqlite3 / Zod / React 18 / TanStack Query / Electron Forge 模板污染。
- [x] `.trellis/tasks/` 仅保留真正活跃任务（`11-06` 父路线图与 `11-18` QQ 接入）；本次清理任务完成并归档，开发者日志更新。
- [x] 根目录、文档与 `qa/` 无断链与失效启动入口；Git 提交历史按模块清晰分层，工作区干净。

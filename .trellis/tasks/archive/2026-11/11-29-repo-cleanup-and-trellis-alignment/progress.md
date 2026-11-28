# 执行进度：仓库整理、第一代退场与 Trellis 规范对齐

## 结果

四个工作包（WP1–WP4）全部完成，经独立复核与 Windows 全量质量门禁验证通过，并在 `main` 上以 4 个模块化本地提交落地（不 push、不改写历史）。

## 工作包

### WP1 — 第一代插件、契约与桌面主进程/预加载退场

- 删除 10 个第一代内置插件（`agent-cortico`、`asr-cloud`、`asr-local`、`builtin-speech`、`chat`、`llm-provider`、`page-voice`、`system-tts`、`talk-key`、`voice-chat`，共 72 个文件），保留 27 个活跃插件。
- 删除第一代 Demo 控制器、旧 IPC 桥接与旧契约（`demo-*`、`application-*`、`model-*`、`voice-input-*`、`speech-output-*` 及对应单测），`preload/index.ts` 同步移除死桥。
- 精简 `build.mjs`、`scripts/builtin-admission.ts`、`builtin-admission.json`、`pnpm-lock.yaml`；删除空临时文件 `apps/desktop/package.json.tmp`。
- `pet.profile` 既有配置 schema 字段兼容性保持不变。

### WP2 — 渲染器旧 UI 死代码清理

- 删除 `style-families/`、`start-designs/`、`vendor-icons/`、`console/demo/`、`site-ui/upstream/`、`original-ui/` 未引用评审件，以及不可达页面与 Hook。
- 渲染器删除 149 个文件，净减 32,604 行（171 个文件变更、仅 64 行新增）；现存 184 个文件。

### WP3 — 根目录脚本、QA、文档与配置

- 删除 4 个失效 `.cmd`（`Start-Design-Lab.cmd`、`Start-Website-Style.cmd`、`Preview-Website-Styles.cmd`、`Preview-Minimal-Settings.cmd`），更新 `启动桌宠.cmd`。
- `qa/` 删除 96 个文件：`minimal-settings-preview/`、`website-style-previews/`、`fixtures/start-design-baselines/`、3 个顶层 `companion-qq-review-*.test.*`、`M0-asr-fixtures.json` 及仅服务第一代/历史视觉探索的旧探针。
- 刷新 `README.md`、`THIRD_PARTY_NOTICES.md`、`docs/34-plugin-pet-guide.md`、`docs/35-text-agent-foundation.md`、`docs/40-qq-platform-entry.md`、`docs/project-overview.html`、`.gitignore`、`.prettierignore`、`eslint.config.mjs`。

### WP4 — Trellis 规范净化、任务归档与归档瘦身

- `.trellis/spec/` 清除 37 个通用模板（Drizzle / better-sqlite3 / Zod / React 18 / TanStack Query / Electron Forge / macOS 蓝牙 HID，含整个 `big-question/`），重写 `spec/README.md` 与各层 `index.md` 及基础规范。
- 归档 3 个过时任务（`00-bootstrap-guidelines`、`11-01-minimal-settings-migration`、`11-13-local-plugin-host-qq-bridge`），刷新 `11-06-unified-companion-architecture` 父路线图，保留 `11-18-qq-client-onboarding` 为唯一活跃功能任务。
- 归档目录由 50.02 MB 降至 11.97 MB（761 个文件），保留全部 `.md` / `.json` 文本记录，仅裁剪历史截屏与音频。

## 验证门禁

| 门禁 | 结果 |
|------|------|
| `pnpm -r typecheck` | 36/36 通过 |
| `pnpm build` | 通过 |
| `pnpm lint` | ESLint 0 errors |
| `pnpm format:check` | Prettier 通过 |
| 桌面单测 | 83/83 文件、892/892 用例通过 |
| `pnpm test:qa` | 71 通过 / 0 失败 / 5 跳过（Docker + Linux 专属） |
| 文档与规范链接 | 61 个文件 0 断链 |
| 规范模板标记 | 0 处残留 |
| `pnpm install --frozen-lockfile --ignore-scripts --offline` | 通过 |

## Git 提交（本地 `main`，未 push）

| # | Hash | 提交 |
|---|------|------|
| 1 | `a3b2dae` | `refactor(desktop,plugins): retire Era-1 local demo plugins, controllers, and legacy UI labs` |
| 2 | `c7f823a` | `chore(qa): remove obsolete UI previews, stray review tests, and Era-1 probes` |
| 3 | `2be3f66` | `docs: refresh README, project overview, notices, and repo configs for Windows Agent MVP` |
| 4 | `b9f90fd` | `docs(trellis): purge generic spec templates, archive stale tasks, and prune legacy screenshots` |

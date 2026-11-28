# 执行计划与验收门禁

## 阶段与分派顺序

### Stage 1（并行分派给 dsh agent）
- [x] **WP4 — Trellis 规范净化、任务归档与归档截图瘦身**
  - 目录独占：`.trellis/`
  - 交付检查：
    - `grep` 确认 `.trellis/spec/` 中不再存在 `drizzle` / `better-sqlite3` / `electron-builder` / `forge.config` / `TanStack Query` / `React 18` / `bluetooth` / `npm run lint` / `src/main/db/` 模板残留。
    - `python ./.trellis/scripts/task.py list` 仅余 `11-06-unified-companion-architecture`、`11-18-qq-client-onboarding`（及进行中的 `11-29-repo-cleanup-and-trellis-alignment`）。
    - `.trellis/workspace/index.md` 正确列出 `kingBZ` 与 `chief-windows`。
    - `.trellis/tasks/archive/` 保留全部 `.md`/`.json`/`.log` 文本记录，体积降至 <= 20 MB。

- [x] **WP1 — Era-1 插件、契约与桌面主进程/预加载退场**
  - 目录独占：`plugins/`、`packages/contracts/`、`apps/desktop/src/main/`、`apps/desktop/src/preload/`、`apps/desktop/build.mjs`、`apps/desktop/scripts/`、`apps/desktop/package.json.tmp`、根 `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`
  - 交付检查：
    - 10 个第一代插件目录已删除，`pnpm-lock.yaml` 同步完成且 `pnpm install --frozen-lockfile --ignore-scripts --offline` 通过。
    - `packages/contracts` typecheck & test 通过。
    - `apps/desktop/src/main` 与 `preload` 无第一代 Demo/旧桥接残留，`builtin-admission.json` 由 `build.mjs` 正常生成且仅含活跃插件。

### Stage 2（WP1 验收通过后分派给 dsh agent）
- [x] **WP2 — 桌面渲染器旧 UI 死代码清理与全量构建/单测修复**
  - 目录独占：`apps/desktop/src/renderer/` 及相关测试
  - 交付检查：
    - `style-families/`、`start-designs/`、`vendor-icons/`、`console/demo/`、未用 `site-ui/` 与 `original-ui/` 及不可达旧页面/Hook 全部清理。
    - `pnpm -r typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build`、`pnpm --filter @pet/desktop test -- --run --maxWorkers=4` 全部通过。

### Stage 3（WP2 + WP4 验收通过后分派给 dsh agent）
- [x] **WP3 — 根目录脚本、QA、文档与配置文件清理 + 全量门禁**
  - 目录独占：根目录 `.cmd`/配置、`README.md`、`docs/`、`qa/`、`THIRD_PARTY_NOTICES.md`
  - 交付检查：
    - 4 个历史 `.cmd`、2 个静态 HTML 预览目录、3 个顶层 `companion-qq-review-*`、历史视觉/第一代探针已清理。
    - `README.md`、`docs/README.md`、`docs/project-overview.html`、`docs/34-plugin-pet-guide.md` 与当前 `0.1.0-agent-mvp.20261128.13` 一致，全部 Markdown/HTML 本地链接零断链。
    - 完整 Windows 质量门禁通过：`pnpm -r typecheck`、`pnpm lint`、`pnpm format:check`、`pnpm build`、`pnpm test:qa`、`pnpm --filter @pet/desktop test -- --run --maxWorkers=4`、`pnpm --filter @pet/companion-service test -- --run` 及非 Linux 专属包单测。

### Stage 4（总指挥复核 + 本地提交与 Trellis 归档）
- [x] 总指挥复核 `git status` / `git diff --stat` 与门禁日志。
- [x] 分派 dsh agent 按模块做本地约定式提交（不 push）：
  1. `refactor(desktop,plugins): retire Era-1 local demo plugins, controllers, and legacy UI labs`
  2. `chore(qa): remove obsolete UI previews, stray review tests, and Era-1 probes`
  3. `docs: refresh README, project overview, notices, and repo configs for Windows Agent MVP`
  4. `docs(trellis): purge generic spec templates, archive stale tasks, and prune legacy screenshots`
- [x] 归档 `11-29-repo-cleanup-and-trellis-alignment` 并记录开发日志（`add_session.py`）。

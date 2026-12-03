# Windows Agent 能力闭环验收记录（12-01-agent-capability-closure）

## 结论

- **代码与契约**：Wave 0–3 全部落地，三轮独立只读 Codex L4（`gpt-6.2-sol` / `max`）均已签发 **APPROVE**（Gate R1-R5、Gate R2-R5、Gate R3-R5）。
- **全仓质量门禁**：`pnpm typecheck`（40/40 包）、`pnpm lint`、`pnpm format:check`、`@pet/desktop build` 及全量单测全部通过。
- **真实服务 + 生产打包双轮端到端实测**：Playwright Edge 加载真实 `apps/desktop/dist/renderer/{pet,console}/index.html`（完整保留 CSP），直连真实 `createCompanionService` + 真实 Main 控制器 + 本地 `127.0.0.1` OpenAI Responses 鉴权服务，完成两轮启动/退出与重启恢复，12 项断言全部通过，0 `pageerror` / 0 `console.error`，16 张截图全部人工目视核验。
- **待用户在宿主机双击实测项**：因当前 T3 Code 宿主进程树下 `electron.exe` 启动即以 `0x80000003`（`STATUS_BREAKPOINT`）退出（连 `--version` 与 `--disable-gpu` 同现），原生 Electron 窗口壳、真实 Windows DPAPI `safeStorage`、原生文件夹选择器及便携版 `Pet.exe` 打包标为待用户宿主机实测。

## 自动化门禁与独立复审记录

| 阶段 / 门禁 | 结果 | 关键证据 |
|---|---|---|
| Gate R1-R5（Wave 0–1） | **APPROVE** | `@pet/contracts`、`@pet/companion-runtime`、`@pet/skill-filesystem`、`@pet/agent-tools`、`@pet/model-connection-magpie`、`@pet/model-connection-manual`、`design-bubble-ux.md` |
| Gate R2-R5（Wave 2） | **APPROVE** | `@pet/harness-cortico`、`@pet/state-sqlite`、`@pet/qq-participation-magpie`、`@pet/tool-avatar`、`apps/companion-service`、`@pet/text-client`、内置 `pet-avatar-creator` 打包与单一 `inspectSafeAvatarSvg` |
| Gate R3-R5（Wave 3） | **APPROVE** | 全部 18 项 R3 + 11 项 R3-R2 + 3 项 R3-R3 + 2 项 R3-R4 缺陷闭环 |
| 全仓静态检查 | **PASS** | `pnpm typecheck`（40/40 包）、`pnpm lint`、`pnpm format:check` 全绿 |
| 核心包单测 | **PASS** | `@pet/desktop` 112/112 文件（1,533 用例，含 `pet.a11y.test.ts` 53/53）；`@pet/contracts` 23/23（479 用例）；`@pet/companion-service` 核心 5 组（94 用例）；`@pet/text-client`（327 用例）；`@pet/model-connection-manual`（37 用例）；`@pet/skill-filesystem`（33 通过，2 项 Windows 文件符号链接环境跳过）；`@pet/local-host` `qq-source.test.ts` 等 7 组通过（既有 `kernel.test.ts` 因非开发者模式目录符号链接 `EPERM` 跳过） |
| 生产打包 | **PASS** | `pnpm --filter @pet/desktop build` 生成 `apps/desktop/dist/renderer/{pet,console}` 与内置 `dist/skills/pet-avatar-creator` |

## 实测 E2E 发现并修复的 3 处真实问题

1. **模型切换并发 `/api/snapshot` 409 掉线**：`packages/local-host/src/qq-source.ts` 的 `QQSourceCore.view()` 在共享 `COMPANION_HOST_ID` 配置提交瞬间抛 `conflict`（HTTP 409），导致桌面连接短时掉到 `offline`。改为最多 3 次有界重读后返回一致 revision，实测切换模型全程保持 `phase: 'live'`。
2. **P2 审批卡与活动条 / 输入框叠层**：`apps/desktop/src/renderer/pet/App.tsx` 在 `agentSlotBusy`（`pendingApprovals` / `pendingPrompts`）时同时渲染了 `PetActivityStrip` 与 `PetComposer`。收口为待确认期间隐藏活动条与输入框（保留草稿文本），重测截图 `11-pet-approval-card.png` 确认为干净单槽。
3. **设置台审批行按钮被长路径挤成竖排**：`apps/desktop/src/renderer/console/minimal-ui/settings-sections.css` 补齐 `.agent-approval` 对齐与 `.row__text` / `.row__value` 伸缩规则及按钮 `white-space: nowrap`，重测截图 `12-console-approval-sync.png` 确认三按钮单行清晰排布。

## 两轮真实服务 + 生产打包 E2E 验收项

测试脚本位于本次会话 scratch 目录 `e2e_real_service_edge.mjs`，截图目录 `e2e-real-service-shots/`（16 张全部目视核验，`status: "PASS"`，`pageErrors: []`，`consoleErrors: []`）：

1. **生产包 CSP 校验**：桌宠与设置台生产 `index.html` 均保留 `connect-src 'none'` 且放行 `img-src ... blob:`。
2. **首轮空白资料 4 步首用引导**：
   - 步骤 1 选「自动部署本地 Agent」前未启动服务；选择后真实 `companion-service` 拉起并进入 `live`（`01`、`02`）。
   - 步骤 2 选「手动配置供应商」后设置台深链直达模型网关、气泡保持等待态（`03`、`04`）。
   - 手动新增供应商、填写 API Key（加密落盘 `.sealed`，磁盘密文确认不含明文 Key）、拉取模型列表、勾选图片/纯文本能力、保存并激活、真实网络连通测试通过（`05`）。
   - 气泡实时感知就绪（`06`），步骤 3 选用默认工作区（`07`），步骤 4 跳过语音进入对话就绪态（`08`）。
3. **技能实时重扫**：设置台插件页展示内置 `pet-avatar-creator`；向用户技能目录写入 `e2e-live-skill/SKILL.md` 后点刷新即时出现（`09`）。
4. **高风险权限二次确认**：点击「完整权限 · 高风险」弹出确认框并支持取消回退（`10`）。
5. **真实工具审批与落盘**：发起 `write-file-test` 触发真实 `fs_write` 审批；桌宠与设置台双向同步（`11`、`12`）；点击「仅本次允许」后工作区真实写入 `e2e-approved.txt`（内容精确匹配）且待审批清零（`13`）。
6. **右键菜单切模型 + 真实 PNG 附件 + `/` 技能补全**：右键菜单切至 `e2e-text-model`（`supportsImages: false`，`14`）；输入框上传真实 PNG 成功、CSP 下 `blob:` 缩略图加载成功（`naturalWidth > 0`）、显示不支持图片提示、输入 `/pet` 弹出 `/pet-avatar-creator`（`15`）。
7. **第二轮重启恢复**：彻底关闭第一轮进程与服务，用同一资料目录重拉，自动恢复 `e2e-text-model` 与 vault 加密凭据（`source: 'stored'`），跳过首用引导，发送 `round2-ping` 经鉴权收到第二轮真实回复气泡（`16`）。

## 待用户宿主机双击实测项

- **原生 Electron 窗口启动与退出**：在独立终端或双击 `qa/Start Pet First Use.cmd`（需先按常规发版命令构建便携包 `Pet.exe`，或在终端运行 `pnpm --filter @pet/desktop dev` / `start`）验证原生透明桌宠窗、托盘菜单与退出清理子进程。
- **真实 Windows DPAPI `safeStorage`**：本机桌面重启后确认本地手动供应商 API Key 经 Electron `safeStorage` 真实加解密持久化。
- **OS 原生文件夹对话框**：首用步骤 3、右键菜单与设置台权限页点击「选择/更换文件夹」调用 Windows 原生目录选择器。
- **真实外部 Magpie 账号登录与生图**：登录真实 Magpie 账号验证在线模型拉取与 `@pet/tool-avatar` 真实生图换装链路。

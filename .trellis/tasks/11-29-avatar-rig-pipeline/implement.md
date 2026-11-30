# Implementation Plan: `avatar.pack@1` `puppet` Renderer & `dafeiyu` v3

> 严格执行 `.trellis/spec/shared/multi-agent-workflow.md`：总指挥完成规划与 v3 美术/骨骼资产验证后，按目录互斥拆包派发，全部实现完成后由独立只读 Codex 验收官审查，并通过全量 Windows 门禁与真实 Electron 桌宠端到端实测。

## Work Packages

| WP | 范围 | Agent / Model / 强度 | 独占目录 | 依赖 | 状态 |
| --- | --- | --- | --- | --- | --- |
| **WP0** | 扩展全套 10+ 表情资产与 v3 双视角 `dafeiyu` OpenBone 骨骼包（`rig.obonb` + `dafeiyu.loose.obone` + `preview.webp`），肉眼验收全表情/动作拼图；添加 `@openbone/*` 依赖 | Antigravity 总指挥（`gemini-4-neon`, `xhigh`） | `<artifactDir>/scratch/rig-poc/`、`apps/desktop/package.json`、`pnpm-lock.yaml` | 无 | [x] |
| **WP1** | `avatar.pack@1` `puppet` 契约与 AJV 校验、主进程 `AvatarRegistry` (`readRig` IPC + `.obone`/`.obonb` 校验)、`pet-window` 全屏视线 `PET_IPC.gaze`、`pet-foot-inset`、`package-portable.mjs`、`build.mjs`（`@openbone/core/lite` alias）、`tools/avatar-pack/validate_avatar.py` | Codex（`gpt-6.2-sol`, L3 `xhigh`） | `packages/contracts/`、`apps/desktop/src/main/`、`apps/desktop/src/preload/`、`apps/desktop/build.mjs`、`apps/desktop/package-portable.mjs`、`tools/avatar-pack/` | WP0（依赖就绪后并行/顺序均可） | [x] |
| **WP2** | `PuppetAvatar.tsx`（OpenBone WebGL2 渲染器）、`puppet-avatar-controller.ts`（纯状态/表情/动作/视线映射）、`puppet-avatar.css`、`AvatarStage.tsx`、`App.tsx`、`use-pet-bridge.ts`、`use-avatars.ts`、`sprite-avatar.test.tsx` 夹具隔离 + `puppet-avatar.test.tsx` 单测 | Codex（`gpt-6.2-sol`, L3 `xhigh`） | `apps/desktop/src/renderer/pet/`、`apps/desktop/src/renderer/shared/` | WP0 + WP1 | [x] |
| **WP3** | 安装内置 `dafeiyu` v3 `puppet` 包（替换旧雪碧图）、设置台 `PetPage` 预览视线跟踪与帧率文案对齐、`pet-page.test.tsx`/`app-pages.test.tsx` 更新、`docs/43-avatar-pack-guide.md` 同步 | DSH（`["magpie","group/deepseek-v4.1-flash"]`, L2 `xhigh`） | `apps/desktop/assets/avatars/dafeiyu/`、`apps/desktop/src/renderer/console/`、`docs/43-avatar-pack-guide.md` | WP0 + WP1（与 WP2 并行，目录严格互斥） | [x] |
| **WP-R** | 独立只读代码审查（合约边界、CSP/IPC 安全、状态机竞态、资源释放、测试覆盖） | Codex 只读审查官（`gpt-6.2-sol`, L3 `xhigh`） | 只读（不改码） | WP1 + WP2 + WP3 | [x] |
| **WP-E2E** | 全量 Windows 门禁 + 真实 Electron 桌面端启动与全交互端到端验收 | Antigravity 总指挥（`gemini-4-neon`, `xhigh`） | 仅验证/证据留存 `.trellis/tasks/11-29-avatar-rig-pipeline/evidence/` | WP-R APPROVE | [x] |
| **WP4-Rig** | `listening` 捂耳俯身与灵动眼神、`thinking` 向上看+张嘴 `"o"`（无手部动作）、上眼轮廓适配闭眼（不动 `><`）重建 `rig.obonb` 与 60Hz 状态机/槽位互斥单测 + 全量门禁 | DSH（`["magpie","group/deepseek-v4.1-flash"]`, L2 `xhigh`） | `<artifactDir>/scratch/rig-poc/openbone-test/build_rig_v3.mjs`、`apps/desktop/assets/avatars/dafeiyu/rig.obonb`、`apps/desktop/src/renderer/pet/puppet-avatar-controller.test.ts` | 表情/捂耳手资产与图标改完 | [x] |
| **WP5-Codex** | 独立只读 Codex 验收（代码审查、状态机/槽位隔离、新工具栏 SVG 图标、全量门禁复核与优化建议） | Codex 只读审查官（`gpt-6.2-sol`, L2 `high`） | 只读（不改码） | WP4-Rig | [x] |
| **WP5-Visual** | 真实 Windows Electron 预览截图采集与多维度视觉验收（工具栏 6 图标一致性、上眼轮廓闭眼、聆听捂耳俯身与眼神、思考抬头张嘴）并给出可执行优化建议 | Antigravity 视觉验收子智能体（`gemini-4-neon`, L2 `high`） | 仅采集 `<artifactDir>/scratch/` 验收截图并输出视觉评审报告（不改业务代码） | WP4-Rig | [x] |
| **WP6-Fix** | 一次性修复 WP5-Codex 全部 3 项阻断（非待机态单次动作被截成 1 帧、聆听极端 gaze 虹膜越界、`gen_expressions_v3.py` 重跑丢捂耳索引）+ 合并高收益视觉打磨（深色预览工具栏、图标光学均衡、走动按钮稳定文案） | DSH（`["magpie","group/deepseek-v4.1-flash"]`, L2 `xhigh`） | `gen_expressions_v3.py`、`build_rig_v3.mjs`、`apps/desktop/assets/avatars/dafeiyu/rig.obonb`、`apps/desktop/src/renderer/pet/puppet-avatar-controller.{ts,test.ts}`、`apps/desktop/src/renderer/console/minimal-ui/{icons.tsx,foundation.css}`、`apps/desktop/src/renderer/console/pages/{pet.tsx,pet-page.test.tsx}` | WP5-Codex + WP5-Visual | [x] |
| **WP7-Recheck** | 独立只读 Codex 终审复核 WP6-Fix 全部修复与回归门禁 | Codex 只读审查官（`gpt-6.2-sol`, L2 `high`） | 只读（不改码） | WP6-Fix | [x] |
| **WP8-Fix2** | 收口 WP7-Recheck 仅剩的 2 项边界问题（`act_spin_side`/`act_spin_front` 走动与动作打断/不丢脉冲；聆听双瞳按各自眼白余量防越界 + `!allowGaze` 进态归零防首帧残留） | DSH（`["magpie","group/deepseek-v4.1-flash"]`, L2 `xhigh`） | `build_rig_v3.mjs`、`apps/desktop/assets/avatars/dafeiyu/rig.obonb`、`apps/desktop/src/renderer/pet/{PuppetAvatar.tsx,puppet-avatar-controller.ts,puppet-avatar-controller.test.ts,puppet-avatar.test.tsx}` | WP7-Recheck | [x] |
| **WP9-Approve** | 独立只读 Codex 2 项定点复核终审 | Codex 只读审查官（`gpt-6.2-sol`, L2 `high`） | 只读（不改码） | WP8-Fix2 | [x] |
| **WP10-MicroFix** | 收口 WP9 极细 2 处过渡边界（`act_spin_side` 末帧走动优先级 + `expr_listening` 首帧纯垂直上抬防 60ms 混合擦下眼白缘） | DSH（`["magpie","group/deepseek-v4.1-flash"]`, L1 `xhigh`） | `build_rig_v3.mjs`、`apps/desktop/assets/avatars/dafeiyu/rig.obonb`、`apps/desktop/src/renderer/pet/puppet-avatar-controller.test.ts` | WP9-Approve | [x] |
| **WP11-Approve** | 独立只读 Codex 最终 2 项定点放行复核（P1 侧转全 25 帧走动即时切入通过；P2 稳态 144 帧与实心像素 0 越界，仅混合前 2 帧 33ms 保留原画待机下缘 0.53px/0.17px 半透明羽化基线，总指挥判定收口） | Codex 只读审查官（`gpt-6.2-sol`, L2 `high`） | 只读（不改码） | WP10-MicroFix | [x] |
| **WP12-Sleepy** | 优化 `sleepy` 困倦表情上眼皮：去厚重扁平肤块与生硬双褶线，改用原画 `face.png` 逐像素自然衔接 + 原 `eyelash-r/l` 轻薄惺忪半垂轮廓并肉眼迭代、重建 `rig.obonb`、跑门禁并采集实机 Electron `sleepy` 截图 | Antigravity 视觉设计子智能体（`gemini-4-neon`, L2 `high`） | `gen_expressions_v3.py`、`apps/desktop/assets/avatars/dafeiyu/rig.obonb`、`<artifactDir>/scratch/v4-visual-evidence/` | WP11-Approve | [x] |

## Required Verification Gates (Windows)

```powershell
pnpm typecheck
pnpm lint
pnpm format:check
pnpm --filter @pet/contracts test
pnpm --filter @pet/desktop test -- --maxWorkers=4
pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu
python -m unittest discover -s tools/avatar-pack -p "test_*.py"
pnpm build
```

Plus real Windows Electron desktop acceptance (fresh profile):
- 桌宠窗透明 WebGL2 渲染 `dafeiyu`（`data-renderer="puppet"`），无控制台错误与 WebGL 报错；
- 待机双脚稳站任务栏 + 移动鼠标全屏平滑视线跟踪；
- 摸头触发 `pat`、戳身体触发 `blush`；
- 拖拽拎起出现 `><` + `〰` 波浪嘴 + 双手轻幅交错摆动；左右快速晃动切出 `@ @` 蚊香眼 `dizzy`；
- 松手受重力下落呈现 `o` 嘴并在触及任务栏瞬间触发膝盖缓冲回正；
- 自主闲逛 / `walkTo` 触发水平压缩翻转衔接 + 侧视双腿走动 + 停步回正；
- 设置台「桌宠」页实时预览与形象切换（`dafeiyu` ↔ `minimal` ↔ `round`）正常。

## Rollback Points

- 每个 WP 独立验收；若 WP2/WP3 发现契约缺口，退回 WP1 修复后重跑受影响门禁。
- 若审查发现问题，按规范新建独立修复派单，不复用旧线程打补丁，修完再新起只读审查复核。

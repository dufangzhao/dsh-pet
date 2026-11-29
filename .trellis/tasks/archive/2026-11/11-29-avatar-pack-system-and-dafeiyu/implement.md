# 实施计划（Work Packages）

按目录严格互斥拆分为 6 个阶段工作包，严格遵守 `.trellis/spec/shared/multi-agent-workflow.md`：

| WP | 内容 | 负责 Agent / 模型 / 强度 | 独占目录 | 依赖 | 状态 |
| --- | --- | --- | --- | --- | --- |
| **WP1** | `avatar.pack@1` 契约与脚本解析器、主进程 `AvatarRegistry` + `pet-avatar://` 协议、窗口 `walkTo`/`velocityX`、`pet.profile` 默认值与 preload 桥 | Codex (`gpt-6.2-sol`, L3 `xhigh`) | `packages/contracts/`、`plugins/profile/`、`apps/desktop/src/main/`、`apps/desktop/src/preload/`、`apps/desktop/build.mjs`、`apps/desktop/package-portable.mjs` | 无 | [ ] |
| **WP2** | `tools/avatar-pack/` 抠图/对齐/拟合命中区/校验脚本 + 基于 `dafeiyu-turnaround.png` 生成并质检「大肥鱼」全套透明素材与 `avatar.json` | Commander + `image-generator`（可与 WP1 并行） | `tools/avatar-pack/`、`apps/desktop/assets/avatars/dafeiyu/` | 无 | [ ] |
| **WP3** | Agent 侧可选 `avatarVocab` 链路与 `harness-cortico` 桌面词表引导注入（不影响 QQ 与既有测试） | Codex (`gpt-6.2-sol`, L2 `high`) | `packages/companion-runtime/`、`plugins/harness-cortico/`、`apps/companion-service/`、`apps/desktop/src/main/companion-client-*.ts` | WP1 | [ ] |
| **WP4** | 桌宠 `AvatarStage`/`SpriteAvatar`/弹簧物理/分区命中/剧本播放/自主闲逛 + 设置台「外观」形象管理/导入 UI + 对话/TTS 标签剥离 | DSH (`deepseek-v4.1-flash`, L2 `xhigh`) | `apps/desktop/src/renderer/` | WP1, WP2 | [ ] |
| **WP5** | 用户配套 Skill `.agents/skills/pet-avatar-creator/` + `docs/43-avatar-pack-guide.md` + `docs/README.md` + root `package.json` 快捷脚本 | DSH (`deepseek-v4.1-flash`, L2 `xhigh`)（可与 WP4 并行） | `.agents/skills/pet-avatar-creator/`、`docs/43-avatar-pack-guide.md`、`docs/README.md`、`package.json` | WP1, WP2 | [ ] |
| **WP6** | 全新上下文 Codex 独立审查（`gpt-6.2-sol`, L3 `xhigh`） + 全量构建/单测/M1 8/8 + Windows 桌面实机走查（含大肥鱼待机、走动、拎起摆动、摸头/戳、换装与导入） | Codex 审查官 + Commander 实机验收 | 只读审查 + 实机验证 | WP1–WP5 | [ ] |

## Phase 4 收口规划
- 待 WP6 全部通过后，向用户一次性确认本地模块化提交计划（`feat(contracts,desktop)`、`feat(avatars)`、`feat(companion,harness)`、`feat(renderer)`、`docs(skills)`）、Trellis 归档与 `git push origin main`。

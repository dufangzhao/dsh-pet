# 统一桌宠形象包体系、第一版「大肥鱼」形象与配套开发 Skill

## 目标

为 `dsh-pet` 建立一套 MIT 原创、声明式、零代码可扩展的统一桌宠形象规范 `avatar.pack@1`，基于用户提供的 `三视图.png` 制作第一版官方默认形象 **「大肥鱼」（`dafeiyu`）**，配套完整动作/物理交互/贴边走动/常用表情及 Agent 回复词表联动，并提供配套开发 Skill 与自动化素材处理校验脚本，方便用户自行开发并一键导入自定义桌宠形象。

## 已确认需求与决策

1. **第一版角色命名与默认设置**：
   - 中文名：**大肥鱼**，形象 ID：`dafeiyu`，参考图位于 `research/dafeiyu-turnaround.png`。
   - 设为新资料的**默认形象**；保留原极简矢量「简约（`minimal`）」「圆头（`round`）」在设置台外观列表中作为轻量内置备选，确保旧资料完全兼容。
2. **技术栈与渲染路线**：
   - 建立统一声明式形象包契约 `avatar.pack@1`（位于 `packages/contracts`），主推 **`sprite`（WebP/PNG 透明关键帧 + 实时程序化弹簧物理与微动引擎）**，兼容内置 `svg`，预留 `puppet` 扩展位。
   - 沿用现有 `380 × 420` DIP 紧凑透明置顶窗与精确穿透机制，新增受控屏幕底边走动与水平速度上报；不改全屏覆盖窗，保持低显存、零误拦点击与 `sandbox: true` / `connect-src 'none'` 安全边界。
   - 通过受控 `pet-avatar://pack/<id>/<relPath>` 主进程只读白名单协议向沙箱渲染器提供内置与用户目录资产，严禁越权读盘。
3. **动作、表情、走动与互动**：
   - **日常状态**：`idle`（呼吸+眨眼+摇尾）、`listening`、`thinking`、`replying`（说话口型开合）、`error`（眩晕/委屈）。
   - **物理交互**：拎起（`grab` 悬空挣扎帧 + 拖拽水平速度驱动的弹簧钟摆摇晃 + 快速晃动触发 `dizzy` + 松手落地挤压回弹）；分区点击/按压（**头部 `head` 命中区**触发摸头 `pat`，**身体 `body` 命中区**触发戳一戳 `poke` + `blush`）。
   - **屏幕底边走动**：复用 `pet.profile` 已有 `roam`（`calm` / `free` / `off`，默认 `calm` = **自主闲逛默认开启**），支持在「设置 → 外观」切换，拖拽/悬停/气泡输入/菜单打开或开启 `reducedMotion` 时自动暂停。
   - **常用表情**：`neutral`、`happy`、`blush`、`surprised`、`thinking`、`sad`、`sleepy`、`dizzy`、`wink`、`pat`。
4. **Agent 回复联动（本轮一并接通）**：
   - 桌宠与设置台共享 `parseAvatarScript()` 解析器，支持 `【动作】`（阻塞动作拍）与 `<表情>`（内联打字机锚点），渲染气泡与设置台对话/语音朗读仅展示和朗读剥离标记后的干净文本。
   - 桌宠向 Agent 发送消息时附带当前活跃形象的只读 `avatarVocab`（actions + expressions），Agent 侧仅在 `owner` 桌面输入且带 `avatarVocab` 时注入简明词表引导（不影响 QQ 渠道及现有无 `avatarVocab` 的服务调用）。
5. **用户自制与配套 Skill**：
   - 设置台「外观」页升级为形象卡片列表（内置 + 用户目录），支持实时预览切换、导入形象包（原生选择目录或 ZIP 安装到 `<userData>/avatars/`）、删除用户形象、打开形象目录、刷新校验及走动频率设置。
   - 提供仓库内工具脚本 `tools/avatar-pack/`（抠图清理、脚底基线对齐、自动拟合 `head`/`body` 多边形命中区、WebP 打包与静态校验）及配套 Skill `.agents/skills/pet-avatar-creator/` 与使用指南 `docs/43-avatar-pack-guide.md`。

## 验收条件

- [ ] `avatar.pack@1` 契约、AJV 校验与 `parseAvatarScript()` 解析器在 `packages/contracts` 落地并通过完整单测；`pet.profile` 兼容旧 `minimal`/`round` 资料且新资料默认 `figure: "dafeiyu"`、`roam: "calm"`。
- [ ] 主进程 `AvatarRegistry` 安全加载内置 `dafeiyu`/`minimal`/`round` 及 `<userData>/avatars/` 自定义包，`pet-avatar://` 白名单协议阻断路径逃逸与越权读取；`PetWindowController` 支持 `walkTo`/`stopWalk` 与 `velocityX` 上报且遵守工作区边界与单测全绿。
- [ ] 第一版「大肥鱼」全套素材（`idle`/`walk`/`grab`/`talk`/`listen`/`think` 及全部常用表情）高度还原 `三视图.png`，透明背景干净、脚底对齐一致，经总指挥逐帧目视核验并通过 `validate_avatar.py` 校验。
- [ ] 桌宠窗口渲染 `dafeiyu` 流畅生动：待机呼吸眨眼、贴边走动与转向、拎起弹簧摆动与落地回弹、摸头与戳身体分区响应、`【动作】`/`<表情>` 剧本解析与气泡/对话/朗读文本剥离全部实测正常。
- [ ] Agent 侧（`harness-cortico` + `companion-service` + 桌面客户端）已接通可选 `avatarVocab` 传递与 `owner` 提示词注入，且 QQ 渠道与既有服务单测零回归。
- [ ] 设置台「外观」页可预览切换「大肥鱼 / 简约 / 圆头」及用户导入形象包（目录/ZIP）与走动设置；配套 Skill `.agents/skills/pet-avatar-creator/` 与处理/校验脚本完整可用并实测通过。
- [ ] `pnpm -r typecheck`、`pnpm build`、`pnpm lint`、`pnpm format:check`、桌面与服务端单测、`node qa/probes/m1-native-acceptance.mjs`（8/8）以及 Windows 桌面双轮实机走查全过，并经全新上下文 Codex 独立审查 `APPROVE`。

# 2D Rigged Avatar Pipeline & Desktop Pet Integration (`puppet` + `dafeiyu` v3)

## Goal

将已验证的纯 MIT 2D 骨骼动画管线（`ComfyUI-See-through` + `OpenBone`）正式接入 `dsh-pet` 桌宠客户端：启用 `avatar.pack@1` 预留的 `renderer: "puppet"`，扩展完整的多表情资产与动作集，将内置默认形象 **「大肥鱼」（`dafeiyu`）** 直接升级为双视角骨骼版（保留 `sprite` 渲染器兼容其他雪碧图形象包），并打通桌宠全部桌面交互、任务栏重力物理、自主走动转身、全屏视线跟踪、设置台预览与 AI 对话剧本联动。

## Requirements

### 1. 形象包契约扩展（`avatar.pack@1` · `renderer: "puppet"`）
- 保持 `schemaVersion: 1` 向后兼容：既有 `sprite` 与内置 `svg` 形象包零破坏。
- 为 `AvatarPackManifest` 新增可选 `rig` 字段（`{ src: string; stateMachine: string }`）：
  - `renderer === 'puppet'` 时必填，`src` 指向包内相对路径的 `.obone` 或 `.obonb` 文件；
  - `renderer !== 'puppet'` 时禁止提供 `rig`。
- 保持 `canvas`、`anchors.footBaselineY`、`hitRegions`、`physics`、`actions`、`vocab`、`preview` 等既有契约统一复用，不造第二套形象包管理体系。
- 安全边界不降级：
  - 不放松渲染器 CSP（维持 `connect-src 'none'`、`img-src 'self' data: pet-avatar:`）；
  - 主进程通过冻结的 `window.petAvatars.readRig(id)` 受信任 IPC 通道返回校验后的 `.obone`/`.obonb` 字节流（沿用 `lstat`/`realpath`/`O_NOFOLLOW`/`sameFile` 防护）；
  - 单文件体积上限对 `.obone`/`.obonb` 放宽至 8 MB（整包仍 ≤ 16 MB），图片仍维持 2 MB 上限；
  - 主进程 `AvatarRegistry` 与离线校验脚本 `tools/avatar-pack/validate_avatar.py` 同步校验 `.obonb` 魔数头（`OBNB` + version）与 `.obone` JSON 基本结构。

### 2. 「大肥鱼」v3 双视角多表情骨骼资产（去除旧版「开心」蹦跳）
- 彻底移除 v2 演示中蹦跳和大摆耳的 `happy` 动画。
- 基于正面 + 侧面双视角拆层构建统一单图集 OpenBone 骨骼包（`rig.obonb`，1 张图集、1 次 WebGL2 Draw Call、体积控制在 ~1–2 MB）：
  - **全部 10 种标准表情**（对齐 `AVATAR_EXPRESSION_KEYS` 与 AI 对话 `<表情>` 词表）：
    1. `neutral`（平静）：自然睁眼 + 微笑 + 自然眨眼
    2. `happy`（开心）：安静可爱的弯眼微笑 `◡ ◡` + 柔粉腮红 + 开心笑嘴，双脚稳踩地面、不蹦跳、不大摆耳
    3. `blush`（脸红/害羞）：高亮双颊斜线腮红 + 害羞微翘小嘴 + 轻微羞涩歪头
    4. `surprised`（惊讶）：睁大微抬眉 + 珊瑚粉无描边 `o` 嘴
    5. `thinking`（思考）：眼神斜上看 + 不对称思考眉 + 抿嘴小点 + 微微歪头
    6. `sad`（难过/委屈）：八字垂眉 + 眼眶水光泪光 + 委屈下撇小嘴
    7. `sleepy`（困倦/打瞌睡）：半闭重眼皮 + 轻打哈欠小嘴 + 缓慢深呼吸
    8. `dizzy`（眩晕/头晕）：蚊香圈圈眼 `@ @` + 波浪嘴 `〰` + 头部晃晕微摆
    9. `wink`（眨眼）：单眼可爱眨眼弧 + 另一眼明亮 + 俏皮微笑
    10. `pat`（享受摸头）：惬意弯闭眼 + 暖粉腮红 + 满足微笑 + 轻微受抚低头
  - **交互与状态专用表现**：
    - `idle`：双脚锁死在任务栏地面（零晃动），上半身自然呼吸与发丝/鲸尾软体物理；
    - `walk_l` / `walk_r` + 6 条水平压缩翻转衔接动画（`turn_f2sl`/`turn_f2sr`/`turn_sl2f`/`turn_sr2f`/`turn_sl2sr`/`turn_sr2sl`）：真实双腿交替侧视走动；
    - `grab`：`><` 眯眼 + 细密波浪嘴 `〰` + 双手抬平轻幅上下交错摆动 + 双腿/尾巴轻幅挣扎；
    - `fall`：下落悬空姿态 + 珊瑚粉无描边 `o` 嘴；
    - `land`：落地瞬间双腿原地膝盖缓冲（`0.56s`）+ 珊瑚粉无描边 `o` 嘴，自动回正至 `idle`；
    - `listening` / `thinking` / `replying`（含轻幅说话口型动画）/ `error`（含慌张蓝汗滴与微颤）；
    - 标准剧本动作（`wave`、`nod`、`shake`、`jump`、`bounce`、`spin`、`pat`、`land`）。

### 3. 桌宠软件全交互打通与全屏视线跟踪
- `AvatarStage` 单点分叉：`renderer === 'puppet'` 路由到 WebGL2 `PuppetAvatar`，`sprite` 保持 `SpriteAvatar`，其余回退 `PetAvatar`；桌面窗与设置台预览共用。
- 全屏平滑视线跟踪：
  - 主进程新增节流（~30Hz，步进量化防空刷）全屏归一化视线通道 `PET_IPC.gaze`（不影响既有窗口内 `onCursor` 命中穿透契约）；
  - 仅在桌宠可见、非拖拽、非走动/下落且未开启 `reducedMotion` 时激活；
  - 渲染端平滑插值驱动 OpenBone `gazeX`/`gazeY` 眼球与头部微转；设置台预览支持鼠标悬停跟踪。
- 全量物理与交互打通：
  - 拖拽拎起 → `grab` + 水平速度惯性微倾；
  - 拎起快速左右晃动（`stepDizzy`）→ 立刻切 `dizzy` 蚊香眼；
  - 松手重力下落 → `fall`，触及任务栏（`onLand`）→ `land` 膝盖缓冲 + `o` 嘴 → 自动回 `idle`；
  - 自主闲逛（`RoamController`）与剧本走动（`【向左走】`/`【向右走】`）→ 自动触发水平压缩转身 + 侧视双腿走动 + 停步回正；
  - 分区点击：摸头（`head`）→ `pat` 享受摸头，戳身体（`body`）→ `blush` 脸红害羞；
  - AI 对话气泡状态（`listening`/`thinking`/`replying`/`error`）与 `<表情>`/`【动作】` 剧本全部驱动骨骼动画；
  - `footInsetDip`、`hitRegions`、`size`、`glow`、`frameRate`、`lockFps`、`reducedMotion` 全部对 `puppet` 生效。
- 同步更新设置台文案与 `docs/43-avatar-pack-guide.md`，以及 `apps/desktop/package-portable.mjs` 便携打包对 `.obonb`/`.obone` 的收录。

## Constraints

- 严格遵守 MIT 许可与 ADR-0006 洁净室边界：仅使用 MIT 开源的 `@openbone/core`、`@openbone/runtime`、`@openbone/render-webgl`，不复制任何 AGPL 代码或素材。
- 不破坏既有 `sprite` / `svg` 形象包与既有测试契约；不放松 Electron 渲染器 CSP 与沙箱安全边界。
- 严格遵守 `.trellis/spec/shared/multi-agent-workflow.md` 分包派发、只读独立 Codex 审查与真实 Windows Electron 端到端验收要求。

## Acceptance Criteria

- [ ] `dafeiyu` v3 双视角骨骼包（含全部 10 种表情 + 交互态 + 去除旧版蹦跳开心）生成并通过 0 校验错误、单图集与肉眼全表情拼图核查。
- [ ] `packages/contracts` 契约与 AJV 校验、`AvatarRegistry` + `readRig` IPC、`pet-window` 全屏视线通道 `PET_IPC.gaze`、`pet-foot-inset`、`package-portable.mjs` 及 `tools/avatar-pack/validate_avatar.py` 全部落地并通过单测与离线校验。
- [ ] `PuppetAvatar`（WebGL2 + OpenBone）与 `AvatarStage` 接入桌面桌宠窗与设置台预览，支持全部交互行为（待机稳站 + 全屏视线跟踪、自主/剧本侧视行走与自动转身、拎起与晃晕、重力下落与任务栏落地缓冲、摸头/戳身、AI 对话状态与 10 种表情/动作剧本、高帧率与减少动画）。
- [ ] 独立只读 Codex 审查通过（零阻塞缺陷）。
- [ ] 全量 Windows 门禁通过（`pnpm typecheck`、`pnpm lint`、`pnpm format:check`、`@pet/contracts` 单测、`@pet/desktop` 单测 `--maxWorkers=4`、`pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu`、`python -m unittest tools/avatar-pack/test_avatar_tools.py`、`pnpm build`）。
- [ ] 真实启动 Windows Electron 桌面端，逐项实测桌宠可见渲染、待机视线、拖拽拎起/下落落地、摸头/戳身、走动转身及设置台预览与形象切换。

# 骨骼偶制作路线（`renderer: "puppet"`）

从两张干净底图到能导入的骨骼包，固定五段：**双视角底图 → 语义分层 → 差分表情与遮挡手 → OpenBone 绑定与 `pet` 三层状态机 → 图集打包与三段验收**。

字段、体积上限与 `rig` 契约只在 [schema.md](schema.md)；雪碧图分镜模板在 [prompts.md](prompts.md)，本文件不重复。对照范例是内置包 [dafeiyu/avatar.json](../../../../apps/desktop/assets/avatars/dafeiyu/avatar.json)（`rig.obonb`，640×640 单图集）。

## 开源生态速查

| 阶段 | 推荐项目 | 定位与协议 | 本仓对应物 |
| --- | --- | --- | --- |
| 底图、多视图生成 | ComfyUI + FLUX 或 SDXL，配 ControlNet / IP-Adapter | 本地出图；协议随底模与插件，商用前逐个确认 | 无内置脚本，产物是 `front.png` / `side.png` |
| 语义分层拆解 | ComfyUI-See-through（LayerDiff3D + Marigold） | MIT；一张正面立绘拆成带深度的语义透明层 | [tools/comfyui/README.md](../../../../tools/comfyui/README.md)：固定工作流、`layers.json`、残差回补 |
| 精细抠图与修边 | BiRefNet（MIT）、RMBG-2.0、SAM 2（Apache-2.0）、Krita（GPL）、Photopea | 补边缘、去残留、手改图层 | 无脚本，人工修图 |
| 差分表情与肢体程序化合成 | OpenCV + Pillow + NumPy | 批量裁切、对齐、合成、拼联系表 | 与 `run_seethrough.py` 同一套 Python 栈 |
| 骨骼、物理与运行时 | OpenBone（MIT） | 编辑器 + 运行时；本项目原生运行时与校验器契约，`.obone` 是 JSON、`.obonb` 是二进制 | `@openbone/core`、`@openbone/runtime`、`@openbone/render-webgl` |

`Inochi2D`、`DragonBones` 只在概念上可参考（分层、网格变形、骨骼层级），工程文件进不来：本应用只加载 `.obone` / `.obonb`。依赖只取 MIT 部分，素材只用自己的。

## Stage 1 双视角底图

纯正面图做走动只能水平压扁：腿塌成纸片、手臂粘在躯干上，越走越像被拎着晃。所以正面和侧身各出一张干净底图：

- `front`：正面站姿，供 `idle`、对话三态、全部表情与 `act_*`。
- `side`：侧身站姿，供 `walk_l` / `walk_r` 与 `turn_*`；只出朝左一张，朝右由 `view_side` 的 `scaleX` 翻转。

两张必须在同一次生成会话里出，同画风、同服装、同头身比；背景干净、无地面无投影，脚底同一基线，脚长与腰线对齐。侧身的手臂要和躯干留缝，否则摆臂时粘在身上。按 1024 量级出图再统一缩到画布（内置包 `640×640`、脚底 `0.9437`），睫毛和线稿才保得住。

## Stage 2 语义分层与防穿帮

- 按 `layers.json` 的 `depth_median` 排序，命名保持语义（`face`、`front_hair`、`back_hair`、`eyelash`、`mouth`、`tail`…）。深度写错，转头时头发会跑到脸前面。
- See-through 对兽耳、鲸尾、翅膀这类非标准人形部件经常漏拆或只拆一半。用「原图前景 − 合成 alpha」的残差找回缺块，再把根部按 Voronoi 就近色向内补边，旋转时才不会从接缝露白。脚本已内置在 `run_seethrough.py`，参数与显存取舍见 [tools/comfyui/README.md](../../../../tools/comfyui/README.md)。
- 拆完先看两张检查图：`contact_sheet.png` 逐层看有没有重复或空洞，`composite_preview.png` 棋盘格看边缘。同一部件被拆进两层，转动时就是重影。
- 会一起动的部件合进一个 slot。图层越多，绑定越贵、图集越大。

## Stage 3 差分表情与遮挡手势

- 闭眼（`happy` / `pat` / `wink`）：把原图睫毛像素整体做轮廓变形（下压、弯折、缩短一段），不要拿矢量细线重画。重画的线一定比原画细、比原画硬，缩到桌宠尺寸只剩两根黑线。
- 困倦（`sleepy`）：上眼皮从原图 `face` 采样肤色，用减细后的原睫毛收边，再在眼白内侧压一层轻阴影。严禁高对比单色厚盖板，也不要加多余的粗折痕线。
- 符号眼（`error` 的 `><`、`dizzy` 的 `@ @`）：沿用原图水彩炭墨的色值和锐利边缘，不要换成纯黑几何线。
- 跨领口、前发的动作手（如 `listening` 捂耳）：拆 `back` / `front` 两层，按手与前发、领口的遮挡关系挂到不同 slot；动作只切显隐，不做整手位移。
- 一张表情只动表情 slot（睁眼、睫毛、嘴、腮红、汗滴、泪光），躯干四肢沿用同一张底图。否则切表情时整只都会抽一下。

## Stage 4 OpenBone 绑定与 `pet` 三层状态机

绑定先立视角根，再挂物理，最后收进一张图集：

- 层级：`root` 下分 `view_front` 与 `view_side`。正面把 `leg_ground`（带双腿）直接锚在 `view_front` 上，`idle`、`listening`、`thinking` 时脚底零漂移；侧身由 `s_hip` 分 `s_leg_front` / `s_leg_back`，`s_torso` 分 `s_arm_front` / `s_arm_back`。
- 物理：头发、呆毛、裙摆、耳朵、尾巴各挂一段约束，按 `<部位>-physics` 命名（`s_skirt-physics`、`s_tail_1-physics`、`s_ear-physics`），一眼能看出哪些骨受物理驱动。刚度从小到大调，待机只留呼吸和发丝微摆，别晃成果冻。
- 状态机：三层正交，求值顺序 `expression` → `body` → `blink`，另加 `gazeX` / `gazeY` 两个 `-1..1` 滑杆。表情层只碰五官 slot，身体层只碰姿势与视角，眨眼层最后压；顺序反了会互相顶掉。
- 三条防回归规则，改状态机前先对照 [puppet-avatar-controller.ts](../../../../apps/desktop/src/renderer/pet/puppet-avatar-controller.ts)：
  1. **转头零重影**：`turn_*` 的正面半程与侧身半程之间用 `exitTime: 1, duration: 0` 瞬切（`turn_f2sl` → `turn_f2sl_side` 这种成对状态），所有侧视状态同时清空正面五官与正面身体 slot。留一点混合，就是正面五官叠在半张侧脸上。
  2. **动作不截帧**：`act_*` 与 `land` 播到 `onComplete` 再回 `idle`，不要给它们加 `state` 直切转移——非 `idle` 态的单次动作会被截成 1 帧。`act_spin_side` / `act_spin_front` 的出口帧要接受走动和下一个动作打断，回正不能在出口抢跑。
  3. **眼与视线**：闭眼表情（`happy`、`pat`、`grab`、`dizzy`、`sleepy`、`wink`）停眨眼；侧视、走动、`listening` / `thinking`、眩晕与困倦时禁用指针视线；两只眼各按自己的眼白余量算安全边距，虹膜不能越出眼白。

## Stage 5 图集打包、清单与三段验收

- 图集：所有零件打成一张图，导出前做预乘 alpha，缩放采样时透明边缘才不会描白线；优先导出 `.obonb`（二进制，比 `.obone` JSON 小且解析快），内置包整包 `1.32 MB`。
- 清单：`avatar.json` 写 `renderer: "puppet"` 与 `rig`，`states` / `expressions` 留 `{}`，`actions`、`hitRegions`、`physics`、`anchors` 照常写；`preview.webp` 用正方形图。字段与上限见 [schema.md](schema.md)。
- 三段验收：
  1. `pnpm avatar:validate <包目录>` 零错误。它只查结构、路径、体积和骨骼文件头，不查画面。
  2. 肉眼对照：全部表情放大 2–3 倍逐个看（`sleepy` 的眼皮、`error` / `dizzy` 的符号眼最容易翻车），跑一张 16 格联系表看姿势与转身边界，状态机按 60Hz 抽检，覆盖 `turn_*` 每一帧与 `act_spin` 被打断的出口帧。
  3. 实机：设置台导入后，桌宠窗与预览各看一遍——待机脚底贴任务栏、走动转身、拎起、下落落地、摸头与戳身、10 种表情切换。

重导图集或改过 `avatar.json` 后，三段验收全部重跑。

# 形象包：换一只桌宠

桌宠的形象是一个目录：一份 `avatar.json` 加透明 WebP 雪碧图，或一份 OpenBone 骨骼文件。装进用户目录就能在设置台「桌宠」里选中，和内置的「大肥鱼」「简约」「圆头」并列。规范版本是 `avatar.pack@1`。

本文只讲怎么用和结构长什么样。字段级说明见 [Skill 字段参考](../.agents/skills/pet-avatar-creator/references/schema.md)，自己做形象的完整流程见 [pet-avatar-creator Skill](../.agents/skills/pet-avatar-creator/SKILL.md)。

## 结构

```text
<形象包目录>/
  avatar.json              清单：身份、渲染器、画布、物理、状态、动作、词表
  preview.webp             设置台卡片上的方图预览
  assets/
    idle.webp              雪碧图包：待机（必须有）
    walk.webp              走动
    grab.webp              被拎起
    replying.webp          说话
    listening.webp         倾听
    thinking.webp          思考
    error.webp             出错
    actions/land.webp      动作素材
    expressions/happy.webp 表情素材
  rig.obonb                骨骼包：骨骼、图集与状态机（也可以是 .obone）
```

- 雪碧图包（`renderer: "sprite"`）：一张雪碧图是**横条**，宽度 = 单帧宽 × 帧数。
- 骨骼包（`renderer: "puppet"`）：状态、表情与动作都在 `rig` 指向的 OpenBone 文件里，不用雪碧图帧。
- 雪碧图画布默认 `320×320`，骨骼包用 rig 自己的画布（大肥鱼是 `640×640`）；角色脚底落在 `anchors.footBaselineY` 的基线上，切换状态时不跳。
- 雪碧图只能用 `.webp`、`.png`、`.svg`，单文件 ≤ 2 MiB；`.obone` / `.obonb` 单文件 ≤ 8 MiB；整包 ≤ 16 MiB。
- 已安装到内置或用户形象目录时，目录名必须等于 `avatar.json` 里的 `id`（小写字母/数字/`_`/`-`）；制作期临时目录或导入源目录不限目录名，设置台导入时会自动按 `id` 安装。

`avatar.json` 里其余部分——`canvas`、`anchors`、`hitRegions`、`physics`、`states`、`expressions`、`actions`、`vocab`——由工具生成，通常不用手写。

## 骨骼形象（puppet）

`renderer` 为 `"puppet"` 时必须在 `rig` 里声明单文件骨骼（非 `"puppet"` 禁止声明 `rig`）；状态、表情与动作由骨骼文件驱动，常规做法将 `states` / `expressions` 留空 `{}`、动作省略 `clip`（即使保留了可选的 `clip`，两套校验器仍按图片规则校验，但骨骼渲染器不会播放雪碧图）：

```json
{
  "renderer": "puppet",
  "rig": { "src": "rig.obonb", "stateMachine": "pet" },
  "states": {},
  "expressions": {}
}
```

- `rig.src` 是包内相对路径，只接受 `.obone`（JSON）与 `.obonb`（二进制）；单文件 ≤ 8 MiB。
- `rig.stateMachine` 是 OpenBone 文档里的状态机名（1..64 字符），内置大肥鱼用 `pet`。
- `actions` 仍按 `avatar.pack@1` 写 `procedural` / `locomotion` / `expression` / `durationMs`，由剧本播放器与骨骼渲染器消费，无需 `clip`。

`pet` 状态机分三层（`expression` → `body` → `blink`），渲染器每帧喂 5 个输入：

| 输入 | 类型 | 作用 |
| --- | --- | --- |
| `state` | string | 身体层（在表情层之后求值）：`idle`、`walk_l` / `walk_r`、分段 0ms 视角切换的 `turn_*` 转身、`grab`、`fall`、`land`、`listening` / `thinking` / `replying` / `error`、`act_*` 动作；所有侧视状态同步清空正面身体与正面五官槽位，避免正面五官叠到侧脸 |
| `expression` | string | 表情层，与身体层正交；拎起时 `dizzy` 可覆盖 `grab`，松手后由 `fall` 与 `land` 接管 |
| `blinkOn` | boolean | 眨眼层；正面闭眼表情（`grab`、`pat`、`happy`、`dizzy`、`sleepy`、`wink`）暂停眨眼，侧视走动保持侧眼正常眨眼 |
| `gazeX` / `gazeY` | number `-1..1` | 视线滑杆，向右、向上为正；控制器平滑插值，非正面或眩晕/困倦/拎起时回中 |

## 在设置台导入

打开设置台 →「桌宠」：

| 操作 | 结果 |
| --- | --- |
| 导入形象目录 | 选中含 `avatar.json` 的目录，装到用户形象目录 |
| 导入 ZIP | 选中 `.zip`，同样装进用户形象目录；可以有一层包装目录 |
| 打开目录 | 在文件管理器里打开用户形象目录 |
| 删除 | 只对自定义形象可用，内置形象不可删 |

装好后形象卡片里会多一张，选中即生效。同一个 `id` 已存在时会报冲突，先删旧的再装。

装坏的包不会崩，也不会静默消失：设置台会列出「无法读取形象包」的原因。常见的是目录名与 `id` 不一致、资源文件缺失、尺寸与 `frames` 对不上。

## 自主走动

「在桌面上怎么待着」里有走动设置，三档：

- **安静走动**（默认）：间隔较长，偶尔挪一小段。
- **自由走动**：更频繁。
- **原地待着**：不走。

拖拽、悬停、打开气泡输入或菜单、以及开启「减少动画」时都会自动停下；停下后不会自己接着走，等下次调度。

## 自己做一只

最快路径：

```sh
# 1. 按 Skill 里的分镜出 2x2 绿幕图，写好 recipe.json
# 2. 处理成形象包
pnpm avatar:process --spec recipe.json --out my-avatar

# 3. 校验
pnpm avatar:validate my-avatar
```

`--` 可以省略，pnpm 会把参数原样转给脚本。校验通过后可直接从设置台导入（设置台会按 `avatar.json` 里的 `id` 自动安装；若手工放进形象目录，则目录名须等于 `id`）。

三步之外的细节都在 Skill 里：

- [pet-avatar-creator](../.agents/skills/pet-avatar-creator/SKILL.md)：从三视图到导入的完整流程、分镜规划、常见失败。
- [字段参考](../.agents/skills/pet-avatar-creator/references/schema.md)：每个字段的类型、范围与示例清单。
- [生图模板](../.agents/skills/pet-avatar-creator/references/prompts.md)：6 组 2x2 绿幕分镜 prompt、画风一致性约束、灰底替代方案。
- [骨骼偶动画制作路线](../.agents/skills/pet-avatar-creator/references/puppet-rig.md)：双视角底图、语义分层、OpenBone 绑定与三段验收。

## Agent 能演什么

形象包里的 `vocab` 决定 Agent 回复里哪些词能触发动作和表情。回复中的 `【挥手】` 是阻塞动作，`<开心>` 是内联表情锚点；气泡、对话记录和语音朗读都只显示剥离标记后的正文。

不写 `vocab` 时没有可触发的标记，形象只会按状态切换。要让 Agent 会演，`vocab` 至少覆盖常用的 `jump`、`wave`、`nod`、`shake`、`spin`、`bounce`、`pat`、`land`、`walk_left`、`walk_right` 与 10 个表情键。

## 参考实现

`apps/desktop/assets/avatars/dafeiyu/` 是实际在用的骨骼包：`rig.obonb` 是一份 640×640 单图集、三层状态机带 10 种表情与正/侧双视角走动转身，`preview.webp` 是设置台卡片预览。要对照真实清单时看它的 `avatar.json`，别只看文档。

## 验证

```sh
pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu
```

内置包通过时输出 `[OK] dafeiyu（puppet，2 个资源，1.32 MB）校验通过`。加 `--json` 输出机器可读结果。

校验器逐项检查清单结构、`id`（不要求制作期临时目录名已等于 `id`；安装到桌面内置或用户目录时由桌面校验目录名等于 `id`）、路径安全、整包与单文件体积、雪碧图实测尺寸与 Alpha，以及 `puppet` 包的 `rig` 声明与文件头（`.obonb` 的 `OBNB` 魔数与版本、`.obone` 的 `skeleton` / `stateMachines` 骨架）。它不判断画面质量，表情与动作要自己逐帧看。

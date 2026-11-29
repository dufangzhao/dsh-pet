# 形象包：换一只桌宠

桌宠的形象是一个目录：一份 `avatar.json` 加几张透明 WebP。装进用户目录就能在设置台「外观」里选中，和内置的「大肥鱼」「简约」「圆头」并列。规范版本是 `avatar.pack@1`。

本文只讲怎么用和结构长什么样。字段级说明见 [Skill 字段参考](../.agents/skills/pet-avatar-creator/references/schema.md)，自己做形象的完整流程见 [pet-avatar-creator Skill](../.agents/skills/pet-avatar-creator/SKILL.md)。

## 结构

```text
<形象包目录>/
  avatar.json              清单：身份、画布、物理、状态、动作、词表
  preview.webp             设置台卡片上的方图预览
  assets/
    idle.webp              待机（必须有）
    walk.webp              走动
    grab.webp              被拎起
    replying.webp          说话
    listening.webp         倾听
    thinking.webp          思考
    error.webp             出错
    actions/land.webp      动作素材
    expressions/happy.webp 表情素材
```

- 一张雪碧图是**横条**：宽度 = 单帧宽 × 帧数。
- 画布默认 `320×320`，角色脚底落在 `0.94` 的基线上，切换状态时不跳。
- 资源只能用 `.webp`、`.png`、`.svg`；单文件 ≤ 2 MB，整包 ≤ 16 MB。
- 目录名必须等于 `avatar.json` 里的 `id`（小写字母/数字/`_`/`-`）。

`avatar.json` 里其余部分——`canvas`、`anchors`、`hitRegions`、`physics`、`states`、`expressions`、`actions`、`vocab`——由工具生成，通常不用手写。

## 在设置台导入

打开设置台 →「外观」→「桌面形态与配色」：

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

`--` 可以省略，pnpm 会把参数原样转给脚本。校验通过后把 `my-avatar` 目录改名成 `avatar.json` 里的 `id`，再从设置台导入。

三步之外的细节都在 Skill 里：

- [pet-avatar-creator](../.agents/skills/pet-avatar-creator/SKILL.md)：从三视图到导入的完整流程、分镜规划、常见失败。
- [字段参考](../.agents/skills/pet-avatar-creator/references/schema.md)：每个字段的类型、范围与示例清单。
- [生图模板](../.agents/skills/pet-avatar-creator/references/prompts.md)：6 组 2x2 绿幕分镜 prompt、画风一致性约束、灰底替代方案。

## Agent 能演什么

形象包里的 `vocab` 决定 Agent 回复里哪些词能触发动作和表情。回复中的 `【挥手】` 是阻塞动作，`<开心>` 是内联表情锚点；气泡、对话记录和语音朗读都只显示剥离标记后的正文。

不写 `vocab` 时没有可触发的标记，形象只会按状态切换。要让 Agent 会演，`vocab` 至少覆盖常用的 `jump`、`wave`、`nod`、`shake`、`spin`、`bounce`、`pat`、`land`、`walk_left`、`walk_right` 与 10 个表情键。

## 参考实现

`apps/desktop/assets/avatars/dafeiyu/` 是实际在用的完整包：7 个状态、9 个表情、10 个动作，15 帧待机、4 帧侧身走路、拎起挣扎与说话口型。要对照真实清单时看它的 `avatar.json`，别只看文档。

## 验证

```sh
pnpm avatar:validate apps/desktop/assets/avatars/dafeiyu
```

内置包通过时输出 `[OK] dafeiyu（sprite，18 个资源，0.76 MB）校验通过`。加 `--json` 输出机器可读结果。校验器只查结构与体积，画面质量要自己逐帧看。

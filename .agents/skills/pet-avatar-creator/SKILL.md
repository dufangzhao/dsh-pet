---
name: pet-avatar-creator
description: Turn one character turnaround sheet or reference image into a working avatar.pack@1 desktop pet pack — plan the sprite beats, generate green-screen 2x2 sheets, write recipe.json, run pnpm avatar:process, check cutout and hit regions by eye, run pnpm avatar:validate, then import the folder or ZIP in the settings console. Use when someone wants to make, convert, fix or package a custom desktop pet figure, or asks why an avatar.json or sprite sheet is rejected.
---

# 制作桌宠形象包

一条固定流水线，从一张三视图或设定图到能导入的 `avatar.pack@1` 目录。字段含义只看 [schema.md](references/schema.md)，生图模板只看 [prompts.md](references/prompts.md)，本文件不复制它们。

面向用户的简短版本在 [形象包指南](../../../docs/43-avatar-pack-guide.md)。

## 先确认四件事

动手前问清，缺一项就先补，不要边做边猜：

1. **形象 ID**：小写字母、数字、`_`、`-`，首字符必须是字母或数字，最长 64。它就是导入后的目录名。
2. **参考图**：一张正面/侧面/背面的三视图最好；只有单张设定图也能做，但侧身走路要现画。
3. **画布尺寸**：默认 `320×320`，角色高度约占画布 82%，脚底基线 `0.94`。不是必须改，改之前先确认桌宠窗口能放得下。
4. **交付方式**：直接给目录，还是打 ZIP 给用户导入。

## 流水线

### 1. 规划分镜

先定要哪几组素材，再动手生图。**待机、走路、拎起、核心态、表情**这五类决定形象像不像活的：

| 分镜 | 帧数 | 说明 |
| --- | --- | --- |
| `idle` | 4 帧起，靠 `pick` 拉到 12–15 | 呼吸 + 眨眼 + 摇尾；唯一必填状态 |
| `walk` | 4 帧侧身朝左 | 朝向写进 `defaultFacing`，向右走由渲染器镜像 |
| `grab` | 3 帧悬空挣扎 | 被拎起时的循环 |
| `replying` / `listening` / `thinking` | 各 1–2 帧 | 对话三态，决定"在不在听" |
| `expressions` | 每个 1 帧 | 10 个键，按需挑高频的 8 个 |
| `actions.land` | 1 帧 | 落地挤压瞬间 |

最少能跑的组合是 `idle` + 一个表情；但只有待机的形象会显得僵硬，至少补 `walk` 和 `replying`。

### 2. 生图或准备素材

用 [prompts.md](references/prompts.md) 的 6 组 2×2 绿幕模板。三条硬要求：

- 一张图四格等大、脚底同一水平线、背景纯 `#00FF00`、无阴影。
- 同一会话里出完全部图，画风与服装才不会漂移。
- 四帧之间只改一处（眼睛、嘴、腿），改多了切出来会跳。

已有素材（手绘、扫描、其他工具导出）也能用，只要满足：背景单一、角色完整、每格大小接近。背景是灰底或纯色时把 `bg` 换成 `border-flood`，原因见 [prompts.md](references/prompts.md#灰底或纯色图的替代方案)。

### 3. 写 recipe.json

配方放在素材同级目录，`source` 写相对配方的路径。最小可用配方：

```json
{
  "id": "mypet",
  "name": "我的宠物",
  "clips": {
    "states": {
      "idle": { "source": "idle.png", "bg": "chroma-green", "grid": "2x2", "fps": 6 }
    },
    "expressions": {
      "happy": { "source": "happy.png", "bg": "border-flood" }
    }
  }
}
```

关键字段：

- `grid`：`"2x2"`、`"1x3"` 或 `"auto"`（按去背后的透明缝自动找格子）。
- `pick`：按索引取帧并重排，用来控制节奏。重复帧拉长某个状态，比如待机多留睁眼帧。
- `defaultFacing`：素材原始朝向，走路必写。
- `loop`：单帧自动变 `false`，多帧默认 `true`。
- `actions` 里 `"clip": "wink"` 是引用已处理的片段名，不必重复写路径。

完整配方（含 6 个状态、8 个表情、10 个动作与词表）见 [prompts.md](references/prompts.md#完整配方示例)。

### 4. 跑 `pnpm avatar:process`

```sh
pnpm avatar:process --spec recipe.json --out <形象包目录>
```

它会依次做：整图去背 → 切帧 → 按最大轮廓等比缩放并贴脚底基线 → 拼横条 WebP → 从 `idle` 首帧拟合 `head`/`body` 命中多边形 → 生成 `preview.webp` 与 `avatar.json`。

输出结构固定：

```text
<形象包目录>/avatar.json
<形象包目录>/preview.webp
<形象包目录>/assets/<state>.webp
<形象包目录>/assets/expressions/<expression>.webp
<形象包目录>/assets/actions/<action>.webp
```

单图快速验证可以绕过配方：

```sh
pnpm avatar:process --image sheet.png --grid 2x2 --pick 0,1,2 --out <目录> --id mypet --name 我的宠物
```

### 5. 视觉抽检去背与命中区

**校验器不看画面，这一步只能靠眼睛。** 每次生成后逐项过：

1. **去背**：背景全透明；发丝、白蕾丝、深色边缘没有残留绿边或灰边。有绿边说明 `chroma-green` 的溢色抑制没吃干净，换 `border-flood` 或提高 `tolerance` 重跑。
2. **脚底对齐**：把 `idle`、`walk`、`replying` 各帧并排看，脚底是否同一行。走路帧的 `targetHeightRatio` 与其他状态差太多会上下跳。
3. **命中区**：`head` 要罩住头部（含头发），`body` 罩住躯干，两者并集要贴着角色轮廓。打开生成好的 `avatar.json` 看 `hitRegions` 的多边形顶点——如果 `head` 把整个上半身都包了，摸头会误触发；如果 `body` 太窄，戳身体点不到。
4. **帧数**：`frames` 与 `pick` 长度一致；`preview.webp` 是方图。

命中区不合适时，先调配方里的 `layout.headSplitRatio`（默认 `0.52`）重跑；仍不满意再手改 `avatar.json` 里的多边形坐标（0–1 归一化）。

### 6. 跑 `pnpm avatar:validate`

```sh
pnpm avatar:validate <形象包目录>
```

检查清单结构、ID 正则、路径安全、单文件 2 MB 与整包 16 MB 上限、图片实测尺寸与声明是否一致、Alpha 通道、`hitRegions` 范围、词表合法性与去重。通过时打印：

```text
[OK] mypet（sprite，16 个资源，0.59 MB）校验通过
```

失败会逐项列出原因，按提示改配方重跑即可。加 `--json` 拿机器可读结果。

### 7. 导入

在设置台「外观」页：

- **导入形象目录**：选中含 `avatar.json` 的目录，安装到 `<userData>/avatars/<id>`。
- **导入 ZIP**：选中 `.zip`，同样安装到用户目录。ZIP 里可以有一层包装目录。
- **打开目录**：直接看已安装的用户形象。
- **删除**：只对用户形象可用，内置形象不可删。

装好后在形象卡片里选中即可生效。走动频率在「在桌面上怎么待着」里调（安静走动 / 自由走动 / 原地待着）。

目录名必须等于 `avatar.json` 的 `id`，否则安装失败；同一个 `id` 已存在时返回冲突，需要先删旧的。

## 一处维护、一处引用

- **字段表只在 [schema.md](references/schema.md)**。SKILL.md、指南、README 都链接它，不抄字段。
- **生图模板只在 [prompts.md](references/prompts.md)**。需要新分镜就往那里加，不要在别处另起一套。
- 契约的唯一权威是 [packages/contracts/src/avatar-pack.ts](../../../packages/contracts/src/avatar-pack.ts) 与 [validation/avatar-pack.ts](../../../packages/contracts/src/validation/avatar-pack.ts)。文档与代码冲突时以代码为准，并回来修文档。
- 用户可读的导入步骤只在 [docs/43-avatar-pack-guide.md](../../../docs/43-avatar-pack-guide.md)。

## 常见失败

| 现象 | 原因 |
| --- | --- |
| `id 不匹配` | 用了大写、空格、中文或 `_` 开头 |
| `资源文件不存在` | `source` 相对配方解析，不是相对当前工作目录 |
| `实际 WxH，应为 ...` | 图片宽高与 `frameWidth × frames`、`frameHeight` 不符；`pick` 改了帧数但图片没变 |
| `缺少透明像素` | 去背没生效：`bg` 选错，或图本身没有 Alpha |
| `顶点超出归一化范围` | 手改命中区时写了像素值，契约要 0–1 |
| `vocab 标签 ... 不是合法词表标签` | 别名带了标点或空格 |
| `形象包合计超过 16 MB` | 帧数太多或 WebP 质量过高，降 `frames` 或画布 |

## 收尾

交付前确认：`pnpm avatar:validate` 通过、抽检的四项都看过、目录名等于 `id`、导入后桌宠确实换了形象并会走动。只跑通校验不等于能看——画面要自己看一遍。

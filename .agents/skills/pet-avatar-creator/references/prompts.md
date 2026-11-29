# 生图分镜 Prompt 模板

这 6 组模板是按「大肥鱼」实包的生产顺序整理的：先做核心状态，再做表情；每组一张 2×2 绿幕图，正好四帧，`process_avatar.py --grid 2x2` 直接切。

字段含义见 [schema.md](schema.md)，整条流水线见 [SKILL.md](../SKILL.md)。

## 通用规则

- **一张图只画一个角色、四格等大**。2×2 均分，角色在每格里垂直居中、脚底贴同一水平线，不要跨格、不要画格线。
- **背景纯 `#00FF00`**，无渐变、无阴影、无地面、无投影。背景越纯，`chroma-green` 去背越干净。
- **不写"正面视图/侧面视图/背面视图"之外的额外姿势**：模型很容易在同一格里画两个角色，浪费帧。
- **四帧只改一处**：眨眼只改眼睛，呼吸只改胸腔与肩线，说话只改嘴型。改动越多，切出来的帧越容易跳动。
- 画风、服装、发色、饰品必须在同一次会话里保持：先给模型一张三视图或设定图作为参考图，再在 prompt 里点名"same character, same outfit, same colors as the reference"。
- 尺寸按 2 倍出图（如 640×640 单格 → 1280×1280 整图），`process_avatar.py` 会统一缩放到 `canvas`。

## 保持画风与服装一致性

模型最容易在这几处漂移，prompt 里逐条钉住：

| 漂移点 | 写法 |
| --- | --- |
| 画风 | `same anime chibi style, soft cel shading, clean lineart, same as reference image` |
| 服装 | 逐件点名：`navy maid dress, white frilled apron with whale embroidery, white headdress with blue ribbon` |
| 发色 | 写明渐变：`deep navy hair fading to sky blue at the tips` |
| 饰品 | `blue whale-fin ear ornaments, blue bows` |
| 比例 | `chibi proportions, large head, small body, ~1:2 head-to-body ratio` |
| 尾巴 | `single whale tail with a blue-to-white gradient fin` |

一次出图里漏了某件饰品，就在同一次会话里追加 "keep the same outfit, only change the expression" 重出，不要换会话重来——换会话等于换了画风。

## 分组模板

每组给出 prompt 主体；`<...>` 是你要替换的角色描述，其余原样保留。

### 1. 待机呼吸眨眼（idle）

四帧覆盖一个完整眨眼：睁眼、微呼气、半闭、闭眼。循环后就是自然的待机。

```text
A 2x2 sprite sheet, four frames of the same character standing still, front view,
background solid #00FF00, no shadow, no ground, each frame centered and equal size,
character occupies 80% of each cell height, feet on the same baseline in every cell.

<same character as the reference image: chibi girl, deep navy hair fading to sky blue,
blue whale-fin ear ornaments, white headdress with blue ribbon, navy maid dress,
white frilled apron, white frilled petticoat, dark tights, navy shoes, whale tail>

Frame 1: neutral idle, eyes open, gentle smile.
Frame 2: mid-exhale, chest and shoulders lowered by 2%, eyes still open.
Frame 3: eyes half closed, same body as frame 1.
Frame 4: eyes fully closed, relaxed smile, same body as frame 1.

Only the eyes and the chest change between frames. Same pose, same outfit, same colors,
same lineart in all four cells.
```

`pick` 用来拉长睁眼时间，避免闭眼太频繁：

```json
"pick": [0, 1, 0, 2, 3, 2, 0, 1, 0, 0, 2, 3, 2, 1, 0]
```

15 帧、`fps: 6` 就是大肥鱼的待机节奏（约 2.5 秒一次眨眼）。

### 2. 朝左四帧侧身走路（walk）

四帧是一个完整步态：左脚踏地、过渡、右脚踏地、过渡。**统一朝左**，朝向写进 `defaultFacing`。

```text
A 2x2 sprite sheet, four frames of a side-view walking cycle, character facing LEFT,
background solid #00FF00, no shadow, no ground line, each frame centered and equal size,
feet on the same baseline in every cell.

<same character and outfit as the reference image, side view facing left>

Frame 1: left foot forward and planted, right leg back, arms swinging naturally.
Frame 2: passing pose, legs together, body raised slightly.
Frame 3: right foot forward and planted, left leg back, arms opposite.
Frame 4: passing pose, legs together, body lowered slightly.

Side view only. Same silhouette height in all four cells. The whale tail trails behind.
```

配方里写 `"defaultFacing": "left"`，桌宠向右走时自动镜像，不需要再出朝右素材。

### 3. 拎起挣扎 + 落地（grab / land）

四帧拆成两用：前三帧做 `grab` 循环，第四帧单独切出来做 `land` 落地瞬间。

```text
A 2x2 sprite sheet, four frames of the same character being lifted by the collar,
background solid #00FF00, no shadow, each frame centered and equal size,
character floats 10% above the bottom of each cell.

<same character and outfit as the reference image>

Frame 1: lifted off the ground, legs dangling, arms up in surprise, eyes wide.
Frame 2: struggling, legs kicking forward, head tilted left, mouth open.
Frame 3: struggling the other way, legs kicking back, head tilted right, hair swaying.
Frame 4: just landed, knees bent, body squashed 8% shorter and 8% wider, arms out for balance.

Frames 1-3 are airborne with no ground contact. Frame 4 touches the ground with a squash.
Same outfit and colors in all four cells.
```

配方把前三帧给 `grab`，第四帧给 `actions.land`：

```json
"clips": {
  "states": { "grab": { "source": "grab.png", "grid": "2x2", "pick": [0, 1, 2], "fps": 8 } },
  "actions": { "land": { "source": "grab.png", "grid": "2x2", "pick": [3], "loop": false } }
}
```

### 4. 说话 / 倾听 / 思考（核心态）

这三态各 1–2 帧就够，画在一张 2×2 里：两帧说话口型、一帧倾听、一帧思考。

```text
A 2x2 sprite sheet, four frames of the same character, front view,
background solid #00FF00, no shadow, no ground, each frame centered and equal size,
feet on the same baseline in every cell.

<same character and outfit as the reference image>

Frame 1: talking, mouth open wide.
Frame 2: talking, mouth nearly closed.
Frame 3: listening, head tilted slightly right, ears perked, eyes attentive, mouth closed.
Frame 4: thinking, one hand on cheek, head tilted left, eyes looking up, mouth closed.

Same body pose in frames 1 and 2; only the mouth changes. Same outfit and colors in all cells.
```

配方把帧 1–2 给 `replying`（`fps: 6` 循环），帧 3 给 `listening`，帧 4 给 `thinking`。

### 5. 表情 A：开心 / 害羞 / 惊讶 / 眨眼挥手

```text
A 2x2 sprite sheet, four expressions of the same character, front view,
background solid #00FF00, no shadow, no ground, each frame centered and equal size,
identical pose and body in all four cells, only the face changes.

<same character and outfit as the reference image>

Frame 1: happy, big open smile, eyes curved shut in joy.
Frame 2: shy, cheeks blushing pink, eyes looking away, small smile.
Frame 3: surprised, eyes wide open, mouth in a small O, tiny sweat drop.
Frame 4: winking, one eye closed, small smile, one hand raised in a wave.

Same outfit, same colors, same lineart in all four cells.
```

### 6. 表情 B：享受摸头 / 委屈 / 困倦 / 晕眩

```text
A 2x2 sprite sheet, four expressions of the same character, front view,
background solid #00FF00, no shadow, no ground, each frame centered and equal size,
identical pose and body in all four cells, only the face changes.

<same character and outfit as the reference image>

Frame 1: enjoying a head pat, eyes closed happily, cheeks blushing, small smile, relaxed shoulders.
Frame 2: sad, eyebrows angled up, eyes watery, mouth slightly downturned.
Frame 3: sleepy, eyes half closed, a small yawn, head drooping slightly.
Frame 4: dizzy, spiral eyes, mouth in a wavy line, head tilted, small stars circling the head.

Same outfit, same colors, same lineart in all four cells.
```

## 灰底或纯色图的替代方案

绿幕不是唯一选择。遇到以下情况改用 `border-flood`：

- 模型坚持画灰底、米白底，或绿幕被画成了渐变色。
- 角色本身有大面积高饱和绿色（绿发、绿衣），`chroma-green` 会误伤。
- 手绘/扫描的纯色背景，背景色不统一但四边一致。

做法：让背景保持单一颜色、四角干净，配方里把 `bg` 改成 `border-flood`，`tolerance` 控制色差（默认 12，背景不纯时加到 20–30）：

```json
"clips": {
  "expressions": {
    "happy": { "source": "happy.png", "bg": "border-flood", "grid": "2x2", "tolerance": 18 }
  }
}
```

`border-flood` 从四边做连通域，**够不到被角色围住的夹缝**（双腿之间、卷发里）。绿幕/品红幕有专门的夹缝补偿，灰底没有——所以灰底图尽量让角色不围出封闭空洞，或者在出图时把腿分开、把发缝画通。

`bg: "auto"` 会按四边颜色自动判断绿幕、品红幕或灰底，拿不准时先用它。

## 完整配方示例

下面这份配方按上面的 6 组图生成一个可用形象包，字段与 `process_avatar.py` 一一对应：

```json
{
  "id": "mypet",
  "name": "我的宠物",
  "version": "1.0.0",
  "author": "your-name",
  "license": "MIT",
  "description": "一句话简介。",
  "canvas": "320x320",
  "layout": {
    "targetHeightRatio": 0.82,
    "footBaselineY": 0.94,
    "headSplitRatio": 0.52
  },
  "clips": {
    "states": {
      "idle": {
        "source": "idle.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [0, 1, 0, 2, 3, 2, 0, 1, 0, 0, 2, 3, 2, 1, 0],
        "fps": 6
      },
      "walk": {
        "source": "walk.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "fps": 7,
        "defaultFacing": "left"
      },
      "grab": {
        "source": "grab.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [0, 1, 2],
        "fps": 8
      },
      "replying": {
        "source": "core.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [0, 1],
        "fps": 6
      },
      "listening": {
        "source": "core.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [2],
        "loop": false
      },
      "thinking": {
        "source": "core.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [3],
        "loop": false
      }
    },
    "expressions": {
      "happy": {
        "source": "face-a.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [0],
        "loop": false
      },
      "blush": {
        "source": "face-a.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [1],
        "loop": false
      },
      "surprised": {
        "source": "face-a.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [2],
        "loop": false
      },
      "wink": {
        "source": "face-a.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [3],
        "loop": false
      },
      "pat": {
        "source": "face-b.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [0],
        "loop": false
      },
      "sad": {
        "source": "face-b.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [1],
        "loop": false
      },
      "sleepy": {
        "source": "face-b.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [2],
        "loop": false
      },
      "dizzy": {
        "source": "face-b.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [3],
        "loop": false
      }
    },
    "actions": {
      "land": {
        "source": "grab.png",
        "bg": "chroma-green",
        "grid": "2x2",
        "pick": [3],
        "loop": false
      }
    }
  },
  "actions": {
    "jump": { "procedural": "jump", "expression": "happy", "durationMs": 550 },
    "wave": { "clip": "wink", "procedural": "wave", "durationMs": 800 },
    "nod": { "procedural": "nod", "durationMs": 500 },
    "shake": { "procedural": "shake", "durationMs": 550 },
    "spin": { "procedural": "spin", "expression": "happy", "durationMs": 650 },
    "bounce": { "procedural": "bounce", "expression": "happy", "durationMs": 600 },
    "pat": { "clip": "pat", "procedural": "pat", "durationMs": 900 },
    "land": { "clip": "land", "procedural": "land", "durationMs": 420 },
    "walk_left": { "locomotion": "left", "durationMs": 2200 },
    "walk_right": { "locomotion": "right", "durationMs": 2200 }
  },
  "vocab": {
    "actions": {
      "jump": ["跳跃", "跳一下"],
      "wave": ["挥手", "打招呼"],
      "nod": ["点头"],
      "shake": ["摇头"],
      "spin": ["转圈"],
      "bounce": ["蹦跳"],
      "pat": ["摸头"],
      "land": ["落地"],
      "walk_left": ["向左走", "往左走"],
      "walk_right": ["向右走", "往右走"]
    },
    "expressions": {
      "neutral": ["平静"],
      "happy": ["开心", "高兴"],
      "blush": ["脸红", "害羞"],
      "surprised": ["惊讶"],
      "thinking": ["思考"],
      "sad": ["难过", "委屈"],
      "sleepy": ["困倦", "打瞌睡"],
      "dizzy": ["眩晕", "头晕"],
      "wink": ["眨眼"],
      "pat": ["享受摸头"]
    }
  }
}
```

`actions` 里 `"clip": "wink"` 这种字符串是引用上面已经处理过的片段，`process_avatar.py` 会展开成完整帧片段——同一张图不必重复处理两遍。

运行：

```sh
pnpm avatar:process --spec recipe.json --out <形象包目录>
pnpm avatar:validate <形象包目录>
```

`--` 可以省略；pnpm 会把参数原样转发给 python。

## 切完必须肉眼检查

校验器只验证结构与体积，不验证画面。每次生成后逐帧看这几项：

1. 背景全透明，没有残留绿边；发丝与白蕾丝边缘不发灰、不缺口。
2. 四帧脚底落在同一行；走动、说话、表情之间切换不上下跳。
3. 角色没有互相粘连，也没有被切掉半个身子。
4. 表情帧除了脸之外没有别的差异——有就重出该帧。

# avatar.json 字段契约（avatar.pack@1）

本文件是 `avatar.json` 的唯一字段说明，`SKILL.md`、[形象包指南](../../../../docs/43-avatar-pack-guide.md) 只链接到这里，不复制字段表。

权威来源是 [packages/contracts/src/avatar-pack.ts](../../../../packages/contracts/src/avatar-pack.ts) 与 [validation/avatar-pack.ts](../../../../packages/contracts/src/validation/avatar-pack.ts)。两者冲突时以代码为准，并回来改本文件。

## 顶层字段

`schemaVersion` 固定为 `1`。除 `rig` 外其余字段全部必填，且不允许额外字段（AJV `additionalProperties: false`）。

| 字段 | 类型与范围 | 说明 |
| --- | --- | --- |
| `schemaVersion` | 常量 `1` | 规范版本 |
| `id` | 匹配 `^[a-z0-9][a-z0-9_-]{0,63}$` | 形象 ID；用户目录安装时目录名必须等于它 |
| `name` | 1–80 字符 | 设置台展示名 |
| `version` | 1–64 字符 | 作者自定，建议语义化版本 |
| `author` | 1–128 字符 | 作者 |
| `license` | 1–128 字符 | 许可证，建议 `MIT` |
| `description` | 0–1024 字符 | 一句话简介，显示在形象卡片上 |
| `renderer` | `sprite` \ | `svg` \ | `puppet` | `sprite` 是雪碧图路线；`svg` 供内置形态；`puppet` 是 OpenBone 骨骼偶路线，必须同时声明 `rig` |
| `rig` | `{ src, stateMachine }`，仅 `puppet` | 骨骼文件与状态机，见下文骨骼 |
| `preview` | 安全相对路径或 `null` | 方图预览。契约允许 `null`，但离线校验器对 `sprite` 要求非空且必须是正方形 `.webp`/`.png` |
| `canvas` | `{ width, height }`，整数 1–2048 | 单帧画布；所有帧同尺寸 |
| `anchors` | `{ footBaselineY }`，0–1 | 脚底基线比例，只允许这一个字段 |
| `hitRegions` | `{ head, body }` | 见下文命中区 |
| `physics` | 7 个数值 | 见下文物理 |
| `states` | 7 个可选键 | 见下文状态 |
| `expressions` | 10 个可选键 | 见下文表情 |
| `actions` | 最多 24 项 | 见下文动作 |
| `vocab` | `{ actions, expressions }` | 见下文词表 |

`sprite` 还要求 `states.idle` 存在——没有待机帧的形象包会被拒绝。`puppet` 则要求有 `rig`，`states` / `expressions` 可以是空对象。

## 资源路径与体积

所有 `src` 与 `preview` 必须是包内的**正斜杠相对路径**，并满足：

- 长度 1–240，扩展名只能是 `.webp`、`.png`、`.svg`（`preview` 与 clip 的 `src` 同一规则；`rig.src` 只接受 `.obone` / `.obonb`）。
- 不允许绝对路径、盘符、反斜杠、`..` 或 `.` 段，不允许 `<>:"\|?*%#`、控制字符、结尾空格或点、Windows 保留名（`con`、`nul`、`com1` 等）。
- 不允许符号链接；解析后必须仍在包目录内。
- 图像单文件 ≤ 2 MB；`rig` 文件 `.obone` / `.obonb` 单文件 ≤ 8 MB，建议导出 `.obonb` 并控制在 2 MB 内以利加载。
- 整包 ≤ 16 MB，文件数 ≤ 1024，`avatar.json` 本身 ≤ 64 KB。
- 同一路径大小写不敏感地重复出现即视为冲突。

雪碧图是**横条**：图片宽度必须等于 `frameWidth × frames`，高度等于 `frameHeight`。校验器会实测图片尺寸，声明与实际不符直接失败。

## 骨骼（rig，仅 `puppet`）

`renderer` 为 `"puppet"` 时必须带 `rig`；其余渲染器声明 `rig` 会被拒绝。AJV 与离线校验器按同一规则校验。

| 字段 | 类型与范围 | 说明 |
| --- | --- | --- |
| `src` | 包内相对路径，1–240 字符，扩展名只能是 `.obone` 或 `.obonb` | `.obone` 是 JSON，`.obonb` 是二进制 |
| `stateMachine` | 1–64 字符 | OpenBone 文档里的状态机名，默认写 `pet`；名字对不上，渲染器直接拒绝加载 |

`puppet` 包的状态、表情与动作都在骨骼文件里：

- `states` / `expressions` 可以是空对象 `{}`，不要求 `idle`。
- `actions` 仍按 `procedural`、`locomotion`、`expression`、`durationMs` 写，由剧本播放器消费，不写 `clip`；`hitRegions` 仍是 0–1 归一化坐标。
- `canvas` 用骨骼自己的画板尺寸，`anchors.footBaselineY` 按实际立绘量，`preview` 照常写。

制作路线见 [puppet-rig.md](puppet-rig.md)，直接对照内置范例 [dafeiyu/avatar.json](../../../../apps/desktop/assets/avatars/dafeiyu/avatar.json)。

## 帧片段（clip）

`states`、`expressions` 的值，以及 `actions[].clip`，都是同一个结构：

| 字段 | 类型与范围 | 说明 |
| --- | --- | --- |
| `src` | 资源路径 | 雪碧图或单帧图 |
| `frameWidth` | 整数 1–2048 | 单帧宽 |
| `frameHeight` | 整数 1–2048 | 单帧高 |
| `frames` | 整数 1–120 | 帧数 |
| `fps` | 1–60 | 播放帧率 |
| `loop` | 布尔 | 是否循环 |
| `defaultFacing` | `left` \ | `right`，可选 | 素材的原始朝向；渲染时按当前朝向决定是否镜像 |

除 `defaultFacing` 外全部必填。单帧素材写 `frames: 1, fps: 1, loop: false`。

## 状态（states）

键只能是这 7 个，每个可省略，但 `sprite` 必须有 `idle`：

| 键 | 用途 |
| --- | --- |
| `idle` | 待机：呼吸、眨眼、摇尾 |
| `listening` | 正在听 |
| `thinking` | 思考中 |
| `replying` | 说话，口型循环 |
| `error` | 出错、委屈 |
| `grab` | 被拎起悬空挣扎 |
| `walk` | 贴边走动；朝左的素材写 `defaultFacing: "left"` |

## 表情（expressions）

键只能是这 10 个，每个可省略：

`neutral`、`happy`、`blush`、`surprised`、`thinking`、`sad`、`sleepy`、`dizzy`、`wink`、`pat`。

## 动作（actions）

键匹配 `^[a-z0-9][a-z0-9_-]{0,63}$`，最多 24 项。每项必填 `durationMs`（整数 1–15000），并且至少要再有下面一项，共至少 2 个字段：

| 字段 | 取值 | 说明 |
| --- | --- | --- |
| `clip` | 帧片段对象 | 动作期间播放的素材 |
| `procedural` | `jump`、`wave`、`nod`、`shake`、`spin`、`bounce`、`pat`、`land` | 程序化微动预设 |
| `expression` | 10 个表情键之一 | 动作期间叠加的表情 |
| `locomotion` | `left` \ | `right` | 沿屏幕底边走动 |

`clip`、`procedural`、`expression`、`locomotion` 可组合。四个都不写的动作没有可演绎内容，校验器会拒绝。

## 物理（physics）

7 项全部必填，取值范围是校验器的硬边界：

| 字段 | 范围 | 说明 |
| --- | --- | --- |
| `idleBreathAmp` | 0–0.3 | 待机呼吸幅度（相对身高） |
| `idleBreathPeriodMs` | 整数 200–30000 | 呼吸周期 |
| `grabSwingStiffness` | 0–1000 | 拎起钟摆弹簧刚度 |
| `grabSwingDamping` | 0–100 | 摆动阻尼 |
| `grabMaxTiltDeg` | 0–90 | 最大倾斜角 |
| `landSquashAmp` | 0–0.5 | 落地挤压幅度 |
| `walkSpeedPxPerSec` | 1–1000 | 走动速度（DIP/s） |

## 命中区（hitRegions）

`head`、`body` 各是最多 16 个形状的数组，坐标与半径**全部是相对 `canvas` 的 0–1 归一化值**（不是像素）。两种形状：

- `{ "kind": "ellipse", "cx", "cy", "rx", "ry" }`：`cx`/`cy` 在 0–1，`rx`/`ry` 大于 0 且不超过 1。椭圆必须完整落在画布内：`rx ≤ min(cx, 1-cx)`，`ry ≤ min(cy, 1-cy)`。
- `{ "kind": "polygon", "points": [{ "x", "y" }, ...] }`：3–64 个顶点，每个坐标 0–1，面积不能为 0。

`head` 命中触发摸头，`body` 命中触发戳一戳；两者并集也决定透明边缘的鼠标穿透范围，所以只覆盖角色真实轮廓，不要把整块画布包进去。`process_avatar.py` 会从 `idle` 首帧按 `headSplitRatio` 自动拟合两个多边形，一般不需要手写。

## 词表（vocab）

`vocab` 是剧本标记的解析依据，也是发给 Agent 的动作/表情候选词。

- `vocab.actions`：键必须是 `actions` 里已有的键（最多 24 项），值是别名数组（最多 16 个、去重、每个 1–32 字符）。
- `vocab.expressions`：键必须是 10 个表情键之一，值同上。
- 标签规则：只允许字母、数字、`_`、`-` 与单空格分隔的词组，无首尾空白，总长 ≤ 32。中文可用，但**不能带标点**（`开心！`、`摸头~` 都会被拒）。
- 键名本身也参与匹配，并计入去重：`jump` 与别名 `跳跃` 同时可用；任意两个键或别名在忽略大小写后重复即失败。

未内置词表时可直接照抄契约里的 `AVATAR_STANDARD_VOCAB`（`jump`/`wave`/`nod`/`shake`/`spin`/`bounce`/`pat`/`land`/`walk_left`/`walk_right` 与 10 个表情的中文别名）。

## 剧本标记

Agent 回复里可以带两种标记，由 `parseAvatarScript()` 解析，气泡与朗读只显示剥离后的干净文本。

- `【动作】` 是阻塞拍：先演动作再继续吐字。一个方括号里可用 `,`、`，`、`、` 分隔多个动作，如 `【挥手, 跳跃】`。无法识别的词只被丢弃，不影响正文。
- `<表情>` 是内联锚点：在打字机推进到该位置时切表情。全角 `＜表情＞` 等价。
- 两者都只认 ≤ 32 字符、单行、无嵌套的内容；反引号代码段原样保留，`<` 紧跟标识符时按类型参数放过，避免误伤代码与数学式。
- 标记只在词表内生效：词表外的写法会被剥离但仍不触发动作。

## 精简完整示例

`apps/desktop/assets/avatars/dafeiyu/avatar.json` 是实际在用的骨骼包（`puppet`，`states` / `expressions` 为空对象）。下面是雪碧图路线字段齐全的最小可运行版本，可直接改字段后使用：

```json
{
  "schemaVersion": 1,
  "id": "mypet",
  "name": "我的宠物",
  "version": "1.0.0",
  "author": "your-name",
  "license": "MIT",
  "description": "一句话简介。",
  "renderer": "sprite",
  "preview": "preview.webp",
  "canvas": { "width": 320, "height": 320 },
  "anchors": { "footBaselineY": 0.94 },
  "hitRegions": {
    "head": [
      {
        "kind": "polygon",
        "points": [
          { "x": 0.36, "y": 0.1 },
          { "x": 0.64, "y": 0.1 },
          { "x": 0.7, "y": 0.5 },
          { "x": 0.3, "y": 0.5 }
        ]
      }
    ],
    "body": [{ "kind": "ellipse", "cx": 0.5, "cy": 0.72, "rx": 0.22, "ry": 0.2 }]
  },
  "physics": {
    "idleBreathAmp": 0.016,
    "idleBreathPeriodMs": 3200,
    "grabSwingStiffness": 0.14,
    "grabSwingDamping": 0.84,
    "grabMaxTiltDeg": 14,
    "landSquashAmp": 0.18,
    "walkSpeedPxPerSec": 46
  },
  "states": {
    "idle": {
      "src": "assets/idle.webp",
      "frameWidth": 320,
      "frameHeight": 320,
      "frames": 4,
      "fps": 6,
      "loop": true
    },
    "walk": {
      "src": "assets/walk.webp",
      "frameWidth": 320,
      "frameHeight": 320,
      "frames": 4,
      "fps": 7,
      "loop": true,
      "defaultFacing": "left"
    }
  },
  "expressions": {
    "happy": {
      "src": "assets/expressions/happy.webp",
      "frameWidth": 320,
      "frameHeight": 320,
      "frames": 1,
      "fps": 1,
      "loop": false
    }
  },
  "actions": {
    "wave": {
      "clip": {
        "src": "assets/expressions/happy.webp",
        "frameWidth": 320,
        "frameHeight": 320,
        "frames": 1,
        "fps": 1,
        "loop": false
      },
      "procedural": "wave",
      "durationMs": 800
    },
    "walk_left": { "locomotion": "left", "durationMs": 2200 }
  },
  "vocab": {
    "actions": { "wave": ["挥手"], "walk_left": ["向左走"] },
    "expressions": { "happy": ["开心"] }
  }
}
```

改完跑 `pnpm avatar:validate <包目录>`；它检查的是结构、路径、体积、实测尺寸与 Alpha，不检查画面好不好看——那一步只能靠眼睛。

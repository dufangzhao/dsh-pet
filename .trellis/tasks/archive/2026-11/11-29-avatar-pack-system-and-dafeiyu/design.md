# 技术设计：Avatar Pack v1 (`avatar.pack@1`) 与「大肥鱼」全链路集成

## 1. 架构总览与安全边界

```text
[内置 apps/desktop/assets/avatars/dafeiyu]   [用户 <userData>/avatars/<id>]
                         \                         /
                          v                       v
            Main: AvatarRegistry (JSON Schema + 路径/扩展名/体积白名单)
              ├── IPC: window.petAvatars (list / importFolder / importZip / remove / openFolder / refresh / onChanged)
              └── Protocol: pet-avatar://pack/<avatarId>/<relPath> (仅放行已校验白名单文件)
                         |
                         v
  Pet Renderer (sandbox=true, CSP: img-src 'self' data: pet-avatar:; connect-src 'none')
    ├── AvatarStage -> SpriteAvatar (Canvas/CSS雪碧图 + 弹簧物理 + 呼吸/落地) | PetAvatar (内置 SVG)
    ├── hit-regions.ts (读取 avatar.json 的 head / body 多边形与椭圆，区分摸头 vs 戳身体)
    ├── avatar-script-player.ts (解析 【动作】/<表情> -> 触发动作、表情、走动；剥离气泡/TTS 标记)
    └── roam-controller.ts (按 roam=calm/free/off + reducedMotion + 交互状态调度 window.pet.walkTo)
                         |
                         v (desktop sendMessage 可选携带 avatarVocab)
  Companion Service -> Harness Cortico (仅 owner 输入且携带 avatarVocab 时追加词表引导段)
```

- **MIT 与零污染边界**：遵循 ADR-0006，所有代码、规范与脚本均为原创 MIT；`connect-src 'none'` 与 `sandbox: true` 保持不变；渲染器永远不向主进程传入任意磁盘路径（导入目录/ZIP 由主进程弹原生文件框并做 Zip-Slip 校验）。

## 2. 统一契约（`packages/contracts`）

### 2.1 `packages/contracts/src/avatar-pack.ts`
- `AVATAR_PACK_SCHEMA_VERSION = 1`
- `AVATAR_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/`
- `AVATAR_RENDERERS = ['sprite', 'svg', 'puppet'] as const`
- `AVATAR_STATE_KEYS = ['idle', 'listening', 'thinking', 'replying', 'error', 'grab', 'walk'] as const`
- `AVATAR_EXPRESSION_KEYS = ['neutral', 'happy', 'blush', 'surprised', 'thinking', 'sad', 'sleepy', 'dizzy', 'wink', 'pat'] as const`
- `AVATAR_PROCEDURAL_PRESETS = ['jump', 'wave', 'nod', 'shake', 'spin', 'bounce', 'pat', 'land'] as const`
- 核心类型：
  - `AvatarClipSpec`: `{ src: string; frameWidth: number; frameHeight: number; frames: number; fps: number; loop: boolean; defaultFacing?: 'left' | 'right' }`
  - `AvatarActionSpec`: `{ clip?: AvatarClipSpec; procedural?: AvatarProceduralPreset; expression?: AvatarExpressionKey; locomotion?: 'left' | 'right'; durationMs: number }`
  - `AvatarHitShape`: `{ kind: 'ellipse'; cx: number; cy: number; rx: number; ry: number } | { kind: 'polygon'; points: readonly { x: number; y: number }[] }`（所有坐标与半径均为相对 `canvas` 的 `0..1` 归一化值）
  - `AvatarPhysicsSpec`: `{ idleBreathAmp: number; idleBreathPeriodMs: number; grabSwingStiffness: number; grabSwingDamping: number; grabMaxTiltDeg: number; landSquashAmp: number; walkSpeedPxPerSec: number }`
  - `AvatarVocab`: `{ actions: Readonly<Record<string, readonly string[]>>; expressions: Readonly<Record<string, readonly string[]>> }`
  - `AvatarPromptVocab`: `{ readonly actions: readonly string[]; readonly expressions: readonly string[] }`（发给 Agent 的轻量只读词表摘要，严格限制最多 24 个动作、24 个表情、单项 ≤ 32 字符）
  - `AvatarPackManifest`: 完整清单结构（`schemaVersion`, `id`, `name`, `version`, `author`, `license`, `description`, `renderer`, `preview`, `canvas: { width, height }`, `anchors: { footBaselineY }`, `hitRegions: { head, body }`, `physics`, `states`, `expressions`, `actions`, `vocab`）
  - `AvatarPackDescriptor`: 运行时描述（`origin: 'builtin' | 'user'`, `manifest: AvatarPackManifest`, `assetUrls: Readonly<Record<string, string>>`, `previewUrl: string | null`）
  - `DesktopAvatarCatalog`: `{ version: 1; packs: readonly AvatarPackDescriptor[]; userDirectory: string; issues: readonly { id: string; reason: string }[] }`
- 安全校验函数 `validateAvatarPackManifest(raw: unknown): Result<AvatarPackManifest>`：校验全部字段、安全相对路径（禁止 `..` / 驱动器盘符 / 反斜杠逃逸 / 非 `.webp|.png|.svg` 扩展名）、合理尺寸与帧数上限。

### 2.2 `packages/contracts/src/avatar-script.ts`
- `parseAvatarScript(text: string, vocab?: AvatarVocab): ParsedAvatarScript`
  - 解析 `【动作1, 动作2】` 阻塞拍与 `<表情>` / `＜表情＞` 内联锚点（沿用安全长度上限 `<= 32` 且不跨行，避免误伤代码/数学 `<` `>`）；
  - 返回 `{ beats: readonly AvatarScriptBeat[]; plainText: string; dropped: readonly string[] }`；
  - `stripAvatarScriptTags(text: string, vocab?: AvatarVocab): string`：供设置台对话页与 TTS 朗读复用，确保历史记录与语音只读干净正文。

### 2.3 `packages/contracts/src/application.ts`、`desktop-companion.ts`、`pet-prototype.ts` & `plugins/profile/plugin.json`
- `ApplicationPreferences['figure']` 放宽为 `string`（`pet.profile` 插件 Schema 因 `host-kernel` 禁用正则 `pattern` 而采用 `type: 'string', minLength: 1, maxLength: 64, default: 'dafeiyu'`，在 `LocalPresentationController.save()` 与 `AvatarRegistry` 边界执行 `AVATAR_ID_PATTERN` 精确校验）；同步更新 `plugins/profile/plugin.json` 并重打 `plugins/profile` 与 `apps/desktop/src/main/builtin-admission.json`。
- `DESKTOP_PRESENTATION_KEYS` 加入 `'roam'`（复用已有 `roam: 'free' | 'calm' | 'off'`，默认 `'calm'`）。
- `PetSnapshot` 扩展：
  - `velocityX: number`（拖动/走动水平速度 DIP/s，静止为 `0`）
  - `locomotion: 'still' | 'walking'`
  - `facing: 'left' | 'right'`
- `PET_IPC` 扩展：`walkTo: 'pet:prototype:walk-to'`、`stopWalk: 'pet:prototype:stop-walk'`；`PetPrototypeBridge` 对应新增 `walkTo(target: 'left' | 'center' | 'right' | number, speedPxPerSec?: number)` 与 `stopWalk()`。
- `DESKTOP_AVATAR_IPC` 与 `DesktopAvatarBridge`（暴露在冻结 `window.petAvatars`）。

## 3. 主进程设计与安全协议（`apps/desktop/src/main/`）

- **`avatar-registry.ts`**：
  - 扫描内置目录（开发态 `apps/desktop/dist/avatars` 或回退 `apps/desktop/assets/avatars`，打包态 `process.resourcesPath/avatars`）及用户目录 `<userData>/avatars`；
  - 内置内置两份虚拟 SVG 描述符（`minimal`「简约」、`round`「圆头」）以及目录型 `dafeiyu`「大肥鱼」；
  - 对每个文件型包校验：`avatar.json` Schema + 所有引用资源文件存在、非符号链接、在包目录内、单文件 ≤ 2 MB、包总计 ≤ 16 MB；不合规包记入 `issues` 供设置台提示，绝不崩溃；
  - 注册并维护只读路由表 `Map<string, string>`（`"<id>/<relPath>" -> absolutePath`），供 `pet-avatar://pack/<id>/<relPath>` 协议处理器直接读取并带正确 `Content-Type` 返回；
  - `importFolder` / `importZip`：通过主进程 `dialog.showOpenDialog` 选择目录或 `.zip`（使用纯 JS/Node 或内置安全解压，严防 Zip-Slip `../` 与超限文件），临时目录校验通过后再原子移入 `<userData>/avatars/<id>`；
  - `remove(id)`：仅允许删除 `origin === 'user'` 包。
- **`pet-window.ts`**：
  - `followCursor()` 维护指数平滑水平速度 `velocityX`（DIP/s），拖拽结束清零；
  - 新增 `walkTo(target, speedPxPerSec)` / `stopWalk()`：沿当前显示器 `workArea` 底部水平平滑移动（`y` 保持贴合工作区底边或当前水平带，夹在 `workArea` 内，16ms 定时推进），设置 `locomotion = 'walking'`、`facing = dx >= 0 ? 'right' : 'left'`、`velocityX`；收到 `beginDrag` / `setInteraction(true)` / `blur` / `dispose` 时立即停步。
- **`build.mjs` & `package-portable.mjs`**：构建与打包时将 `apps/desktop/assets/avatars` 完整复制到 `apps/desktop/dist/avatars`（及便携包 `resources/avatars`）。

## 4. Agent 侧词表联动（`apps/companion-service` + `plugins/harness-cortico` + `apps/desktop`）

- 在 `CompanionRuntime` / `POST /api/messages` / `DesktopCompanionBridge.sendMessage` 增加严格校验的可选字段 `avatarVocab?: AvatarPromptVocab`（`actions: string[]` ≤ 24 项，`expressions: string[]` ≤ 24 项，省略时行为与现有完全一致）。
- 在 `plugins/harness-cortico/src/harness.mjs` 的 `systemSegments` / `currentData`：仅当 `g.binding?.origin.kind === 'owner'` 且当前输入携带非空 `avatarVocab` 时，追加极简系统引导：
  - 说明回复给桌面伴侣时可适度使用 `【动作】`（可选词表）与 `<表情>`（可选词表）让桌宠演绎动作和表情，一次回复 0–2 处即可，不强行堆砌，不要编造词表外的标记。
- 当连接不支持该字段的旧远端服务时，桌宠客户端保持降级兼容（不因远端未知字段报错，或仅在服务支持/默认透传并在服务端兼容处理；本仓库两端同步升级，同时保证旧客户端不发该字段时服务端 100% 兼容）。

## 5. 渲染器与设置台设计（`apps/desktop/src/renderer/`）

- **`AvatarStage.tsx` + `SpriteAvatar.tsx`**：
  - 按当前选中 `AvatarPackDescriptor` 路由：`'sprite'` 走 `SpriteAvatar`，`'svg'` 走现有 `PetAvatar`（零破坏）；
  - `SpriteAvatar` 用轻量 `requestAnimationFrame` 循环推进雪碧图帧索引 + 弹簧物理（二阶弹簧阻尼方程：受 `snapshot.velocityX` 驱动拎起倾斜角，松手触发落地 squash 衰减，待机叠加柔和正弦呼吸，走动时按 `facing !== defaultFacing` 水平镜像）；`reducedMotion` 开启时停用弹性/呼吸微动并降为静态首帧；
  - **动态命中区**：`hit-regions.ts` 新增 `avatarHitZones(rect, pack)` 返回 `{ head: HitShape[]; body: HitShape[]; all: HitShape[] }`，按按下坐标判断点击落在 `head`（摸头 `pat`）还是 `body`（戳 `poke` + `blush`），并把 `all` 交给 `HoverTracker` 实现透明边缘精确穿透！
  - **剧本播放器**：`avatar-script-player.ts` 在收到新助手回复时按 `parseAvatarScript(text, pack.manifest.vocab)` 播放阻塞动作与内联表情，驱动气泡只显示 `plainText`；同时在设置台对话页与 `SharedSpeech` TTS 播报前调用 `stripAvatarScriptTags()`，确保不出现裸标签、不朗读标签。
  - **自主闲逛控制器 (`roam-controller.ts`)**：`roam === 'calm'`（间隔 18–35s）或 `'free'`（间隔 8–18s），仅在 `state === 'idle'`、未悬停、未拖拽、未开菜单、未展开输入框且 `!reducedMotion` 时随机挑近距水平目标调用 `walkTo`，交互一来立即 `stopWalk()`。
- **设置台「外观」页 (`appearance.tsx`)**：
  - 将「形态」分段控件升级为形象卡片网格（显示缩略预览图、名称、来源标签「内置/自定义」、简介），选中即时保存 `figure`；
  - 当选中内置 SVG（`minimal`/`round`）时显示原「配色」色块；当选中自定义/立绘 `sprite` 形象时隐藏不适用的 SVG 配色块，展示「导入形象目录」「导入 ZIP」「打开目录」「刷新」与自定义包删除按钮（内置不可删）及异常包校验提示；
  - 在「在桌面上怎么待着」卡片新增「自主走动」分段控制（`安静走动 calm` / `自由走动 free` / `原地待着 off`，默认 `calm`）。

## 6. 第一版「大肥鱼」(`dafeiyu`) 素材规范与生产管线

- **统一画布**：`320 × 320` px RGBA，脚底基线统一校准在 `y = 300`（`footBaselineY = 0.94`），人物主体高度约 `260px`（留顶部呆毛与头饰余量），保证 `idle`/`walk`/`talk`/`listen`/`think`/`expressions` 切换时零跳动！
- **素材清单（100% 锁定 `research/dafeiyu-turnaround.png` 设定）**：
  - `assets/idle.webp`（4 帧：睁眼微笑、微呼气、半眨眼、闭眼眨眼 + 尾巴轻摆）
  - `assets/walk.webp`（4 帧侧身朝左走路循环，高度还原三视图左侧视图）
  - `assets/grab.webp`（3 帧拎起悬空晃腿慌张挣扎）
  - `assets/talk.webp`（3 帧张嘴说话口型循环）
  - `assets/listen.webp`（2 帧专注侧耳倾听）
  - `assets/think.webp`（2 帧托腮歪头思考）
  - `assets/expressions/`：`happy.webp`、`blush.webp`、`surprised.webp`、`sad.webp`、`sleepy.webp`、`dizzy.webp`、`wink.webp`、`pat.webp`（8 组高频表情）
  - `preview.webp`（`256 × 256` 高清透明预览图）
- **自动化管线 `tools/avatar-pack/`**：
  - `process_avatar.py`：支持纯色绿幕/灰底智能抠图（HSV 阈值 + 边缘溢色抑制 + 连通域清理，绝不损伤白色蕾丝与蓝色发丝）、按最大轮廓自动等比缩放与脚底基线对齐、自动拼接横条 WebP 雪碧图、使用 `cv2.findContours` + `cv2.approxPolyDP` 自动从 `idle` 透明轮廓按头部/躯干分界线拟合 `head` 与 `body` 命中多边形、自动生成/更新 `avatar.json`；
  - `validate_avatar.py`：离线校验 `avatar.json` 结构、路径安全、帧宽整除、Alpha 通道与体积上限。
- **用户开发 Skill（`.agents/skills/pet-avatar-creator/`）**：
  - `SKILL.md`：端到端引导 AI 帮助用户从 1 张三视图/设定图产出完整 `avatar.pack@1` 形象包；
  - `references/schema.md`：`avatar.json` 完整字段说明与示例；
  - `references/prompts.md`：保持二次元角色一致性的绿幕生图分镜 Prompt 模板；
  - 文档 `docs/43-avatar-pack-guide.md`：面向用户与开发者的简明手册。

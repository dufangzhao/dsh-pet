# Technical Design: `avatar.pack@1` `puppet` Renderer (OpenBone WebGL2) & `dafeiyu` v3

## 1. Architecture Overview

延续 `avatar.pack@1` 单一形象包模型与 `AvatarStage` 单点分叉，不引入第二套资源存储或窗口机制：

```text
apps/desktop/assets/avatars/dafeiyu/
  ├── avatar.json          (renderer: "puppet", rig: { src: "rig.obonb", stateMachine: "pet" })
  ├── rig.obonb            (OpenBone binary: dual-view front+side, 1 atlas page, 3-layer SM + gaze sliders)
  └── preview.webp         (static preview card for Console)
        │
        ▼ (Main Process: AvatarRegistry, strict lstat/realpath/O_NOFOLLOW/sameFile)
  DESKTOP_AVATAR_IPC.readRig(id) ──► Result<Uint8Array> (structured clone, zero CSP loosening)
        │
        ▼ (Preload: frozen window.petAvatars.readRig)
  PuppetAvatar.tsx (WebGL2 @openbone/core/lite + @openbone/runtime + @openbone/render-webgl)
        ▲
        ├─ window.pet.onSnapshot (state, dragging, velocityX/Y, locomotion, facing)
        ├─ window.pet.onGaze     (throttled 30Hz normalized full-screen gaze vector [-1..1])
        └─ App.tsx               (expression, action, hovered, onLand, onShake, reducedMotion, frameRate)
```

## 2. Contract & Security Boundaries

### 2.1 `packages/contracts/src/avatar-pack.ts` & `validation/avatar-pack.ts`
- 新增 `AvatarRigSpec`:
  ```ts
  export interface AvatarRigSpec {
    src: string;
    stateMachine: string;
  }
  ```
- `AvatarPackManifest` 新增可选 `rig?: AvatarRigSpec`：
  - Schema: `rig` 为对象 `{ src: rigPath, stateMachine: text(64) }`，其中 `rigPath` 匹配 `/\.(?:obone|obonb)$/` 且通过 `isAvatarRelativePath`。
  - 语义校验：
    - `manifest.renderer === 'puppet'` → 必须存在 `manifest.rig`；
    - `manifest.renderer !== 'puppet'` → 禁止存在 `manifest.rig`；
    - `manifest.renderer === 'sprite'` → 保持必须存在 `manifest.states.idle`。
- `avatarAssetPaths(manifest)` 包含 `manifest.rig.src`（若存在）。
- `DESKTOP_AVATAR_IPC` 新增 `readRig: 'avatar:desktop:v1:readRig'`；`DesktopAvatarBridge` 新增 `readRig(id: string): Promise<Result<Uint8Array>>`。

### 2.2 Main Process (`avatar-registry.ts`, `avatar-zip.ts`, `avatar-request.ts`, `main/index.ts`)
- **文件体积上限**：
  - `AVATAR_FILE_LIMIT = 2 * 1024 * 1024`（图片维持 2 MB）；
  - `AVATAR_RIG_FILE_LIMIT = 8 * 1024 * 1024`（`.obone` / `.obonb` 上限 8 MB，总包上限仍为 `AVATAR_PACK_LIMIT = 16 * 1024 * 1024`）；
  - `avatarZipFiles` 与 `collectFiles` 根据扩展名（`.obone`/`.obonb` vs 其他）采用对应单文件上限，防止恶意大图片绕过。
- **Rig 文件加载校验（`loadPack`）**：
  - `.obonb`：校验字节长度 ≥ 6、魔数 `0x4f 0x42 0x4e 0x42` (`OBNB`)、格式版本 `bytes[4] <= 1`；
  - `.obone`：校验 UTF-8 JSON 对象且包含 `skeleton` 与 `stateMachines` 数组；
  - 跳过图片宽高校验（rig 不是光栅图），但同样注册进 `routes` 供 `readRig` 按 `sameFile` 安全读取。
- **`AvatarRegistry.readRig(id)`**：
  - 仅接受合法 `isAvatarId(id)` 且存在于当前目录中的 `puppet` 包；
  - 沿用 `readFile(file.absolute, AVATAR_RIG_FILE_LIMIT, file.stats)` + 二次 `sameFile` 对账，返回 `Uint8Array`；
  - `handleAvatarRequest` 允许 `role === 'pet' || role === 'console'` 调用 `readRig`（与 `list`/`refresh` 相同共享权限），参数长度严格为 1 且校验 `isAvatarId`。
- **CSP 零退化**：
  - 渲染器无需 `fetch('pet-avatar://...')`，继续保持 `supportFetchAPI: false` 与 `connect-src 'none'`；
  - OpenBone 解码后的图集以 `data:image/png;base64,...` / `data:image/webp;base64,...` 喂给 `HTMLImageElement`，原生符合既有 `img-src 'self' data: pet-avatar:`。

### 2.3 Full-Screen Gaze IPC (`packages/contracts/src/pet-prototype.ts`, `pet-window.ts`, `ipc-request.ts`, `preload/index.ts`)
- 新增类型与频道：
  - `export interface PetGazeVector { readonly x: number; readonly y: number; }`（归一化 `[-1, 1]`，向右为 `+x`，向上为 `+y`）；
  - `PET_IPC.gaze = 'pet:prototype:gaze'`；
  - `PetPrototypeBridge.onGaze?(listener: (gaze: PetGazeVector | null) => void): () => void`。
- **绝不改变 `onCursor` 语义**：`onCursor` 继续只在鼠标落入 `380×420` 窗口内时上报窗口局部坐标，离开即报 `null`，保障既有点击穿透测试与行为零回归。
- **主进程 `pet-window.ts` 视线采样**：
  - 独立低开销定时器 `gazePoll`（`gazePollMs = 33`，~30Hz），仅在窗口可见、`!dragging`、`!reducedMotion`、`options.onGaze` 存在时运行；
  - 读取 `electron.screen.getCursorScreenPoint()` 与当前窗口 `bounds`，以角色脸部中心 `(bounds.x + bounds.width * 0.5, bounds.y + bounds.height * 0.55)` 为原点，换算 `x = clamp(dx / 360, -1, 1)`、`y = clamp(-dy / 260, -1, 1)`，量化到 `0.02` 步进；值未变化时不发送 IPC（鼠标静止时零 IPC 负载）；
  - 当 `dragging`、`reducedMotion`、`hide` 或 `closed` 时停止采样并发送 `null` 回中。

### 2.4 Taskbar Ground Alignment & Portable Packaging
- `apps/desktop/src/main/windows/pet-foot-inset.ts`：`pack?.renderer !== 'sprite' && pack?.renderer !== 'puppet'` 才回退 `0.06`；`puppet` 与 `sprite` 一样按 `pack.anchors.footBaselineY` 计算任务栏贴地缩进。
- `apps/desktop/package-portable.mjs`：资源白名单正则扩展为 `/^apps\/desktop\/assets\/avatars\/.+\.(?:webp|png|obone|obonb)$/`。
- `apps/desktop/build.mjs`：为 `pet` 与 `console` 的 Vite 配置增加 `resolve.alias: { '@openbone/core': '@openbone/core/lite' }`，裁掉编辑器专用的 `zod`（节省 ~450 KB）。

## 3. OpenBone v3 State Machine & Expression Architecture (`dafeiyu`)

### 3.1 3-Layer State Machine (`pet`)
1. **Layer 1: `body`（姿势 / 视角 / 动作）**
   - 输入 `state`（string）：
     - `idle`（稳站双脚零晃动）
     - `walk_l` / `walk_r`（真实侧视双腿双臂走动）
     - 6 条水平压缩转身过渡：`turn_f2sl` / `turn_f2sr` / `turn_sl2f` / `turn_sr2f` / `turn_sl2sr` / `turn_sr2sl`（`onComplete` 自动切入目标状态）
     - `grab`（双手抬平交错微摆、双腿轻幅悬摆、尾巴轻挣扎）
     - `fall`（下落悬空）
     - `land`（`0.56s` 非循环膝盖缓冲 → `onComplete: "idle"`）
     - `listening`（双脚稳站 + 微微倾头倾听）
     - `thinking`（双脚稳站 + 轻歪头思考）
     - `replying`（双脚稳站 + 轻幅应答点头）
     - `error`（双脚稳站 + 轻幅慌张微颤）
     - 动作一次性态（`onComplete: "idle"`）：`act_wave`、`act_nod`、`act_shake`、`act_jump`、`act_bounce`、`act_spin`、`act_pat`
   - **彻底移除旧版蹦跳大摆耳的 `happy` body 状态**。
2. **Layer 2: `expression`（面部表情覆盖层，与 `body` 正交！）**
   - 输入 `expression`（string）：
     - `side_off`：当 `body` 处于侧视走动/转身（输入 `view == "side"`）时激活，隐藏全部正面表情覆层，防止正面五官穿透到侧面！
     - `neutral`（平静）、`happy`（安静微笑 `◡ ◡` + 柔腮红）、`blush`（高亮斜线腮红 + 害羞嘴）、`surprised`（微抬眉 + 珊瑚粉 `o` 嘴）、`thinking`（斜看 + 思考眉 + 小抿嘴）、`sad`（垂眉 + 泪光 + 下撇嘴）、`sleepy`（半闭眼皮 + 小哈欠嘴）、`dizzy`（蚊香圈圈眼 `@ @` + 波浪嘴 `〰`）、`wink`（单眼眨眼弧 + 俏皮笑）、`pat`（惬意闭眼 + 暖粉腮红）、`grab`（`><` 眯眼 + 细密波浪嘴 `〰`）、`fall`（无描边珊瑚粉 `o` 嘴 + 抬眉）、`land`（无描边珊瑚粉 `o` 嘴）、`error`（蓝汗滴 + 担忧眉 + 忧虑小嘴）、`talk`（`replying` 时柔和开合口型）。
   - Layer 2 的表情键仅控制表情相关 slot（睁眼隐藏/替换、嘴型、腮红、眼皮、汗滴、泪光）及眉眼微调，不破坏 `body` 的四肢与躯干运动。
3. **Layer 3: `blink`（自然眨眼层）**
   - 输入 `blinkOn`（boolean）：仅在睁眼表情（`neutral` / `blush` / `surprised` / `thinking` / `sad` / `fall` / `land` / `error` / `talk` 及侧视走动）时为 `true`，在特殊/闭眼表情（`grab`、`pat`、`happy`、`dizzy`、`sleepy`、`wink`）时为 `false`（切至 `blink_paused`），杜绝眨眼压扁 `><` 或 `@ @`！
4. **Additive Sliders（2.5D 视线跟踪）**
   - `gaze_x_slider` (`gazeX`: `-1..1`)、`gaze_y_slider` (`gazeY`: `-1..1`)，在非正面或 `dizzy`/`sleepy`/`grab` 时由控制器自动归零（平滑回中）。

### 3.2 Pure Controller Mapping (`apps/desktop/src/renderer/pet/puppet-avatar-controller.ts`)
将全部桌宠输入收敛为可纯单测的确定性决策函数 `resolvePuppetInputs(frame)`：
- **Body 状态优先级**：
  1. `dragging` → `'grab'`
  2. `locomotion === 'falling'` → `'fall'`
  3. 刚触地（`landingActive` 或 `action.id === 'land'`）→ `'land'`
  4. `locomotion === 'walking'` → `facing === 'left' ? 'walk_l' : 'walk_r'`
  5. 正在播放动作（`wave`/`nod`/`shake`/`jump`/`bounce`/`spin`/`pat`）→ 对应 `act_*`
  6. 桌宠状态 `listening` / `thinking` / `replying` / `error` → 对应同名态
  7. 默认 → `'idle'`
- **Expression 优先级**（与现有 `SpriteAvatar` 语义严格一致，并扩展至 `puppet`）：
  1. 处于侧视走动（`walk_l`/`walk_r`）→ `'side_off'`
  2. `expression === 'dizzy'` → `'dizzy'`（拎着晃晕立即覆盖 `grab` 表情！）
  3. `dragging` → `'grab'`
  4. `locomotion === 'falling'` → `'fall'`
  5. `landingActive` / `action.id === 'land'` → `'land'`
  6. `expression !== 'neutral'` → 直接透传该表情（`happy`/`blush`/`surprised`/`thinking`/`sad`/`sleepy`/`wink`/`pat`）
  7. `state === 'error'` → `'error'`；`state === 'thinking'` → `'thinking'`；`state === 'replying'` → `'talk'`
  8. 默认 → `'neutral'`
- **物理叠加**：
  - 拎起时沿用 `stepSwing` 对外层容器施以轻微物理倾角（上限减半以免与骨骼自身摆动过叠加），触地不再重复做整框 CSS 压扁（由骨骼原生 `land` 膝盖缓冲承担，视觉更真实）；
  - 悬停时保留轻柔 `hoverBounce` 微弹；
  - `reducedMotion` 开启时停止 rAF、将骨架定格于 `idle` 首帧（`gaze = 0`）；
  - 严格遵守 `avatarFrameGap`（待机自动 30 FPS 省电、互动/锁定按 `60`/`120`/`144`/`unlimited`）。

## 4. Compatibility, Fallback & Rollback

- **WebGL2 不可用或加载中**：`PuppetAvatar` 渲染同尺寸容器与 `previewUrl` 占位，不白屏、不抛未捕获异常，保持 `data-testid="pet-avatar"`、`data-renderer="puppet"` 与可访问性按钮属性。
- **既有 `sprite` / `svg` 包**：`AvatarStage` 保留 `isSpriteRenderable` 与 `PetAvatar` 回退路径；`avatarMirrored` 对 `puppet` 返回 `false`（正面命中区由原方向定义，无镜像反转）。
- **回滚点**：所有改动以模块拆包提交；如需回退内置 `dafeiyu`，仅需还原 `apps/desktop/assets/avatars/dafeiyu/` 即可退回雪碧图，不影响 `puppet` 渲染器能力。

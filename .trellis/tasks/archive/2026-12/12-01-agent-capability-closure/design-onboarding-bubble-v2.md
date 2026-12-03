# 首次引导气泡与全端下拉控件 Redesign 视觉与交互设计规范（v2）

> 归属任务：`.trellis/tasks/12-01-agent-capability-closure/`
> 适用范围：桌宠首次引导 4 步气泡（Steps 1/4–4/4）、桌宠透明窗口几何与动效、`CustomSelect` / `CustomComboBox` 自定义选择器及设置台 / `@pet/text-client` 同步改造。
> 设计目标：把首次引导从“廉价、拥挤、五颗雷同大药丸 + 原生 Windows 弹窗”的半成品表单，重塑为克制、温润、高完成度的旗舰级桌面伴侣引导体验，并在全应用消除原生 `<select>` 与 `<datalist>` 割裂感。

---

## 0. 两轮设计方向与自我批判（Two-Pass Design Direction）

### 0.1 现状 3 张截图与源码根因诊断

逐帧核对用户提供的 3 张现状截图与真实源码，问题并非“表面配色不好看”，而是**几何预算、控件层级、伴侣语音与原生下拉**四重结构性缺陷叠加：

| 现象（来自现状截图） | 源码精确根因 | 造成的体验损伤 |
| --- | --- | --- |
| **图 1（第 2/4 步 · Magpie）**：`文本模型` 下拉框莫名缩在左半边，右侧留出一大块死白；上方完全没有桌宠说话，冷冰冰直接抛表单 | `MagpieModelPicker.tsx:321` 写了孤儿内联样式 `gridTemplateColumns: 'max-content minmax(0, 1fr)'` 且内部只有一个 `<label>` 子元素，把 `<select>` 锁死在 `max-content`；`App.tsx:2199` 与 `FirstRunModelStep.tsx:74` 在 `magpie` 路由下未渲染任何引导口吻 | 布局歪斜、伴侣对话感突然断裂、视觉极度廉价 |
| **图 1**：下方 5 颗完全一模一样的巨型椭圆白底按钮分两行堆砌（`重新获取模型` `测试连接` `继续` / `返回重选` `手动配置供应商`） | `pet.css:1528-1552` 对所有 `.pet-bubble__submit` 一刀切 `border-radius: 999px; background: transparent; min-height: 36px`，禁用态用 `opacity: 0.6` | 主次完全消失，看不出哪一步该先点、哪一步是最终 CTA；视觉像粗糙标签云 |
| **图 2（模型下拉展开）**：弹出丑陋的 Windows Win32 原生下拉框，尖角灰边、老式 `#0078D7` 高亮、厚重滚动条直接冲出气泡挡住标题；且 `DeepSeek V4.1 Flash` / `Gemini 3.8 Flash` / `GPT-6.2 Sol` / `GPT-6.2 Astra` **全部重复出现两次** | `MagpieModelPicker.tsx:327-343` 使用裸 `<select>`，且 `<option>` 只渲染 `{label || id}` 隐藏了唯一路由 `id`；设置台另存 `appearance: base-select`、`voice-settings.tsx` 用裸 `<select>`、`VoiceSetupStep.tsx` 用裸 `<datalist>`（全应用 4 套割裂实现） | 视觉风格瞬间出戏；同名模型完全无法区分究竟指向哪条渠道/模型 ID |
| **图 3（第 3/4 步 · 工作区）**：`使用默认工作\n区` 把最后一个“区”字挤成孤行；`默认目录：workspace` 隐藏了真实磁盘路径；正文静态整段拍出 | `pet-window.ts:96` 窗口仅 `380×420`；`pet.css:871,1334,2574` 气泡上限 `300px` 减去 `32px` 右留白 + `14px` 左留白 + `13px` 子步骤缩进 = **仅剩 `237px` 内宽**；`FirstRunWorkspaceStep.tsx:226` 用 `basenameOf(defaultWorkspacePath)` 截断了完整路径；`App.tsx:2199` 未给首次引导传 `reveal` | 按钮断行极其粗糙；用户授权前根本不知道“默认目录”在硬盘哪里；静态文本墙缺乏桌宠说话的呼吸感 |
| **隐藏源码缺陷**：通过态状态盒竟被染成警告棕黄色；已确认路径用了 `direction: rtl` | `pet.css:2616-2620` 将 `.pet-bubble__status-box[data-tone='ok']` 错配为 `--pet-warn-*`；`pet.css:2648` 对 Windows 路径使用 `direction: rtl` 会造成 `C:\...` 盘符与冒号视觉错位 | 成功态配色失真；长路径视觉可读性受损 |

---

### 0.2 Pass 1：初版构想（Porcelain Studio Bubble）

- **色彩基调**：纯白卡片 `#FFFFFF`、深石板墨色 `#181F29`、冷灰次字 `#5A6577`、纯黑主按钮 `#151717`、钴蓝焦点 `#3B63D6`、松绿通过 `#136544`、暖橙报错 `#B23C09`。
- **排版**：全本地无衬线系统字体 + 等宽路径/模型 ID，字号 `12px–13px`。
- **版式**：取消传统黑框气泡，改为完全无描边、靠柔和阴影悬浮的纯白极简圆角卡片；顶部用 `01 / 02 / 03 / 04` 圆点编号步骤条；每个子区块（状态、路径、语音开关）各自包成独立阴影小卡片。
- **原则**：把设置台的 `minimal-ui` 极简白卡直接搬到桌宠头顶。

---

### 0.3 自我批判与 Pass 2 修正（Cliché Check & Revision）

对照 `frontend-design` 反套路清单与 `dsh-pet` 透明桌面窗口的真实物理环境，对 Pass 1 逐条淘汰：

1. **淘汰“无描边纯阴影 SaaS 浮卡”**
   - *批判*：桌宠透明窗口直接漂浮在用户的浏览器、白底 IDE、浅灰文档或纯黑终端之上。无描边白卡贴在白底编辑器上会彻底融化边界，也会割裂桌宠绘本线条角色的视觉锚定；而现行 `2px solid #303947` + `box-shadow: none` 又像未完工的线框草图。
   - *Pass 2 修正（Crafted Ink-Rim Desktop Instrument）*：采用 **`1.5px` 精炼墨岩描边**（浅色 `#2B3442` / 深色 `#8D9BB0`）+ **克制的微环境投影**（仅在 `.pet-bubble-wrap` 预留 `8px` 阴影安全垫内扩散，绝不被窗口边裁切），底部保留精巧小尾巴（`12×12px`、与外框同 `1.5px` 描边）。在纯白和纯黑桌面上都能一眼立住，兼具桌面伴侣的亲和力与工具级精度。
2. **淘汰“卡片套卡片”的 SaaS-Card-Kit 堆砌**
   - *批判*：在 `360px` 宽的气泡里给每个区块加独立阴影卡片，只会制造视觉噪音和空间内耗。
   - *Pass 2 修正*：严格建立 **4 级平面材质层级**：
     - **L0 气泡画布**：`--pet-onboard-surface`（`#FFFFFF` / `#161B22`）
     - **L1 内嵌静默槽（Well）**：无阴影微陷底色 `--pet-onboard-well`（`#F4F6F9` / `#1E2530`），用于完整默认路径展示、语音折叠卡片与次级信息槽
     - **L2 交互控件面**：清晰 `1px` 边框 `--pet-onboard-line` + **`10px` 统一圆角**（与设置台 `--radius-field: 10px` 严格对齐），用于输入框、自定义下拉触发器、次按钮
     - **L3 唯一主操作（Primary CTA）**：每屏最多一颗实心墨色按钮（`#151717` / `#F0F3F7`），彻底废除巨型 `999px` 椭圆按钮（胶囊形只留给微型状态徽标与开关轨道）。
3. **淘汰“模板化数字徽标 `01 / 02` 与装饰眉标”**
   - *批判*：圆圈数字步骤条在窄气泡里极占垂直空间且像通用营销模板。
   - *Pass 2 修正*：保留 `第 X/4 步 · 标题`（`data-testid="first-run-step-label"`，等宽数字 `tabular-nums`），紧贴其下方铺一条 **`3px` 高的 4 段微细进度轨（Progress Rail）**，右侧同行自然承接 `×` 收起按钮，整块头部仅占 `32px` 高度，彻底解放右侧 `32px` 死白列。
4. **把唯一的视觉记忆点留给“活着的伴侣对话节奏”**
   - *Pass 2 修正*：不堆砌花哨装饰，克制到底，把工艺集中在一处——**有呼吸感的伴侣声点 + 防抖动逐字打字机揭示 + 原地无缝展开的抽屉选择器 + 测试通过时一笔勾勒的松绿对勾**。

---

### 0.4 最终设计令牌与 WCAG 2.2 AA 实测对比度表

> **硬性红线（兼容 `pet.a11y.test.ts`）**：
> 1. **不得改动** `pet.css` 顶层 `:root` 中已由 `pet.a11y.test.ts` 直接读取复算的既有基础令牌（`--pet-ink`、`--pet-ink-soft`、`--pet-ink-muted`、`--pet-surface`、`--pet-surface-strong`、`--pet-accent`、`--pet-accent-wash`、`--pet-error`、`--pet-error-soft`、`--pet-error-line`、`--pet-control-line`、`--pet-focus`）。
> 2. 新增及细化的引导/弹窗语义令牌定义在 `.pet-root`（浅色）与 `.pet-root[data-appearance='dark']`（深色），并在 `@media (forced-colors: active)` 中完整映射到系统色（`color:` 仅允许 `CanvasText | GrayText | Highlight | Canvas`）。
> 3. **严禁使用 `opacity` 表达禁用态**——所有禁用控件使用专属实色令牌（底色、文字、边框均独立达标）。

#### 核心调色板（6 个命名主色）

| 角色 | Light Hex | Dark Hex | 用途 |
| --- | --- | --- | --- |
| **Canvas**（画布） | `#FFFFFF` | `#161B22` | 气泡与弹出列表主表面 |
| **Well**（内嵌槽） | `#F4F6F9` | `#1E2530` | 路径展示槽、折叠语音卡、次级信息底 |
| **Ink**（主墨） | `#181F29` | `#EDF1F7` | 主正文、选项主标题、已选态文字 |
| **Action Ink**（主按钮墨） | `#151717` | `#F0F3F7` | 唯一 Primary CTA 实心底色（与设置台严格一致） |
| **Focus Cobalt**（交互蓝） | `#2563EB` | `#7DA8FF` | 焦点环、当前步骤段、呼吸声点、下拉激活边 |
| **Verified Pine**（验证绿） | `#136544` | `#7CE0B2` | 连接测试通过、工作区已绑定确认（修复旧版误用警告色 bug） |

#### 完整语义令牌与数学验证对比度（按 `contrast.ts` sRGB 公式逐项实测）

| CSS Token | Light 取值 | Dark 取值 | 对比基准与实测比值（门槛：文字 ≥ 4.5:1 / 非文本 ≥ 3.0:1） |
| --- | --- | --- | --- |
| `--pet-popover-surface` | `#FFFFFF` | `#161B22` | L0 气泡底面 |
| `--pet-popover-ink` | `#181F29` | `#EDF1F7` | Light on surface **16.58:1** / on well **15.31:1**；Dark on surface **15.26:1** / on well **13.60:1** |
| `--pet-popover-muted` | `#525E70` | `#9CA7B8` | Light on surface **6.58:1** / on well **6.07:1**；Dark on surface **7.11:1** / on well **6.34:1** |
| `--pet-popover-outline` | `#2B3442` | `#8D9BB0` | Light on white **12.56:1**；Dark on `#161B22` **6.14:1** / on `#000000` **7.45:1** |
| `--pet-popover-field` | `#FFFFFF` | `#0F141B` | 输入框与下拉触发器底面（Dark ink on field **16.31:1**） |
| `--pet-popover-line` | `#758294` | `#6F7D91` | 控件边界非文本：Light on surface **3.91:1** / on well **3.61:1**；Dark on surface **4.13:1** / on field **4.42:1** |
| `--pet-popover-focus` | `#2563EB` | `#7DA8FF` | 焦点环非文本：Light on surface **5.17:1** / on well **4.77:1**；Dark on surface **7.35:1** / on field **7.85:1** |
| `--pet-popover-button` | `#151717` | `#F0F3F7` | Primary CTA 实心底 |
| `--pet-popover-button-hover` | `#2A3038` | `#DCE3EC` | Primary Hover：Light **13.31:1**；Dark **13.92:1** |
| `--pet-popover-on-button` | `#FFFFFF` | `#151717` | Primary 文字：Light **18.00:1**；Dark **16.17:1** |
| `--pet-onboard-well` | `#F4F6F9` | `#1E2530` | L1 路径槽 / 语音折叠卡底面 |
| `--pet-onboard-hover` | `#EEF1F6` | `#262E3B` | 次按钮 / 选项 / 幽灵按钮悬停底（Ink 对比：Light **14.64:1** / Dark **12.06:1**） |
| `--pet-onboard-active-bg` | `#EAF0FD` | `#1E2C47` | 下拉选中项与推荐徽标浅底（Ink **14.51:1** / **12.30:1**；Muted **6.73:1** / **7.45:1**） |
| `--pet-onboard-active-ink` | `#1D4ED8` | `#9EC0FF` | 选中勾选标记 / 推荐微标文字（Light on active-bg **5.87:1**） |
| `--pet-onboard-divider` | `rgba(24, 31, 41, 0.10)` | `rgba(237, 241, 247, 0.11)` | 纯装饰分隔线（非控件边界） |
| `--pet-onboard-rail-track` | `#DCE1E9` | `#2B3442` | 进度轨未完成段（纯装饰，进度文本已显式标出 `X/4`） |
| `--pet-onboard-disabled-bg` | `#F1F3F6` | `#1C222C` | 禁用按钮 / 输入框底（不降 opacity） |
| `--pet-onboard-disabled-ink` | `#566171` | `#96A2B4` | 禁用文字 on disabled-bg：Light **5.65:1**；Dark **6.18:1** |
| `--pet-onboard-disabled-line` | `#788496` | `#6C788B` | 禁用边界 on disabled-bg：Light **3.41:1**；Dark **3.57:1** |
| `--pet-ok` | `#136544` | `#7CE0B2` | 成功文字 on ok-soft：Light **6.40:1**；Dark **9.65:1** |
| `--pet-ok-soft` | `#E9F7F0` | `#122920` | 成功状态槽底色 |
| `--pet-ok-line` | `#1E7F58` | `#3FA67A` | 成功边框 on ok-soft：Light **4.50:1**；Dark **5.09:1** |
| `--pet-error`（深色覆写） | 沿用 `:root` `#B23C09` | `#FFA07A` | 错误文字 on error-soft：Light **5.03:1**；Dark **8.47:1** |
| `--pet-error-soft`（深色覆写） | 沿用 `:root` `#FFE8DC` | `#2E1710` | 错误状态槽底色 |
| `--pet-error-line`（深色覆写） | 沿用 `:root` `#B8562A` | `#E07045` | 错误边框 on error-soft：Light **4.05:1**；Dark **5.27:1** |
| `--pet-onboard-shadow` | `0 10px 26px -8px rgba(15, 23, 42, 0.16), 0 2px 6px rgba(15, 23, 42, 0.08)` | `0 12px 28px -8px rgba(0, 0, 0, 0.52), 0 2px 8px rgba(0, 0, 0, 0.34)` | 气泡轻抬阴影（受限于 wrap 8px 内边距防裁切） |

#### 排版与圆角标尺（全本地零外链，全部可见字号 ≥ 12px）

- **正文字体栈**：沿用现有系统栈 `system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif`
- **等宽字体栈**：`--pet-font-mono: ui-monospace, 'Cascadia Mono', Consolas, 'Courier New', monospace`（专用于完整目录路径、模型 ID、URL 地址）
- **字号层级**：
  - 桌宠口吻正文（`.pet-speech__text`）：`var(--pet-bubble-font, 13px)`，`line-height: 1.55`，`font-weight: 400`
  - 选择卡主标题 / 主要按钮 / 下拉选中值：`13px`，`line-height: 1.35`，`font-weight: 600`（主按钮/卡标题）或 `500`（次按钮/触发器）
  - 步骤标头 / 字段标签 / 选项副标题（模型 ID）/ 路径代码 / 状态提示 / 幽灵页脚链接：`12px`（绝不低于 `12px`！），`line-height: 1.45`
- **圆角层级**：
  - 引导气泡外壳：`16px`
  - 输入框 / 自定义下拉 / 主次按钮 / 选择卡 / 语音卡：`10px`（与设置台 `--radius-field: 10px` 严格同源）
  - 下拉选项行 / 内部路径槽 / 幽灵按钮悬停底：`8px`
  - 进度轨段 / 状态徽标 / 开关轨道：`999px`

---

## 1. 窗口与气泡几何预算（Window & Bubble Geometry Budget）

### 1.1 透明窗口尺寸升级与零负作用证明

- **修改**：`apps/desktop/src/main/windows/pet-window.ts:96`
  - 旧值：`PET_WINDOW_DEFAULT_SIZE = { width: 380, height: 420 }`
  - 新值：**`PET_WINDOW_DEFAULT_SIZE = { width: 420, height: 540 }`**（DIP）
- **为什么完全不增加桌面压迫感**：
  - 桌宠窗口是 `transparent: true` 且通过 `hit-regions.ts` 精确控制 `setIgnoreMouseEvents(true, { forward: true })` 的穿透窗口。
  - 角色贴地尺寸（默认 `--pet-avatar-size: 152px` + `--pet-floor`）保持 **1 像素不变**，日常待命态气泡关闭时，新增的 `40px` 宽与 `120px` 高全部是**完全透明且鼠标穿透的空气**。
  - 仅在气泡弹出（尤其是首次引导 4 步及原地展开模型列表）时，才把这片上方透明 headroom 转化为从容呼吸空间。

### 1.2 空间回收与精确像素预算表

| 维度 | 旧版（`380×420`） | 新版默认（`420×540`） | 兼容老视口（`380×420`，Playwright/小屏） | 关键改动说明 |
| --- | --- | --- | --- | --- |
| `.pet-root__content` 左右边距 | `left: 18px; right: 18px`（可用 `344px`） | `left: 12px; right: 12px`（可用 **`396px`**） | 可用 **`356px`** | 回收 `12px` 水平死边 |
| `.pet-root__content` 最大高度 | `420 - 152 - 16 = 252px` | `540 - 152 - 16 =` **`372px`** | `252px`（保持可滚） | 垂直空间 **+120px (+48%)** |
| `.pet-bubble-wrap` 宽度（普通气泡） | `min(300px, 100%)` | 保持 `min(300px, 100%)` | `min(300px, 100%)` | 日常闲聊保持小巧气泡 |
| `.pet-bubble-wrap[data-onboarding='true']` | 同 `300px` | **`min(376px, 100%)`**，`padding: 6px 8px 14px` | `min(356px, 100%)` | 8px 两侧阴影垫 + 14px 尾巴与底影垫 |
| 引导气泡外框实际宽度 | `294px` | **`360px`** | **`340px`** | 描边从 `2px` 精炼至 `1.5px` |
| 引导气泡内边距 + 子区缩进 | `padding: 12px 32px 12px 14px` + 子区 `margin-left: 13px`（浪费 `59px`！） | 统一 **`padding: 12px 16px 14px`**，子区 `margin-left: 0` | 同左 | 彻底回收右侧 `32px` 关闭按钮死列与 `13px` 错位缩进 |
| **可用内容净宽（Inner Width）** | **`237px`** | **`325px`（+88px / +37%）** | **`305px`（+68px / +29%）** | Step 3 两颗等宽按钮各占 `158px`，绝不断行！ |

#### 垂直高度核算（验证不裁切 & 兼容 `380×420` 断言）

- **场景 A：新默认 `420×540` 下 Step 2 Magpie 下拉原地展开**
  - 头部（标头 + 进度轨 + 分隔线）：`34px`
  - 桌宠引导语（2 行打字机）：`40px`
  - 字段标签 + 触发器/刷新行：`58px`
  - 原地展开列表（含搜索栏 `30px` + 3 条双行模型 `138px`）：`174px`
  - 主次操作行（`测试连接` + `继续`）：`36px`
  - 幽灵页脚栏（`返回重选` / `手动配置供应商`）：`30px`
  - 上下内边距与间距：`~44px` → 总高 `~416px`；在 `.pet-root__content`（`max-height: 372px`）内轻轻滚动即可触达全部选项，且触发器与列表始终完整处于 `bubbleRef` 命中区内，绝不溢出窗口边。收起态总高仅 **`242px`**，一屏舒展呈现、零滚动条！
- **场景 B：老视口 `380×420` 下 Step 2 Magpie 收起态（满足 `magpie-first-use.fixture.mjs:486`）**
  - 在 `@media (max-height: 450px)` 下，引导气泡内边距与垂直间距轻微收紧（`padding: 10px 14px 12px; gap: 8px`），Step 2 收起含状态条总高 **`232px ≤ 252px`**，`继续` 按钮 **100% 完整落于视口内**（满足 `toBeInViewport({ ratio: 0.95 })`）。

### 1.3 集成头部与 4 段微进度轨（`.pet-onboard__header`）

彻底抛弃 `position: absolute` 悬浮关闭按钮造成的整列 `32px` 浪费，在引导态气泡顶部使用正常文档流的集成头部：

```text
╭──────────────────────────────────────────╮
│ 第 2/4 步 · 模型网关                  ×  │  ← flex row, height 24px, align-items: center
│ ━━━━━━━━  ━━━━━━━━  ────────  ────────   │  ← 4-col grid, 3px height, 4px gap, aria-hidden
├──────────────────────────────────────────┤  ← 1px solid var(--pet-onboard-divider)
│ ● 从本机 Magpie 选一个文本模型，...      │  ← PetSpeechLine（左对齐与头部零缩进对齐）
```

- `closable === false`（Step 1 `ask`）：右侧不渲染关闭按钮，左侧标头自然延展。
- 关闭按钮样式：沿用 `.pet-popover__close` 语义，但在 `.pet-onboard__header` 内设为 `position: static; margin-right: -4px`（不触发 `pet.a11y.test.ts` 对 `.pet-bubble*` 的 `position: absolute` 禁令）。
- 4 段进度轨段态：
  - `data-state="done"`（`index < current`）：实色 `var(--pet-popover-ink)`
  - `data-state="current"`（`index === current`）：活跃蓝 `var(--pet-popover-focus)`
  - `data-state="todo"`（`index > current`）：底轨 `var(--pet-onboard-rail-track)`
- 窄视口回退（`@media (max-width: 280px), (max-height: 380px)`）：
  - 保留现有 `--pet-avatar-size: 90px` 规则（`pet.a11y.test.ts:698` 硬性校验）。
  - 引导气泡 `padding: 10px 12px 12px`；双列按钮允许 `flex-wrap: wrap` 自动回行；**绝不隐藏 `.pet-bubble`，绝不把任何字号压到 `12px` 以下**。

---

## 2. 统一自定义下拉与组合输入架构（CustomSelect & CustomComboBox）

### 2.1 目标：全应用消灭原生 `<select>`、`appearance: base-select` 与 `<datalist>`

一套清晰的交互与视觉语言，按宿主窗口的物理约束分为两种承载形态（`surface`），零外部依赖、零样式污染：

| 维度 | `surface="bubble"`（桌宠透明窗口） | `surface="console"`（设置台桌面窗口） | `@pet/ui-kit` `<Select>`（独立 Web / `voice-settings.tsx`） |
| --- | --- | --- | --- |
| **所在文件** | `apps/desktop/src/renderer/shared/CustomSelect.tsx` | 同左（同一组件，切换 `surface`） | `packages/ui-kit/src/select.tsx`（纯 `--pk-*` 令牌，不依赖 desktop） |
| **展开方式** | **气泡内联抽屉（In-Bubble Drawer）**：在正常文档流中紧贴触发器下方展开 | **悬浮弹出层（Floating Popover）**：`position: fixed` + 智能向上翻转，挂载至 `trigger.closest('dialog') ?? document.body` | 同 `surface="console"`（关键：原生 `<dialog showModal()>` 处于 top-layer，必须挂载至最近 `dialog` 节点内才不会被遮罩盖住！） |
| **为什么这么设计** | 透明窗口边缘会物理裁切任何越界浮层，且脱离 `bubbleRef` 矩形会触发鼠标穿透；内联抽屉永远被气泡包裹且 100% 可点击 | 设置台页面宽敞，浮层不推挤下方表单布局；挂载到 `dialog ?? body` 避免被 `.card { overflow: hidden }` 或 `<dialog>` 裁切 | 维持 `@pet/text-client` 可独立在 Web 运行的架构边界；桌宠窗口永不引入 `@pet/ui-kit/theme.css` |
| **触发器高度与圆角** | `min-height: 36px`，`border-radius: 10px` | `min-height: 44px`（`MagpieModelPicker`）/ `50px`（替换 `controls.tsx` `.inputForm` 内 `<Select>`），`border-radius: 10px` | `min-height: 36px`，`border-radius: var(--pk-radius)`（或 `8px`），视觉细节与 `console` 完全同款 |
| **最大列表高度** | `max-height: 168px`（可滚，显示 ~3.5 个双行模型项或 4.5 个单行项） | `max-height: min(280px, availableSpace - 16px)` | `max-height: min(260px, availableSpace - 16px)` |
| **命中区同步** | 每次 `open` 状态变化及搜索过滤改变高度时触发 `onOpenChange(open)` → `onGeometryChange()` → `resyncHitShapes()` | 不需要透明命中区 | 不需要透明命中区 |

---

### 2.2 选项行解剖与“同名模型消歧”规范（直击图 2 痛点）

图 2 中 `DeepSeek V4.1 Flash`、`Gemini 3.8 Flash`、`GPT-6.2 Sol`、`GPT-6.2 Astra` 各出现两次，用户完全无法辨别。新版 `CustomSelectOption` 数据模型与渲染规则彻底根治此问题：

```ts
export interface CustomSelectOption {
  readonly value: string;
  readonly label: string;
  /** 次行说明（如 Magpie 模型的完整 id；与 label 相同且无重名时可省略）。 */
  readonly subtitle?: string;
  /** 轻装饰图形（如设置台 QQ 客户端品牌图标）。 */
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
}
```

#### 自动消歧规则（适用于 `MagpieModelPicker` 与所有目录选择器）

1. 统计当前选项集中每个 `label` 的出现次数 `labelCounts`。
2. 对每一项 `{ id, label }`：
   - 主标题：`displayLabel = label || id`。
   - 副标题 `subtitle`：只要 **`id !== displayLabel`** 或 **`labelCounts[displayLabel] > 1`**，就固定把完整 `id` 作为 `subtitle` 显示在第二行！
   - 触发器已选回显：主行显示 `displayLabel`；若 `labelCounts[displayLabel] > 1`（当前选中项属于重名组），在触发器右侧（箭头左侧）以克制等宽文字显示末尾差异段或将完整 `id` 紧贴显示在触发器下方 1 行轻等宽元数据条中（`title={id}` 悬停看全文），保证用户收起下拉后仍确知自己选的是哪一条渠道！
3. **双行选项 Anatomy**（全部字号 ≥ `12px`）：

```text
┌────────────────────────────────────────────────┐
│ 🔍 搜索模型名称或 ID…                           │  ← options.length > 6 时自动出现
├────────────────────────────────────────────────┤
│  DeepSeek V4.1 Flash                       ✓   │  ← 13px, weight 600 (选中), #181F29, 浅蓝选中底
│  deepseek/deepseek-v4.1-flash                  │  ← 12px mono, #465469, 单行省略 + full title
├────────────────────────────────────────────────┤
│  DeepSeek V4.1 Flash                           │  ← 13px, weight 500, #181F29
│  openrouter/deepseek-v4.1-flash                │  ← 12px mono, #525E70 — 一眼区分两条路线！
│                                                │
│  GPT-6.2 Sol                                   │
│  openai-direct/gpt-6.2-sol                     │
└────────────────────────────────────────────────┘
```

- **单行选项**（无 `subtitle`，如 `鉴权方式`、`音色`、`QQ 客户端`）：`min-height: 36px`（bubble）/ `40px`（console），单行垂直居中，`padding: 6px 10px`，右侧预留 `16px` 勾选位（选中时绘制锐利 `✓` SVG）。
- **双行选项**（含 `subtitle`）：`min-height: 46px`（bubble）/ `50px`（console），`padding: 7px 10px`，行距 `2px`。
- **禁用选项**（如 `voice-settings.tsx` 中 `selectable === false` 的不支持协议候选）：使用 `--pet-onboard-disabled-ink`（绝不用 `opacity`），`aria-disabled="true"`，`cursor: not-allowed`，键盘导航跳过或不可提交。

#### 搜索过滤阈值与空态

- 当 `searchable !== false && options.length > 6`（默认阈值 `searchThreshold = 6`）时，在列表顶部渲染紧凑搜索输入栏（`height: 30px` in bubble / `34px` in console，放大镜 SVG + 清空小叉）。
- 实时大小写不敏感匹配 `label` 与 `subtitle`（以及 `value`）。
- 无匹配结果时显示友好空态行：`没有匹配的选项`（`12px`，居中静音色，不崩塌列表结构）。

---

### 2.3 键盘导航与 WAI-ARIA 契约（全部 3 端严格一致）

| 属性 / 按键 | 规范要求 |
| --- | --- |
| **触发器元素** | `<button type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={listboxId} aria-activedescendant={open ? activeOptionId : undefined} aria-labelledby={labelId} data-value={value} data-testid={testId}>` |
| **列表容器** | `<div id={listboxId} role="listbox" aria-labelledby={labelId}>` |
| **每个选项** | `<div id={optId} role="option" aria-selected={selected} aria-disabled={opt.disabled || undefined} data-value={opt.value} data-active={highlighted ? 'true' : 'false'}>` |
| **闭合态按键** | `Enter` / `Space` / `ArrowDown` / `ArrowUp` → 展开列表，高亮当前已选项（无则首项可用项）；若含搜索栏则焦点平滑移入搜索框（搜索框同步携带 `aria-controls` + `aria-activedescendant`）。 |
| **展开态按键** | `ArrowDown` / `ArrowUp`：移动高亮（跳过 `disabled` 并自动 `scrollIntoView({ block: 'nearest' })`）；`Home` / `End`：跳首/尾可用项；`Enter`：选中当前高亮项、关闭列表、焦点回落触发器；`Space`：非搜索框输入态等同 `Enter`；`Tab`：关闭列表让浏览器正常移焦。 |
| **`Escape` 防误关气泡** | 列表展开时按 `Escape`：**必须 `event.stopPropagation(); event.preventDefault();`**，仅关闭下拉列表并将焦点归还触发器，**绝不冒泡触发 `PetBubble` 的整体收起！** |
| **外部点击关闭** | 监听 `pointerdown`（capture 或 document），点在触发器与列表外部时关闭；展开态不抢走气泡内其他按钮的点击响应。 |

---

### 2.4 Step 4 可编辑组合输入：`CustomComboBox`（替代原生 `<datalist>`）

`VoiceSetupStep.tsx` 的 `VoiceModelField` 有硬约束（见 `pet.test.tsx:1361`）：目录常常为空，用户必须能直接手填完整模型 ID（`<input type="text" maxLength={128} data-testid="voice-model-asr|tts">`）。

- **设计**：用共享样式的轻量 **`PetModelComboBox`**（位于 `apps/desktop/src/renderer/pet/VoiceSetupStep.tsx` 或 `shared/CustomComboBox.tsx`，严禁在 `VoiceModelField` 内引入 `voice-setup.test.ts` 未 mock 的 hooks，只使用 `useState`/`useEffect`/`useRef`/`useId`！）。
- **结构**：
  - 外壳 `.cs-combo`（`1px solid var(--pet-popover-line)`，`border-radius: 10px`，`min-height: 36px`，焦点态整框亮出 `2px solid var(--pet-popover-focus)`）：
    - 左侧 `<input type="text" maxLength={128} data-testid={`voice-model-${kind}`} role="combobox" aria-autocomplete="list" aria-expanded={open} ... />`（无内边框，直填完整模型 ID）。
    - 右侧：仅当 `options.length > 0` 时显示 `28×28px` 展开小箭头按钮（`aria-label="展开候选模型"`），点击或输入框获焦按 `ArrowDown` 时在气泡内联展开 `.cs-drawer` 候选列表（按当前输入值前缀/子串过滤，显示候选 `label` + 等宽 `modelRef`，选中即调用 `onChange(modelRef)` 并收起），同时触发 `onGeometryChange?.()` 同步透明命中区！
    - 彻底移除 `<datalist>` 标签，杜绝 Windows 原生丑陋灰白建议条。

---

### 2.5 四大落点全端同步清单

| # | 文件与调用面 | 改造方式 | 同步后覆盖的页面/弹窗 |
| --- | --- | --- | --- |
| **1** | `apps/desktop/src/renderer/shared/MagpieModelPicker.tsx` | 裸 `<select>` → `<CustomSelect surface={onboarding ? 'bubble' : 'console'} searchable onOpenChange={onGeometryChange} />`；移除坏掉的 `max-content` 内联 grid；刷新按钮升级为同行 `36×36` 图标按钮（`aria-label="重新获取模型"`） | ① 桌宠首次引导 Step 2（Magpie）<br>② 设置台 → 模型网关（`pages/start.tsx:582`） |
| **2** | `apps/desktop/src/renderer/console/minimal-ui/controls.tsx` `<Select>` & `foundation.css` | 将 `<Select>` 内部实现替换为 `<CustomSelect surface="console" />`，移除 `foundation.css:1040-1120` 脆弱的 `@supports (appearance: base-select)` 规则；向下兼容 `SelectOption`（支持 `icon`、`subtitle`、`disabled`）及调用方 `onChange` / 新增 `onValueChange` | ③ 设置台 → 语音输出（`shared-speech-settings.tsx`：鉴权方式、音色；并顺手移除其冗余 `<datalist>`）<br>④ 设置台 → 插件配置表单（`config-form.tsx` 所有枚举下拉）<br>⑤ 设置台 → QQ 接入（`qq-host-entry.tsx`：QQ 客户端） |
| **3** | `packages/ui-kit/src/select.tsx` + `components.css` → `plugins/text-client/src/client/voice-settings.tsx` | 在 `@pet/ui-kit` 新增同款轻量 `<Select>`（支持 `<dialog>` top-layer 安全弹出与自动翻转），替换 `voice-settings.tsx` 中的 4 处裸 `<select>`（结束方式、转写提供者、从目录选择、鉴权方式） | ⑥ 设置台 → 语音输入 → 设置弹窗（`VoiceSettings` dialog）<br>⑦ 独立 Web 版 `text-client` 语音设置 |
| **4** | `apps/desktop/src/renderer/pet/VoiceSetupStep.tsx` (`VoiceModelField`) | 裸 `<datalist>` → 气泡内联 `PetModelComboBox`（保留 `<input type="text" maxLength={128}>` 手填能力 + 内联候选抽屉 + `onGeometryChange`） | ⑧ 桌宠首次引导 Step 4（ASR / TTS 语音模型选择） |

---

## 3. 逐字打字机揭示与动效体系（Typewriter Reveal & Motion Identity）

### 3.1 统一伴侣逐字说话组件：`PetSpeechLine`

为彻底解决“首次引导文字静态整段拍出、Step 2 Magpie 甚至没有引导语”的割裂感，抽取独立轻量组件 `apps/desktop/src/renderer/pet/PetSpeechLine.tsx`（由 `PetBubble`、`FirstRunModelStep`、`FirstRunWorkspaceStep` 共用）：

#### 核心机制与防抖动工艺

1. **复用真实字素时钟**：直接调用既有 `useRevealedText(text, reveal && !reducedMotion, speed, active)`（底层 `BubbleTextReveal` 基于 `Intl.Segmenter('zh', { granularity: 'grapheme' })`，常规字 `50ms`、逗号停顿 `180ms`、句末停顿 `320ms`，按 `100 / speed` 严格响应用户在设置台调好的 `bubbleSpeed` 与 `reducedMotion`）。
2. **零跳动隐形占位叠层（Ghost Sizer Grid）**：
   - 问题：两行中文从第 1 个字打到第 2 行时，普通流式排版会令下方的输入框和按钮突然下跳 `20px`，导致手快用户误点，并迫使透明窗口反复重算命中区。
   - 解法：`.pet-speech__stage` 使用单格 CSS Grid（`display: grid`），在同一 `grid-area: 1 / 1` 重叠两层：
     - 底层占位层：`<span className="pet-speech__sizer" aria-hidden="true">{text}</span>`（`color: transparent; user-select: none; pointer-events: none;` — **不用 `visibility: hidden` 也不触发任何隐藏检测**），第 0 帧即精准撑开最终文本高度！
     - 顶层可视层：`<span className="pet-speech__live" role="status" aria-live="polite" aria-atomic="true" aria-busy={typing} aria-label={text}><span aria-hidden="true">{shown}{typing ? <span className="pet-speech__caret" /> : null}</span></span>`。
3. **非阻塞交互与 SSR 安全**：
   - **绝不在打字期间禁用按钮或输入框**；熟手可以直接操作，新用户则自然跟随阅读节奏。
   - `PetSpeechLine` 的 `reveal` prop 默认为 `false`（在独立单元测试 `renderToStaticMarkup` 中直接同步输出完整文案，零回归风险）；`App.tsx` 渲染所有首次引导气泡及子步骤时统一传入 `reveal={!reducedMotion}` 与 `speed={profile?.bubbleSpeed ?? PET_PREFERENCE_DEFAULTS.bubbleSpeed}`！
   - 任何时候 `text` 切换到新步骤或新子路由（如 `choose → magpie → manual` 或 `pick → confirmed`），`BubbleTextReveal.update` 自动检测到前缀不再匹配，立即从头重新流畅揭示新句子。

#### 全 4 步逐字揭示覆盖矩阵

| 步骤 / 路由 | 揭示载体 | 说话内容来源 | 打字期间控制区行为 |
| --- | --- | --- | --- |
| Step 1 (`ask` / `local` 启动·连接·就绪·失败 / `remote` 表单·连接·就绪·失败) | `PetBubble` 内置 `PetSpeechLine`（`App.tsx` 补传 `reveal={!reducedMotion}` + `speed`） | `shownPrompt.text` | 立即交互；步骤切换时控制区 `80ms` 轻落入 |
| Step 2 (`choose` 本地/远端) | `FirstRunModelStep` 顶部 `PetSpeechLine` | `PET_COPY.firstRunModelIntro` | 立即交互 |
| Step 2 (`magpie`) | `FirstRunModelStep` 顶部 `PetSpeechLine`（**新增**） | `PET_COPY.firstRunModelMagpiePrompt`：`从本机 Magpie 选一个文本模型，测试通过就可以开始聊了。` | 立即交互；目录加载与打字并行不互相阻塞 |
| Step 2 (`manual`) | `FirstRunModelStep` 顶部 `PetSpeechLine` | `PET_COPY.firstRunModelWaitTitle` | 立即交互 |
| Step 3 (`pick` / `confirmed` / `remote`) | `FirstRunWorkspaceStep` 顶部 `PetSpeechLine` | `firstRunWorkspaceIntro` / `firstRunWorkspaceConfirmed` / `firstRunWorkspaceRemoteManaged(...)` | 立即交互；路径槽与按钮零抖动 |
| Step 4 (`voice`) | `PetBubble` 内置 `PetSpeechLine` | `PET_COPY.firstRunVoiceAsk` | 立即交互 |

---

### 3.2 动效人格与品牌动效常量（遵循 `motion-design` 规范）

- **选定人格**：**Refined Companion（精准克制 × 温润纸感）** —— 面向开发者与桌面重度用户的日常智能伙伴，拒绝卡通弹跳（会显廉价干扰工作），也拒绝冗长戏剧化缓动（会拖慢配置效率）。
- **三支柱映射**：
  - **Emotional Intent**：沉稳、可托付、清晰回应每一次操作。
  - **Visual Narrative**：桌宠发声（声点亮起、逐字道来）→ 控件轻落承接 → 用户点选/测试（精准触感与流转）→ 绿勾落定（明确收口）。
  - **Motion Craft**：组合位移动画 + 透明渐变（绝不只做纯 opacity 淡入），所有位移幅度 `≤ 6px`（远严于 1/3 规则），同时运动元素不超过 2 个。

#### 品牌三大动效常量（CSS Custom Properties）

| 常量类别 | Token 名 | 精确取值 | 适用范围 |
| --- | --- | --- | --- |
| **主缓动（80% 场景）** | `--pet-ease-out` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | 步骤切换、抽屉展开、浮层进入、状态条出现（干脆起步、柔和落位，0% 浮夸回弹） |
| **退场缓动** | `--pet-ease-in` | `cubic-bezier(0.3, 0, 1, 1)` | 气泡收起、浮层关闭（比进场快 30%） |
| **微确认弹落（仅成功勾）** | `--pet-ease-confirm` | `cubic-bezier(0.22, 1.24, 0.36, 1)` | 仅用于连接测试通过 / 工作区绑定确认的 `✓` 徽标微弹（约 5% 克制过冲） |
| **快档时长** | `--pet-dur-fast` | `120ms` | 悬停底色、按钮按压回弹、箭头初转、焦点切换 |
| **标准时长** | `--pet-dur-base` | `200ms` | 步骤体微落、内联抽屉展开、开关滑块位移、状态条入场 |
| **慢档时长** | `--pet-dur-slow` | `320ms` | 绿勾描边绘制 + 微弹、报错水平微震 |

#### 三层动效分层（Primary / Secondary / Ambient）

- **Primary（主叙事层）**：逐字打字机揭示、步骤体垂直微落（`translateY(6px) → 0` + `opacity: 0 → 1`）、内联下拉抽屉展开、进度轨活跃段宽度平滑推进。
- **Secondary（次级响应层）**：按钮按下微沉（`transform: scale(0.985)`，`100ms`）、下拉箭头 `rotate(180deg)`、刷新图标加载态匀速旋转（`720ms linear infinite`，仅转图标不抖外框）、验证通过绿勾 `stroke-dashoffset` 描边绘出（`240ms`）+ 微弹、报错水平微震（`±4px` 两轮、`280ms ease-in-out`，0 过冲）。
- **Ambient（环境呼吸层）**：`.pet-speech__dot`（`6×6px` 声点）**仅在 `data-typing="true"` 或等待异步连接时**轻柔呼吸（`scale(1 → 1.18)` + `opacity(0.68 → 1)`，`2.2s ease-in-out infinite`），一旦说完静止，恢复安稳实点，绝不在静止桌面持续晃眼。

#### 关键交互动效配方表

| 交互场景 | 精确 CSS / 属性配方 |
| --- | --- |
| **步骤/子路由切换** | 外框原地保持平滑尺寸过渡；内部 `.pet-onboard__body` 按 `key={stage:route}` 触发 `@keyframes pet-step-settle`：`from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: translateY(0); }`，`200ms var(--pet-ease-out)`，延迟 `60ms`（等首字先落笔）。 |
| **内联下拉展开（`surface="bubble"`）** | `.cs-drawer` 使用 `@keyframes pet-drawer-in`：`from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: translateY(0); }`，`180ms var(--pet-ease-out)`；箭头 `transform: rotate(180deg)` `160ms var(--pet-ease-out)`；展开及过渡结束触发 `onGeometryChange()` 同步命中区。 |
| **浮层下拉展开（`surface="console"`）** | 向下弹出 `transform-origin: top center`，`translateY(-4px) scale(0.98) → translateY(0) scale(1)`，`160ms var(--pet-ease-out)`；向上翻转时 `transform-origin: bottom center`，`translateY(4px) → 0`。 |
| **开关切换（Step 4 ASR/TTS）** | 轨道底色 `160ms` 过渡；白色圆球 `translateX(0 → 16px)`，`180ms var(--pet-ease-out)`；展开配置体 `.pet-voice-card__body` 沿用 `pet-drawer-in`（`180ms`）。 |
| **按钮按压与加载态** | `:active:not(:disabled)` 施加 `transform: scale(0.985)`（`100ms`）；异步请求按钮内联 `13×13px` 细环 spinner（`border: 1.5px solid currentColor; border-right-color: transparent; animation: pet-spin 720ms linear infinite`），不改变按钮总宽防抖动。 |
| **验证通过绿勾** | `<svg>` 内 `path` 预设 `stroke-dasharray: 20; stroke-dashoffset: 20`，进入 `data-tone="ok"` 时执行 `@keyframes pet-check-draw`（`240ms var(--pet-ease-out) forwards`）并伴随容器 `scale(0.88 → 1)`（`300ms var(--pet-ease-confirm)`）。 |
| **表单校验/连接报错** | 状态盒出现时施加轻度 `@keyframes pet-error-shake`（`0%: 0, 25%: -4px, 55%: 4px, 80%: -2px, 100%: 0`，`280ms ease-in-out`），传递明确停顿感而不刺眼。 |

#### 严格减少动态退化契约

在以下三个开关任一开启时：**`@media (prefers-reduced-motion: reduce)`**、**`.pet-root[data-reduced-motion='true']`**、设置台 **`body[data-motion='off']`**：
1. `PetSpeechLine` 立即关闭逐字计时（`animate = false`），直接展示完整文案且不显示光标 `.pet-speech__caret`。
2. 所有新增类（`.pet-onboard__body`、`.pet-onboard__rail-seg`、`.pet-speech__dot`、`.pet-btn`、`.pet-choice-card`、`.pet-voice-card`、`.pet-switch__thumb`、`.cs-drawer`、`.cs-popover`、`.cs-trigger__chevron`、`.pet-check-icon`、`.pet-status-strip`、`.pet-spinner`）强制 `animation: none !important; transition: none !important;`。
3. 加载中保留清晰中文文案（如 `测试中…`、`读取中…`），不依赖旋转图标作为唯一提示。

---

## 4. 四步完整线框图、精准文案与按钮层级规范

### 4.1 统一 4 级按钮体系（彻底终结“雷同巨型椭圆”）

| 级别 | CSS 类名 | 视觉规范 | 使用边界 |
| --- | --- | --- | --- |
| **1. 主操作（Primary）** | `.pet-btn.pet-btn--primary` | `height: 36px`，`border-radius: 10px`，实心 `--pet-popover-button` + `--pet-popover-on-button`，`13px` `font-weight: 600`，`white-space: nowrap`；禁用态改用 `--pet-onboard-disabled-bg/ink/line`（禁用不透明度为 `1`！） | **每屏最多 1 颗**：该步唯一推进动作（`继续`、`连接`、`选择文件夹`、`进入下一步`、`保存`） |
| **2. 次操作（Secondary）** | `.pet-btn.pet-btn--secondary` | `height: 36px`，`border-radius: 10px`，`background: var(--pet-popover-field)`，`1px solid var(--pet-popover-line)`，`13px` `font-weight: 500`，`white-space: nowrap`；悬停铺 `--pet-onboard-hover` | 并列辅助动作（`测试连接`、`使用默认目录`、`重新选择`、`更换模型`、`跳过`） |
| **3. 方形图标按钮（Icon）** | `.pet-btn.pet-btn--icon` | **`36×36px`**，`border-radius: 10px`，`1px solid var(--pet-popover-line)`，居中 `15×15px` 线性 SVG 图标；必须提供精确 `aria-label` 与 `title` | 紧贴下拉/组合框右侧的高频工具动作（`↻ 重新获取模型`、`↻ 刷新目录`） |
| **4. 幽灵页脚链接（Ghost）** | `.pet-btn.pet-btn--ghost` | `min-height: 28px`，`padding: 4px 6px`，`border: 0`，`border-radius: 7px`，`background: transparent`，`12px` `--pet-popover-muted`；悬停变 `--pet-popover-ink` + `--pet-onboard-hover` | 底部发丝分隔线以下的退回/备选路线（`← 返回重选`、`手动配置供应商`、`改用远端 Agent`、`改用本地 Agent`） |

> 补充说明：Step 1 `ask` 与 Step 2 `choose` 的双选路线使用 **`.pet-choice-card`**（整行 `min-height: 52px`，`10px` 圆角，`1px` 边框，含图标 + 13px 主标题 + 12px 静默副说明 + 右侧轻箭头；推荐项带浅蓝微标 `推荐`）。为了不破坏 Playwright `getByRole('button', { name: '...', exact: true })`，卡片 `<button>` 显式设置 `aria-label={主标题}` 并将副说明通过 `aria-describedby` 关联！

---

### 4.2 Step 1/4 · 运行方式（`deploy`）

#### 1a. 首次询问部署方式（`ask`，不可关闭——无 `×`）

```text
╭──────────────────────────────────────────────╮
│ 第 1/4 步 · 运行方式                          │
│ ━━━━━━━━  ────────  ────────  ────────       │
├──────────────────────────────────────────────┤
│ ● 初次见面！先选一下 Agent 的运行方式，        │  ← 打字机揭示
│   之后也能在设置里改。                        │
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │ [电脑] 自动部署本地 Agent   [推荐]     › │ │  ← .pet-choice-card[data-recommended]
│ │        本机自动启动，退出桌宠时一并停止    │ │     aria-label="自动部署本地 Agent"
│ └──────────────────────────────────────────┘ │
│ ┌──────────────────────────────────────────┐ │
│ │ [云端] 连接远端 Agent                  › │ │  ← .pet-choice-card
│ │        填写已有服务地址和管理令牌         │ │     aria-label="连接远端 Agent"
│ └──────────────────────────────────────────┘ │
╰───────────────────────╲╱─────────────────────╯
```

- **1b. 本地启动 / 连接中**：头部可关闭 `×`；声点呼吸 + 打字机揭示 `正在启动本地 Agent…` → `本地 Agent 已启动，正在连接…`，下方一条安静的内联进度提示行（微环 spinner + 状态说明），不堆无效按钮。
- **1c. 本地已连接**：打字机揭示 `已连接本地 Agent。`（绿勾徽标）；下方单颗全宽 Primary CTA **`[继续]`**。
- **1d. 本地失败**：错误声点 + 打字机揭示失败原话（`本地 Agent 没能启动。` / `本地 Agent 已启动，但没能连上。`）；下方 `.pet-status-strip[data-tone='error']` 真实报错原因；操作行：**`[重试启动]`（Primary）** + **`[改用远端 Agent]`（Secondary）**。

#### 1e. 连接远端 Agent 表单（`FirstRunForm.tsx`）

```text
╭──────────────────────────────────────────────╮
│ 第 1/4 步 · 运行方式                      ×  │
│ ━━━━━━━━  ────────  ────────  ────────       │
├──────────────────────────────────────────────┤
│ ● 填入远端地址和管理令牌。                     │  ← 打字机揭示
│                                              │
│ 远端地址                                      │  ← 12px muted
│ ┌──────────────────────────────────────────┐ │
│ │ http://127.0.0.1:4151                    │ │  ← 36px, 10px radius, mono
│ └──────────────────────────────────────────┘ │
│ 管理令牌                                      │
│ ┌──────────────────────────────────────────┐ │
│ │ ••••••••••••••••                         │ │  ← 36px, password, placeholder="粘贴管理令牌"
│ └──────────────────────────────────────────┘ │
│ [冲突时：读取最新 Agent 地址 (Secondary)]     │
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │                   连接                   │ │  ← Primary CTA (全宽 36px)
│ └──────────────────────────────────────────┘ │
├──────────────────────────────────────────────┤
│ 改用本地 Agent                                │  ← Quiet Ghost 页脚（从表单上方移至底部！）
╰───────────────────────╲╱─────────────────────╯
```

- 关键优化：在 `PetBubble` 中，当 `data-onboarding="true"` 且同时存在 `composer`（表单）与 `choices`（仅远端表单传入 `[SWITCH_LOCAL]`）时，把 `choices` 渲染在 `composer` 下方的幽灵页脚区，符合“说话 → 填写 → 主提交 → 备选退路”的自然阅读流。

---

### 4.3 Step 2/4 · 模型网关（`model`）

#### 2a. 路线选择态（`route === 'choose'`）

```text
╭──────────────────────────────────────────────╮
│ 第 2/4 步 · 模型网关                      ×  │
│ ━━━━━━━━  ━━━━━━━━  ────────  ────────       │
├──────────────────────────────────────────────┤
│ ● 我需要 Magpie 作为内置模型网关，先为我配置   │  ← 打字机揭示
│   好一个模型，然后进行交流吧。                 │
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │ [网关] 安装配置 Magpie      [推荐]     › │ │  ← data-testid="first-run-model-magpie"
│ │        自动读取本机目录，免填密钥          │ │     aria-label="安装配置 Magpie"
│ └──────────────────────────────────────────┘ │
│ ┌──────────────────────────────────────────┐ │
│ │ [配置] 手动配置供应商                  › │ │  ← data-testid="first-run-model-manual"
│ │        前往设置台填写自定义接口与 Key      │ │     aria-label="手动配置供应商"
│ └──────────────────────────────────────────┘ │
├──────────────────────────────────────────────┤
│ 改用远端 Agent                                │  ← Quiet Ghost（仅 local 模式）
╰───────────────────────╲╱─────────────────────╯
```

- **已检测到通过验证的模型（`verified !== null`）**：直接展示松绿验证条（`data-tone="ok"` + 绿勾）：`已检测到可用模型：{label}（{sourceLabel}）。`，主操作行：**`[更换模型]`（Secondary，仅 local）** + **`[继续]`（Primary，`first-run-model-continue`）**；页脚放幽灵链接 `手动配置供应商` 与 `改用远端 Agent`。
- **远端模式且未验证（`mode === 'remote' && verified === null`）**：静默提示槽 `远端 Agent 的模型由它自己管理。`；主操作行：**`[手动配置供应商]`（Secondary）** + **`[保持远端当前设置]`（Primary，`first-run-model-keep-remote`）**。

#### 2b. Magpie 本机选模型态（`route === 'magpie'` —— 彻底重塑图 1 与图 2！）

**收起态（已选并测试通过）：**

```text
╭──────────────────────────────────────────────╮
│ 第 2/4 步 · 模型网关                      ×  │
│ ━━━━━━━━  ━━━━━━━━  ────────  ────────       │
├──────────────────────────────────────────────┤
│ ● 从本机 Magpie 选一个文本模型，测试通过就可以 │  ← 新增打字机引导语！
│   开始聊了。                                  │
│                                              │
│ 文本模型                                      │
│ ┌────────────────────────────────────┐ ┌───┐ │
│ │ DeepSeek V4.1 Flash              ⌄ │ │ ↻ │ │  ← CustomSelect(1fr) + 36×36 IconButton
│ └────────────────────────────────────┘ └───┘ │     aria-label="重新获取模型"
│ deepseek/deepseek-v4.1-flash                 │  ← 12px mono 精准模型 ID（仅已选时显示）
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │ ✓ 连接测试通过。                          │ │  ← data-tone="ok" 松绿条 + 描边绿勾
│ └──────────────────────────────────────────┘ │
│                                              │
│ ┌───────────────────┐ ┌────────────────────┐ │
│ │     测试连接       │ │        继续         │ │  ← 左 Secondary，右 Primary（验证通过后点亮）
│ └───────────────────┘ └────────────────────┘ │
├──────────────────────────────────────────────┤
│ ← 返回重选                    手动配置供应商  │  ← Quiet Ghost 双端对齐页脚
╰───────────────────────╲╱─────────────────────╯
```

**展开态（点击触发器，气泡原地展开自定义列表，永不弹出原生 Win32 框）：**

```text
│ 文本模型                                      │
│ ┌────────────────────────────────────┐ ┌───┐ │
│ │ DeepSeek V4.1 Flash              ⌃ │ │ ↻ │ │  ← 聚焦蓝边 + 箭头翻转 180°
│ └────────────────────────────────────┘ └───┘ │
│ ┌──────────────────────────────────────────┐ │  ← .cs-drawer 气泡内联抽屉（无裁剪无穿透）
│ │ 🔍 搜索模型名称或 ID…                     │ │  ← 目录 > 6 项自动出现
│ ├──────────────────────────────────────────┤ │
│ │  DeepSeek V4.1 Flash                  ✓  │ │  ← 选中浅蓝底 + 粗体 + 勾选
│ │  deepseek/deepseek-v4.1-flash            │ │  ← 等宽渠道 ID，彻底消除同名困惑！
│ │  DeepSeek V4.1 Flash                     │ │
│ │  openrouter/deepseek-v4.1-flash          │ │
│ │  GPT-6.2 Sol                             │ │
│ │  openai/gpt-6.2-sol                      │ │
│ └──────────────────────────────────────────┘ │
```

- **按钮数量与层次对比**：从现状的 **5 颗雷同大椭圆**（两行笨重堆叠）精简为 **1 颗 `36×36` 图标刷新 + 1 颗 Secondary + 1 颗 Primary + 2 处安静页脚文本链接**。
- **状态条收敛**：未选模型且目录已就绪时，不渲染多余空状态盒；只在读取中/空目录/未启动/保存中/等待应用/测试中/通过/失败时呈现单条紧凑状态栏，避免重复堆叠两三句技术行话（通过态时 `Agent 已应用模型。` 与 `连接测试通过。` 合并呈现为清晰的通过结果，测试中则明确显示 `正在测试连接…`，且仍保留 `role="status"` 内供自动化检查的关键状态语义，详见第 5 节）。

#### 2c. 手动供应商等待态（`route === 'manual'`）

```text
╭──────────────────────────────────────────────╮
│ 第 2/4 步 · 模型网关                      ×  │
│ ━━━━━━━━  ━━━━━━━━  ────────  ────────       │
├──────────────────────────────────────────────┤
│ ● 已打开设置台的「模型网关」页。请在那里配置   │  ← 打字机揭示
│   自定义供应商、保存模型并点击「测试模型」     │
│   通过后回到这里。                            │
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │ ◔ 等待配置：尚未保存自定义供应商模型。     │ │  ← data-testid="first-run-model-manual-wait"
│ └──────────────────────────────────────────┘ │     tone: muted | warn | ok(松绿✓) | error
│                                              │
│ ┌──────────────────────────────────────────┐ │
│ │                进入下一步                 │ │  ← Primary CTA（wait.ready 前实色禁用）
│ └──────────────────────────────────────────┘ │
├──────────────────────────────────────────────┤
│ ← 返回重选                  再次打开模型网关  │  ← Quiet Ghost 双端对齐页脚
╰───────────────────────╲╱─────────────────────╯
```

---

### 4.4 Step 3/4 · 工作区（`workspace` —— 彻底重塑图 3！）

#### 3a. 未选择态（`!confirmed`，本机模式）

```text
╭──────────────────────────────────────────────╮
│ 第 3/4 步 · 工作区                        ×  │
│ ━━━━━━━━  ━━━━━━━━  ━━━━━━━━  ────────       │
├──────────────────────────────────────────────┤
│ ● 为我选一个工作区文件夹吧。我只会在你授权的   │  ← 打字机揭示
│   范围内读写这里的文件，之后随时可以更换。     │
│                                              │
│ ┌──────────────────────────────────────────┐ │  ← .pet-path-well (L1 静默槽)
│ │ [文件夹] 默认目录                         │ │     data-testid="first-run-workspace-default-hint"
│ │ C:\Users\kingBZ\AppData\Roaming\dsh-pet\ │ │  ← 完整路径！不截断！12px mono 自动换行
│ │ workspace                                │ │     max-height: 54px; overflow-y: auto
│ └──────────────────────────────────────────┘ │
│                                              │
│ ┌───────────────────┐ ┌────────────────────┐ │  ← 2 列等宽 1fr 1fr, gap 8px, white-space: nowrap
│ │    选择文件夹      │ │    使用默认目录     │ │  ← 左 Primary, 右 Secondary — 绝不断行！
│ └───────────────────┘ └────────────────────┘ │
╰───────────────────────╲╱─────────────────────╯
```

- **路径展示硬改动**：`FirstRunWorkspaceStep.tsx:226` 彻底移除 `basenameOf(defaultWorkspacePath)`，直接展示完整 `defaultWorkspacePath`！
- **文案统一**：按钮标签从 `使用默认工作区` 精简为 **`使用默认目录`**（6 字，与上方槽标题 `默认目录` 词汇严格一致；同步更新 `firstRunWorkspaceCancelled` 为 `未选择文件夹，可重新选择或使用默认目录。`）。

#### 3b. 已确认态（`confirmed`，本机模式）

```text
╭──────────────────────────────────────────────╮
│ 第 3/4 步 · 工作区                        ×  │
│ ━━━━━━━━  ━━━━━━━━  ━━━━━━━━  ────────       │
├──────────────────────────────────────────────┤
│ ● 工作区已设置好，默认采用「工作区协作」权限   │  ← 打字机揭示
│   （写入与执行命令前都会先问你）。             │
│                                              │
│ ┌──────────────────────────────────────────┐ │  ← .pet-path-well[data-tone="ok"]
│ │ ✓ my-notes                 [工作区协作]  │ │  ← 目录名(strong 13px) + 权限微标
│ │ D:\Projects\my-notes                     │ │  ← data-testid="first-run-workspace-preview"
│ └──────────────────────────────────────────┘ │     废除 direction: rtl，完整等宽换行！
│                                              │
│ ┌───────────────────┐ ┌────────────────────┐ │
│ │     重新选择       │ │        继续         │ │  ← 左 Secondary，右 Primary
│ └───────────────────┘ └────────────────────┘ │
╰───────────────────────╲╱─────────────────────╯
```

#### 3c. 远端只读态（`mode === 'remote'`）

- 打字机揭示 `PET_COPY.firstRunWorkspaceRemoteManaged(...)`；若 `currentPath !== null`，在静默路径槽展示完整远端路径；单颗全宽 Primary CTA **`[完成进入对话]`**（`data-testid="first-run-workspace-continue"`）。

---

### 4.5 Step 4/4 · 语音（可选）（`voice`）

#### 折叠态（默认全关，极简轻巧）与展开态（打开 ASR 后原地舒展）

```text
╭──────────────────────────────────────────────╮
│ 第 4/4 步 · 语音（可选）                   ×  │
│ ━━━━━━━━  ━━━━━━━━  ━━━━━━━━  ━━━━━━━━       │
├──────────────────────────────────────────────┤
│ ● 为 Agent 配置语音输入和输出。可按需开启，    │  ← 打字机揭示（保留前半句兼容测试断言）
│   或直接跳过。                                │
│                                              │
│ ┌──────────────────────────────────────────┐ │  ← .pet-voice-card[data-expanded="true"]
│ │ [麦] 启用语音输入（ASR）         [ ●━━ ] │ │  ← 头部整行可点，右侧 36×20px 拨动开关
│ ├──────────────────────────────────────────┤ │
│ │ 模型                                      │ │
│ │ ┌────────────────────────────────┐ ┌───┐ │ │  ← PetModelComboBox(手填+内联候选) + 36×36 ↻
│ │ │ xiaomi/mimo-v2.5-asr         ⌄ │ │ ↻ │ │ │     data-testid="voice-model-asr"
│ │ └────────────────────────────────┘ └───┘ │ │     aria-label="刷新目录"
│ │ ┌──────────┐  ✓ 已连接                    │ │  ← Secondary 紧凑按钮(34px高) + 松绿徽标
│ │ │ 测试连接  │                             │ │
│ │ └──────────┘                              │ │
│ └──────────────────────────────────────────┘ │
│                                              │
│ ┌──────────────────────────────────────────┐ │  ← .pet-voice-card[data-expanded="false"]
│ │ [扬] 启用语音输出（TTS）         [ ━━○ ] │ │  ← 折叠态仅 44px 高，干脆利落
│ └──────────────────────────────────────────┘ │
│                                              │
│ ┌───────────────────┐ ┌────────────────────┐ │
│ │        跳过        │ │        保存         │ │  ← 左 Secondary/Quiet, 右 Primary CTA
│ └───────────────────┘ └────────────────────┘ │
╰───────────────────────╲╱─────────────────────╯
```

- **开关交互细节**：
  - 原生 `<input type="checkbox" role="switch" />` 视觉映射为 `36×20px` 拨动开关（开启态墨色轨道 + 白球，关闭态 `--pet-popover-line` 清晰边框/灰轨，确保关闭态非文本对比度 ≥ `3.91:1`），完整保留 `voice-setup.test.ts` 的 `type="checkbox"` 结构与键盘空格切换能力。
  - 若开启且尚未测试通过，卡片底部（或按钮旁）清晰提示 `请先测试连接。`；测试通过后折叠卡片头部同步显示轻巧绿勾徽标 `已连接`，视觉成就感极佳。

---

## 5. 工程拆包与测试契约交接（Implementation Split & Test Contract Hand-off）

### 5.1 推荐四包并行/串行实施拆分

| 工作包 | 负责人建议 | 修改 / 新增文件清单 | 核心验收标准 |
| --- | --- | --- | --- |
| **WP-1：窗口几何、设计令牌与 `PetSpeechLine` 气泡底座** | DSH / Codex | - `apps/desktop/src/main/windows/pet-window.ts`（`PET_WINDOW_DEFAULT_SIZE` → `420×540`）<br>- **新增** `apps/desktop/src/renderer/pet/PetSpeechLine.tsx`<br>- `apps/desktop/src/renderer/pet/PetBubble.tsx`（新增 `onboarding?: boolean`、`stepIndex?: number`、`stepTotal?: number`，集成 `.pet-onboard__header` + 4 段进度轨，支持 `composer`+`choices` 页脚排布）<br>- `apps/desktop/src/renderer/pet/App.tsx`（为 `shownPrompt` 传 `onboarding`、`stepIndex`、`reveal={!reducedMotion}`、`speed={bubbleSpeed}`，并向 Step 2/3 透传 `reveal`/`speed`/`reducedMotion`）<br>- `apps/desktop/src/renderer/pet/pet.css`（新增 `.pet-onboard__*`、`.pet-speech__*`、`.pet-btn--*`、`.pet-choice-card`、`.pet-path-well`、`.pet-status-strip`、`.pet-voice-card`、`.cs-*` 气泡态及深浅/高对比/减动效规则） | `pet.a11y.test.ts` 100% 通过；`420×540` 与 `380×420` 两档均无裁切；逐字打字零垂直抖动 |
| **WP-2：统一 `CustomSelect` 及其 Desktop 全端同步** | Codex | - **新增** `apps/desktop/src/renderer/shared/CustomSelect.tsx`<br>- `apps/desktop/src/renderer/shared/MagpieModelPicker.tsx`（接入 `CustomSelect`，修复 `max-content` grid bug，增加重名 `id` 副标题消歧，升级同行 `36×36` 图标刷新按钮，接入 `onGeometryChange`）<br>- `apps/desktop/src/renderer/console/minimal-ui/controls.tsx`（`<Select>` 切为 `CustomSelect surface="console"`）<br>- `apps/desktop/src/renderer/console/minimal-ui/foundation.css`（新增 `.cs-*` console 态浮层样式，删除 `@supports (appearance: base-select)` 块）<br>- `apps/desktop/src/renderer/console/minimal-ui/shared-speech-settings.tsx`（移除冗余 `<datalist>`，适配升级后的 `<Select>`） | Magpie 气泡与设置台双端均为自定义下拉；同名模型副标题清晰区分；搜索过滤 `>6` 自动激活；气泡展开态透明命中区 100% 可点击 |
| **WP-3：`@pet/ui-kit` `<Select>` 与 `voice-settings.tsx` 同步** | Codex | - **新增** `packages/ui-kit/src/select.tsx` + `packages/ui-kit/src/index.ts` 导出<br>- `packages/ui-kit/src/components.css`（`.pk-select*` 样式与 auto-flip `<dialog>` top-layer 浮层）<br>- `plugins/text-client/src/client/voice-settings.tsx`（4 处裸 `<select>` 全部切至 `@pet/ui-kit` `<Select>`） | 设置台「语音输入 → 设置」弹窗内 4 个下拉框彻底告别原生 Win32 框；在 `<dialog showModal()>` 内永不被遮罩盖住或裁切；独立 Web 版零桌面耦合 |
| **WP-4：四步内容重构与回归测试迁移** | DSH / Codex | - `apps/desktop/src/renderer/pet/copy.ts`（新增 `firstRunModelMagpiePrompt`、更新 `firstRunWorkspaceDefault` / `firstRunWorkspaceCancelled` / `firstRunVoiceAsk` 等）<br>- `apps/desktop/src/renderer/pet/FirstRunForm.tsx`<br>- `apps/desktop/src/renderer/pet/FirstRunModelStep.tsx`<br>- `apps/desktop/src/renderer/pet/FirstRunWorkspaceStep.tsx`（展示完整 `defaultWorkspacePath`、废除 `direction: rtl`）<br>- `apps/desktop/src/renderer/pet/VoiceSetupStep.tsx`（开关卡片 + 内联 `PetModelComboBox` + 透传 `onGeometryChange`）<br>- 最小化测试迁移（见 5.3 节） | 4 步流程端到端真机首用验收通过；全量 unit + browser tests 全绿 |

---

### 5.2 `pet.a11y.test.ts` 铁律与 CSS 避坑清单（实施前必读！）

直接核对 `apps/desktop/src/renderer/pet/pet.a11y.test.ts` 与 `contrast.ts` 源码，以下 **8 条铁律不可触犯**：

1. **绝不给任何以 `.pet-bubble` 开头的类名写 `position: absolute` / `display: none` / `visibility: hidden` / `opacity: 0` / `width|height <= 1px`**
   - 原因：`pet.a11y.test.ts:527-629` 的 `bubbleRules()` 按 `selector.startsWith('.pet-bubble')` 扫描整张样式表！
   - 规范：所有新版引导结构、头部、按钮、抽屉、隐形占位层统一使用独立前缀 **`.pet-onboard__*`、`.pet-speech__*`、`.pet-btn*`、`.pet-choice-card*`、`.pet-path-well*`、`.pet-status-strip*`、`.pet-voice-card*`、`.cs-*`**，且即使这些类也优先采用正常文档流与 `color: transparent`（不用 `visibility: hidden`）。
2. **整份 `pet.css` 严禁出现 `min-height: 32px`**
   - 原因：`pet.a11y.test.ts:449` 有全文正则 `expect(css).not.toMatch(/min-height:\s*32px/)`！
   - 规范：紧凑按钮用 `min-height: 34px`（测试连接）或 `28px`（幽灵链接），常规按钮用 `min-height: 36px`（或 `height: 36px`）。
3. **整份 `pet.css` 严禁使用 CSS 原生嵌套（`&`）或在 URL 中写 `{}`（如 SVG data URI）**
   - 原因：`contrast.ts:231-276` 是极简手写花括号解析器，遇到嵌套或 data URI 中的 `{}` 会解析错乱！所有图标（关闭 `×`、箭头 `⌄`、刷新 `↻`、绿勾 `✓`、搜索 `🔍`、文件夹、麦克风、扬声器）一律在 TSX 中使用内联 `<svg aria-hidden="true" focusable="false">`。
4. **严禁新增 `clip-path: inset(50%)`**
   - 原因：`pet.a11y.test.ts:646-656` 明确仅放行 `.pet-composer__label`。无可见文字的图标按钮一律靠 `aria-label` + `title` 提供可访问名称。
5. **严禁使用 `opacity` 表示禁用态**
   - 原因：WCAG 与测试显式禁止压暗透明度；所有 `:disabled` / `[aria-disabled='true']` 一律采用实色 `--pet-onboard-disabled-*` 令牌。
6. **保留 `:root` 既有颜色令牌与 `background-color: transparent`**
   - 原因：`pet.a11y.test.ts:255-425, 825-832` 直接读取 `:root` 复算黑/白极端合成对比度。
7. **所有可见文字 `font-size >= 12px`**，且 `.pet-bubble__text` 不得设 `white-space: nowrap` 或 `text-overflow: ellipsis`。
8. **`@media (forced-colors: active)` 中声明的 `color:` 仅允许 `CanvasText | GrayText | Highlight | Canvas`**（`pet.a11y.test.ts:483`），边框与背景分别映射到 `CanvasText` / `Canvas`，焦点环映射到 `Highlight`。桌宠窗口永不导入 `@pet/ui-kit/theme.css` 或 `@pet/text-client/model.css`。

---

### 5.3 `data-testid`、ARIA 契约保持与最小测试迁移清单

#### 必须 100% 保留的 `data-testid` 与可访问名称

| 锚点 | 所属位置 | 保持说明 |
| --- | --- | --- |
| `pet-bubble` / `pet-bubble-dismiss` | `PetBubble.tsx` | 气泡容器与关闭按钮不变 |
| `first-run-step-label` | `App.tsx` / `PetBubble` 头部 | 文本仍为 `firstRunStepLabel(stage)`（`第 X/4 步 · 标题`） |
| `pet-first-run-form` | `FirstRunForm.tsx` | 远端地址与令牌表单 |
| `first-run-model`, `first-run-model-magpie`, `first-run-model-manual`, `first-run-model-continue`, `first-run-model-keep-remote`, `first-run-model-manual-wait`, `first-run-model-manual-continue`, `first-run-model-reopen-console`, `first-run-model-back` | `FirstRunModelStep.tsx` | 全部保留；选择卡通过 `aria-label` 维持 `安装配置 Magpie`、`保持远端当前设置` 等精确按钮名 |
| `magpie-model-picker` + `role="combobox" name="文本模型"` + `role="button" name="重新获取模型"` | `MagpieModelPicker.tsx` | 刷新图标按钮用 `aria-label="重新获取模型"` 保持 100% 精确匹配；`role="status"` 继续承载所有真实连接/目录状态文本 |
| `first-run-workspace`, `first-run-workspace-pick`, `first-run-workspace-default`, `first-run-workspace-default-hint`, `first-run-workspace-preview`, `first-run-workspace-continue`, `first-run-workspace-repick`, `first-run-workspace-error` | `FirstRunWorkspaceStep.tsx` | `first-run-workspace-default-hint` 保留 testid 与 `title={defaultWorkspacePath}`，可见内容升级为**完整路径** |
| `voice-model-asr`, `voice-model-tts` | `VoiceSetupStep.tsx` | 仍为 `<input type="text" maxLength={128}>`，支持目录为空直接手填 |
| `shared-speech-auth`, `shared-speech-voice`, `voice-settings-mode`, `voice-settings-provider`, `voice-settings-candidate`, `voice-settings-auth` | 设置台与 `voice-settings.tsx` | 挂在自定义 `role="combobox"` 触发器上，同步携带 `data-value={value}` |

#### 明确需要最小化迁移的既有测试清单

实施自定义下拉与完整路径展示后，以下既有测试因原本耦合原生 `<select>` / `<datalist>` / `basenameOf` 需要同步做小幅精确更新（其余测试零改动）：

1. **`apps/desktop/src/renderer/pet/first-run-flow.test.tsx:222-229`**
   - 原断言：`expect(html).toContain('默认目录：workspace')`
   - 更新为：断言包含完整默认路径 `expect(html).toContain('C:\\Users\\me\\AppData\\Pet\\workspace')` 且包含 `默认目录` 标签。
2. **`apps/desktop/src/renderer/pet/pet.test.tsx:1378-1387`**（`VoiceModelField` 候选测试）
   - 原断言：正则匹配原生 `<option value="([^"]*)">`
   - 更新为：断言自定义组合框将候选列表渲染在组件候选项中（或点击展开后匹配 `[role="option"][data-value="..."]` / 预设候选属性）。
3. **`apps/desktop/src/renderer/pet/voice-setup.test.ts:249-254`**
   - 原因：刷新按钮改为 `36×36` 图标按钮后名称在 `aria-label` 上，不再是纯子文本；且 `VoiceModelField` 仅使用该测试已 mock 的基础 hooks（`useState`/`useEffect`/`useRef`/`useId`）。
   - 更新 `buttonIn` 匹配器 1 行：`node.tag === 'button' && (textOf(node) === text || node.props['aria-label'] === text)`。
4. **Playwright 浏览器测试从原生 `.selectOption()` 迁移到自定义 `combobox + listbox` 选择辅助函数**
   - 涉及文件：
     - `apps/desktop/tests/browser/magpie-first-use.fixture.mjs`（lines 394, 432, 447, 456, 470, 477, 702）
     - `apps/desktop/tests/browser/qq-onboarding.browser.mjs`（lines 1131, 1603–1915）
     - `plugins/text-client/tests/browser/voice-app.browser.mjs`（lines 501, 535, 627）
     - `plugins/text-client/tests/browser/voice-input.browser.mjs`（lines 1049, 1069, 1074, 1139）
     - `qa/fixtures/companion-voice-input/evidence/targeted-cases.mjs`（lines 26, 80）
   - 统一辅助模式（10 行即可复用）：
     ```js
     async function pickOption(combobox, value) {
       await combobox.click();
       const listboxId = await combobox.getAttribute('aria-controls');
       const option = combobox.page().locator(`#${listboxId} [role="option"][data-value="${value}"]`);
       await option.click();
     }
     // 原 expect(select(form)).toHaveValue(alpha) →
     await expect(select(form)).toHaveAttribute('data-value', alpha);
     ```
   - 顺手检查 `apps/desktop/tests/browser/magpie-first-use.fixture.mjs:346`：保持在 `380×420` 跑一次兼容性验证，同时新增/覆盖 `420×540` 真实默认窗口尺寸的截图验收（含浅色 + 深色、Step 2 下拉展开重名消歧、Step 3 完整路径不换行、Step 4 语音展开与设置台下拉同步验收）。
5. **窗口默认尺寸单测排查**：
   - `apps/desktop/src/main/windows/pet-window.test.ts` 与 `pet-geometry.test.ts` 中若显式传入自定义 `{ width: 380, height: 420 }` 测试夹具则不受影响；若存在直接断言默认 `PET_WINDOW_DEFAULT_SIZE` 等于 `{ width: 380, height: 420 }` 的断言，同步更新为 `{ width: 420, height: 540 }`。
6. **`apps/desktop/src/renderer/console/pages/magpie-picker.test.tsx`**（非 DOM `renderer-test-harness` 单测）：
   - 原测试通过 `modelSelect()` 查找原生 `<select>` 并 `fire(modelSelect(), 'onChange', ...)`，以及通过按钮子文本断言 `['重新获取模型', '测试连接']`。
   - 迁移方式：将 `modelSelect()` 改为定位 `role="combobox"` 触发器（点击展开后点击 `[role="option"][data-value="..."]`），将 `buttons()` 匹配兼容 `aria-label`（与 `voice-setup.test.ts` 同款），并补充同名模型 `subtitle` 消歧与 `>6` 项搜索过滤的单测。


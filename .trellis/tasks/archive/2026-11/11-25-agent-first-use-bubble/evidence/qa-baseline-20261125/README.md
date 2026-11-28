# QA 交付版基线核对（2026-11-25）

对象：`dist/portable/windows-local-agent-20261125/Pet.exe`（版本 `0.1.0-local-agent.20261125.1`，249,797,632 字节）。
方法：每个用例各自 `mkdtemp` 全新 `--user-data-dir`，`_electron.launch` 交付版 exe，`chromiumSandbox:true`，env 只保留 systemroot/windir/temp/tmp/path/userprofile/appdata/localappdata/homedrive/homepath/lang/lc_all（与 `Start Pet.cmd` 清理 `ELECTRON_RUN_AS_NODE`、`NODE_OPTIONS` 的意图一致）。只操作本脚本自己启动的实例，未触碰用户日常资料，未关闭任何既有实例。探针脚本在仓库 `.cache/`（临时件，不作为交付）。

## 1. 首用静置（只读，不点选）— 通过

- packaged true，命令行无 `--no-sandbox`，资料目录隔离。
- 设置窗已创建但 `visible:false`（bounds 360,120,1200×800）。
- 气泡文本：`初次见面！先选一下 Agent 的运行方式，之后也能在设置里改。` + 两个选项 `自动部署本地 Agent` / `连接远端 Agent`，各 1 个。
- 点选前 `getDeploymentChoice()` = `{mode:'unset', timestamp:0}`；存储 `<profile>/host-settings/cbb14ca1….config.json` revision 1，data `{mode:'unset',timestamp:0}`。
- 点选前 `getState().localAgent.phase === 'stopped'`，`mode === 'local-host'`。
- 静置 12 秒后仍 unset、revision 仍 1、Agent 仍 stopped —— 无点击不启动、不落盘。
- 两个选项 `tabIndex:0`、`aria-disabled:false`、`aria-busy:false`（键盘可达）。
- 证据：`baseline.json`、`baseline-bubble.png`、`baseline-bubble-after-idle.png`。

对应 PRD 第 1 条：**通过**。

## 2. 点「自动部署本地 Agent」— 选择与启动通过，气泡进度不通过

| 检查 | 结果 | 事实 |
| --- | --- | --- |
| choice 落盘 local | PASS | `{mode:'local', timestamp:1795611138528}` |
| 本地 Agent 启动 | PASS | phase `running` |
| 设置窗保持隐藏 | PASS | console 窗全程 `visible:false` |
| 气泡显示启动/连接进展 | 部分 | 气泡没消失，但文本是既有 QQ 邀请，非启动进展 |
| 气泡出现「继续」 | **FAIL** | 24 次采样（每 500ms）无「继续」按钮 |

点击后气泡在 **209ms** 内就换成 `要在 QQ 上继续聊天吗？ 打开 QQ 接入设置`，而 Main 侧 `localAgent.phase` 在 **~5481ms** 才 `running`、连接在 **~5682ms** 才 `live`。也就是说气泡在连接成功前约 5.4 秒就推进到了下一项，中途没有任何「正在启动 / 正在连接 / 已连接」反馈。

- 证据：`local-after-click.json`（500ms 采样）、`local-after-click.png`、`phase-timeline.json`（200ms 采样，含 localPhase/connectionPhase 对照）。

对应 PRD 第 2 条（气泡内显示实际启动/连接进展 → 已连接 → 点继续）：**不通过**。交付包就是「只问两种部署方式」的旧气泡，PRD 新版气泡尚未集成进这个包（已核对交付包 renderer 文案：无「管理令牌」「更换部署方式」，有「继续」2 处但属于其它路径）。

## 3. 待集成后执行（本版无法验收）

- 本地路径：气泡进度 → 已连接 → 点「继续」→ 交给已注册下一项（QQ 引导），设置窗全程隐藏。
- 远端路径：气泡内填地址与令牌 → 连接中反馈 → 故意失败（受控测试服务 + 临时令牌）→ 本步可修正后重试成功 → 才出现「继续」。
- 共享状态：气泡与设置页从 Main 读同一份部署选择/地址/连接状态；令牌提交后清除；已完成资料重开沿用保存的选择。
- 重复点击至多提交一次；错误与成功有文字提示。

## 4. 两份既有首用资料（只读核对，未操作）

`first-use-4IRtnC` revision 2 / local / timestamp 1795609307161（本地 2026-11-25 20:21:47.161）；`first-use-PGAX8w` revision 2 / local / timestamp 1795609492221（20:24:52.221）。两份均为 revision 2，动作来源不做推断。

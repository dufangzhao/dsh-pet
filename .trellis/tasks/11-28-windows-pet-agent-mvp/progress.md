# Windows 桌宠 Agent MVP 交接

2026-11-28 阶段收尾。首用验收入口使用 `0.1.0-agent-mvp.20261128.10`，日常入口使用 `0.1.0-local-agent.20261127.2`。`.10` 已实测同进程保存语音后首次录音、任务执行和重启后另存、结果朗读与停止，以及远端鉴权和首用续接。[验收状态](prd.md#验收) · [Windows 实机验收](evidence/windows-acceptance.md#10-同进程语音和文档)

`.10` 的工作回复附件提交失败，源码 `6127730` 已统一文档产物转为附件时的媒体类型。ASR 测试超时显示成取消，源码 `a61babd` 已区分到期与主动取消。Windows 定向回归 99 项通过，覆盖工作回复附件字节及重启回读、真实取消和到期后的同配置重试。相关包类型检查、改动范围的 lint 和格式检查通过。此前阶段构建及桌面套件 1,247 项通过。[Windows 检查命令](../../../docs/41-windows-development.md)

## 接手顺序

1. 从当前 `main` 构建 Windows x64 候选。从工作结果回复直接打开附件，核对内容。通过日常气泡触发原生录音权限拒绝，再恢复权限重试。
2. 用同一候选串行跑首用语音 `success`、`disabled`、`failure`、`timeout`。核对 ASR 与 TTS 分别启用、失败后重试、超时提示及四轮零设备访问。[首用语音探针](../../../qa/probes/companion-voice-first-use-windows.mjs)
3. 用同一候选复验日常入口、任务恢复、远端鉴权和退出回收。A4、A5 通过后，更新两个启动入口并按保留规则轮换。[首用验收](../../../qa/first-use-entry/README.md)

## A4 回复附件在气泡里保存（前端）

工作回复里的附件现在按回复自带的 `CompanionMaterialRef` 显示在气泡正文之后，点一下走与设置台同一个原生另存为：主进程下载、按引用大小校验、写临时文件后原子改名，渲染进程不碰字节。

- 附件来源只认消息里的 `materials` 和 `text-document` 的 `material`，不从正文里猜文件名；文本材料的正文（`content`）不进气泡，只作为附件列出。
- 新增 `companion:desktop:v1:saveMaterial`，主进程按当前连接的快照核对材料 id 后才下载；`saveArtifact` 仍然只收任务产物 id，两者不互相顶替。这样 material/input 标识不会被当成 artifact id。
- 切换连接或回复换了以后，旧实例的保存结果不写回界面；附件气泡不自动消失（`lifetimeMs: null`），关掉仍可用右上角 X 或 Escape。
- 文件：`apps/desktop/src/renderer/pet/ReplyMaterials.tsx`（新）、`apps/desktop/src/renderer/pet/App.tsx`、`apps/desktop/src/renderer/pet/copy.ts`、`apps/desktop/src/renderer/pet/pet.css`、`apps/desktop/src/renderer/shared/use-companion.ts`、`packages/contracts/src/desktop-companion.ts`、`plugins/text-client/src/client/protocol.ts`、`apps/desktop/src/main/companion-artifact.ts`、`apps/desktop/src/main/companion-client-controller.ts`、`apps/desktop/src/main/companion-client-request.ts`。
- 回归：材料按真文件名保存且请求落到 `/api/materials/<id>`、字节数与引用不符时拒绝；控制器只认当前连接快照里的材料、越界 id 直接 `invalid-input` 且不发请求；气泡里附件在正文之后、只有附件时仍显示、保存/取消/失败三种反馈、卸载后回来的结果不写回。
- 验证：`tsc --noEmit` 三个包 0 错误；桌面定向 `companion-artifact` 5、`companion-client-controller` 29、`reply-materials` 7、`pet` 87、`renderer/shared`+`renderer/console` 549、`app-pages` 36 全过；`plugins/text-client` 323 项全过；改动范围 ESLint 干净，`git diff --check` 干净。
- 未验：真实 Windows 候选包里的气泡附件还没实机点过，等新包验收。桌面套件在本 worktree 有 1 项环境失败（`local-host/client.test.ts` 需要未安装的 `electron.exe`），与本改动无关。

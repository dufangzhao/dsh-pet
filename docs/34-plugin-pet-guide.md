# 插件式桌宠：使用与扩展

## 当前结构

桌宠应用是整个产品的主入口。桌宠窗口、设置台、插件列表和气泡由同一个 Electron 45 + React 19 应用承载，通过统一插件宿主启停功能。Cortico 0.2.7 是当前 Agent Harness，由 `harness-cortico` 插件接入；助手身份、人设、记忆和逻辑任务归本项目所有，不归模型或框架。

Agent 服务是内置服务插件。默认在本机部署，退出桌宠时一并停止；选择远端挂载后，退出桌宠只断开桌面连接，服务器继续工作。服务端当前启用 15 个插件，覆盖 Harness、模型连接、SQLite 状态、文本入口、语音输入输出与 QQ 接入；部署方式见[独立文字 Agent](35-text-agent-foundation.md)和[Windows Agent 服务](42-windows-agent-service.md)。

桌面端与本地宿主当前启用 12 个内置插件：

| 插件 | 职责 |
| --- | --- |
| `companion-client` | 桌宠与设置台到 Agent 服务的唯一连接 |
| `local-agent-link` | 本地宿主连接远端 Agent，不启动本地对话引擎 |
| `profile` | 人设、外观和语音偏好的同一份配置 |
| `avatar-default` | 原创 SVG 角色形态 |
| `audio-capture` | 经主进程授权的麦克风采集 |
| `speech-output` | 正式回复的受控播放 |
| `page-start`、`page-persona`、`page-appearance`、`page-conversation` | 设置台的开始、人设、装扮和对话页 |
| `page-qq` | QQ 接入设置与气泡引导 |
| `ui-settings` | 在设置侧栏和聊天中承载插件设置 |

页面插件通过贡献点加入设置台，导航按当前已激活的贡献生成；停用插件会撤下对应页面。桌宠与设置台读取同一份偏好和同一条互动记录。

## 使用

启动方式见[Windows 启动入口](../README.md#windows-启动入口)。正式、首用验收、源码开发和已有开发构建各有固定入口，不要混用资料目录。

首次使用全程留在气泡：选择本地部署或远端挂载，按步骤填写所需信息；本地部署显示真实启动结果，远端连接显示真实连接结果，成功后才进入下一步。必填地址和管理令牌也在气泡内完成，不跳转设置页。需要修改时到设置台查看同一份配置。

- **开始**：查看 Agent 连接与首用状态，重新运行引导或切换部署方式。
- **人设**：编辑名字、称呼、表达方式和完整提示词；保存后由服务确认实际生效，失败保留草稿。
- **装扮**：选择原创形态、配色、大小、显示与置顶等桌面行为。
- **对话**：与 Agent 派单、查看进行中的任务和结果附件。
- **语音**：显式开始录音，识别结果可确认后再派单；朗读只播放已提交的正式回复。缺模型、缺权限或服务不可用时说明原因，不静默转云端。
- **QQ 接入**：在气泡或设置页选择并启动客户端，保存机器人账号和管理地址；协议端登录仍在对应实例的管理页完成。

权限确认优先出现在桌宠气泡，设置台读取同一请求。关闭设置窗口不会结束后台主程序；退出整个桌宠才会停止本机 Agent 服务。

## 扩展契约

配置身份是 `pluginId` + `instanceId`，运行权限额外绑定 `generation`。插件清单声明 `provides`、`consumes`、`permissions` 和带版本的 JSON Schema；保存使用 `expectedRevision`，冲突时保留草稿并要求显式重读，不建立影子存储。密钥经凭据代理保存，不进入配置、提示词或互动记录。

界面贡献只有受控类型，不能注入任意脚本或 DOM：

| 贡献 | 用途 |
| --- | --- |
| `command` | 声明可执行命令，由受监督任务调用 |
| `shortcut-button`、`hotkey` | 引用本插件已声明的命令 |
| `settings` | 设置页栏目；`bubble: true` 时也出现在气泡 |
| `settings-surface` | 由 `ui-settings` 提供侧栏或气泡承载面 |
| `panel` | 指向插件内的相对页面文件，参与来源指纹 |

气泡引导使用 `settings` 贡献：`bubble: true` 允许同一表单进入对话，`invitationCommand` 提供只读邀请。`page-qq` 即按此方式同时提供设置页和首次接入邀请。外部贡献必须引用同 owner 已声明的命令，不能冒用应用内置视图；编辑过的页面文件会使旧来源指纹失效。

插件实现应复用现有宿主、任务监督、权限和配置服务，不新增第二套生命周期或后台任务。主要契约见[统一插件模型](../.trellis/spec/shared/adr/0010-unified-plugin-model.md)、[受控 UI 贡献](../.trellis/spec/shared/adr/0001-controlled-ui-contributions.md)和[插件 SDK](../packages/plugin-sdk/src/index.ts)。跨层边界见[项目基线](../.trellis/spec/shared/project-baseline.md)。

## 验证

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm -r typecheck
pnpm lint
pnpm format:check
pnpm test:qa
pnpm build
```

工作区类型/测试、QA 回归、lint、格式与构建也可用 `pnpm check` 串联；Windows 上 Linux 专属插件会失败，按[Windows 开发指南](41-windows-development.md)分组执行。桌面套件对并发敏感，必要时加 `--maxWorkers=4`。

Windows 原生流程用 `pnpm test:m1:native`；需要真实 Electron 窗口、语音或 QQ 的探针在 `qa/probes/` 串行运行，使用隔离资料与公开音频，不调用付费模型。当前交付验收见 [Windows Agent MVP 实机验收](../.trellis/tasks/archive/2026-11/11-28-windows-pet-agent-mvp/evidence/windows-acceptance.md)；QQ 首次接入的执行范围见[当前任务](../.trellis/tasks/11-18-qq-client-onboarding/prd.md)。

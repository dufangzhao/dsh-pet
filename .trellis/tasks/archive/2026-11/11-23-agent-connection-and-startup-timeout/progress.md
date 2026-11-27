# Windows 桌宠本地服务交付记录

2026 年 11 月 25 日交付 Windows x64 便携版 `0.1.0-local-agent.20261125.1`，对应源码提交 `b5904f4`。包内入口为 [Start Pet.cmd](<../../../../../dist/portable/windows-local-agent-20261125/Start Pet.cmd>)。[打包报告](../../../../../dist/portable/windows-local-agent-20261125/package-report.json)列出 3,951 个文件，交付目录逐一通过 SHA-256 校验。打包采用独立源码快照，40 个变更文件与提交使用的源码一致。

## Windows 真机验收

通过包内 [Pet.exe](../../../../../dist/portable/windows-local-agent-20261125/Pet.exe)和独立的 `--user-data-dir` 打开桌宠，实际操作气泡与设置页。下表记录首轮结果。

同日晚间从资源管理器双击交付目录的 [Start Pet.cmd](<../../../../../dist/portable/windows-local-agent-20261125/Start Pet.cmd>)，确认新进程来自交付目录，桌宠窗口已出现。该实例随后退出，原因未确认。用同一包的 `--show-settings` 重新打开后，现有资料自动恢复本地模式，[Agent 连接显示已连接](evidence/default-profile-connected-2026-11-25.png)，保留运行。当前回复方式为脚本演示。

用独立资料重新从气泡点选两种部署方式，七项检查通过。本地一键自动连接用时 5.283 秒，远端由气泡进入设置页，填写测试地址和令牌后连通。

| 检查 | 结果 |
| --- | --- |
| 全新启动 | [气泡出现两种部署方式](evidence/first-choice.png)，选择前没有启动本地 Agent。 |
| 选择本地 | 桌宠启动 Companion Agent，经回环接口鉴权后显示[已连接](evidence/local-connected.png)，用时 4.289 秒。 |
| 退出和重开 | 退出后本地进程停止、监听关闭。重开使用同一份数据，读回原 Agent 身份。 |
| 切换到远端 | 本地进程停止，设置页显示[远端已连接](evidence/remote-connected.png)。退出桌宠后，独立的远端实例继续响应鉴权请求。 |
| 首次选择远端 | 气泡打开设置页，填写地址和令牌后成功连接。整个流程没有启动本地 Agent。 |
| QQ 宿主冷启动 | 从 QQ 接入页启动，管理协议确认就绪，[界面显示运行中](evidence/qq-host-ready.png)，用时 4.899 秒。点击停止后宿主退出。 |

前一版隔离包单独启动同一 Agent 入口时，无凭据请求及重启后的旧凭据均返回 401，受控文本请求返回 202。同目录并发启动被拒绝，重启后读回同一身份、配置和会话，停止后监听关闭。[独立服务复测](companion-recovery-2026-11-25.md)记录远端对照实例和原包指纹问题的观察结果。

桌宠以拥有的子进程退出为停机依据。先等待正常退出 15 秒，发出强制终止后再确认至多 5 秒。观察不到退出时保留所有权，阻止替代实例写入同一目录。Windows QQ 宿主[复用进程内的 PowerShell 助手](../../../../spec/backend/local-plugin-host.md)，每次仍按原规则检查目录和文件。

Backend 使用同一台 Windows 机器和同一生产宿主探针复测。从加载模块到完成认证连接，冷启动从 41.011 秒降至 4.024 秒。宿主启动期限与单次检查超时沿用原值。

## 源码检查

- 最终源码快照通过 ESLint 和工作区 46 个包的类型检查。
- 桌面 1,193 条、contracts 382 条通过。Windows 专用目录和进程退出检查 10 条通过、1 条跳过。
- 全仓回归未通过。`local-host` 有 3 条用例在创建 Windows 测试软链接时返回 `EPERM`。单跑 Companion QQ 的 7 条失败和 Cloud Exec 的 4 条失败均在各自的旧源码对照中复现。

[QQ 接入任务](../../../11-18-qq-client-onboarding/prd.md)继续跟踪腾讯官方网关实连与好友收件。

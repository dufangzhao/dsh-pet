# 2026-11-18 Windows 开发交接

当时 `feat/local-plugin-host-qq-bridge` 已合入 `main`。新机环境、连接和启停命令沿用[Windows 开发说明](../../../../../../docs/41-windows-development.md)。

- Windows Agent 服务通过脚本模式与本地 Magpie 模型模式验收，消息在重启后保留。
- 重建的 preview.11 通过打包桌面生命周期 5/5 检查；桌宠、设置页和 Edge 共享同一段 Agent 对话（7/7），桌面退出后 Edge 仍能继续。
- 同一份 preview.11 在 Windows 桌面和 Edge 上通过任务取消、桌面退出后继续完成、Edge 下载与 Windows 原生保存（5/5）。
- `pet.cloud-exec` 与 `pet.qq-media-codec` 在 Windows 上按设计不可用，因此本机执行任务和 QQ 媒体不会假装成功。
- 当时待验收的事项为真实 QQ 收发、Linux codec 固定镜像，以及使用 MiMo 路由的物理麦克风和扬声器。后续结果见 [QQ 桥接任务](../../../../11-13-local-plugin-host-qq-bridge/progress.md)及相关语音任务。

详细步骤和结果见 [Windows 服务验收](windows-service-acceptance.md)。

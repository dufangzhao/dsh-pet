# Windows 桌宠 Agent MVP 交接

Windows x64 `0.1.0-agent-mvp.20261128.13` 已通过 A1–A5。桌面成品从 `fd2d6c8` 构建，日常和首用验收入口使用同一包。[需求与验收](prd.md) · [实机证据](evidence/windows-acceptance.md#13-正式包复验)

- 日常双击本机便携包目录 `dist/portable/windows-agent-mvp-20261128-13/` 内的 `Start Pet.cmd`，沿用已有资料和部署选择。[首用验收入口](<../../../../../qa/Start Pet First Use.cmd>) 使用同一包，每次创建新资料。
- 首用在气泡完成部署、Magpie 文本模型和语音设置。日常可以文字派单，也可以确认转写后派单。已实测本机文档任务、气泡原生另存和重启后读回，以及 MiMo 朗读、停止与资源回收。
- QQ 接入独立跟踪。Windows 开发和质量检查见 [Windows 开发指南](../../../../../docs/41-windows-development.md)。

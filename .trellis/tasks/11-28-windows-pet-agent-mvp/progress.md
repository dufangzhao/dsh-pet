# Windows 桌宠 Agent MVP 交接

2026-11-28 阶段收尾。代码已集成首用本地与远端部署、Magpie 文本及双路语音配置、日常语音确认发送和朗读、Windows 文档执行及导出。验收状态见 [PRD](prd.md#验收)，版本和实机数据见 [Windows 实机验收](evidence/windows-acceptance.md)。

## 接手顺序

1. **录音**。从当前源码构建新 Windows x64 候选，用独立资料走首用，保存语音后在同一进程直接录音。覆盖取消、设备权限拒绝、再次开始。若仍有 `conflict`，核对本轮绑定、功能修订号与前一张票据的取消回执。[已修复的取消契约](evidence/portable-9-voice-cancel-contract.md)
2. **文件**。从新候选的工作结果回复打开附件并核对内容。Windows 源码已通过 `.md` 和 `.txt` 附件字节回读。`.9` 已实测从设置台「对话 → 最近的任务」另存。[附件定向记录](evidence/windows-document-material-directory-sync.md)
3. **发布验收**。用同一新候选串行跑首用语音 `success`、`disabled`、`failure`、`timeout`，以及远端鉴权与桌宠退出、日常入口和任务恢复。首用测试四轮都核对零设备访问。通过后再更新日常和首用入口并按保留规则轮换。[Windows 开发](../../../docs/41-windows-development.md) · [首用验收](../../../qa/first-use-entry/README.md)

## 当前版本与检查

- 首用验收脚本指向已装配的 `0.1.0-agent-mvp.20261128.10`，日常包为 `0.1.0-local-agent.20261127.2`。阶段验收采用 `.2`、`.6`、`.9` 的实机记录，`.10` 待按上述顺序复验。
- Windows 工作区构建、六个相关包类型检查、lint 和格式检查通过。桌面套件 130 文件 / 1,247 项，服务的模型、语音和文档回归 85 项，物料仓与回复附件 44 项通过。运行时、SQLite 和 Cortico 分别通过 66、71、30 项。完整门禁见 [Trellis 项目基线](../../spec/shared/project-baseline.md#verification)。
- MiMo 语音目录与实测边界见[目录调研](research/magpie-mimo-catalog.md)。长期约定以服务、共享语音与桌面规范为准，入口由本任务的 Trellis 上下文清单提供。

# M2 进展

2026-10-28。设置台、配置、插件管理、来源权限界面与可用桌宠Demo已集成。前端由DeepSeek max实现；本次额度切换与实际执行路线见 [Demo记录](demo-status.md)，后端、集成与原生验收由主会话完成。

| 工作包 | 记录 |
| --- | --- |
| M2-01 组件与主题 | [组件验收](M2-ui-kit.md)，含Dialog焦点与真实截图 |
| M2-02 七页设置台 | [设置台验收](M2-console-ui.md)，最终集成回归23组通过 |
| M2-03 Schema表单与保存 | [配置验收](M2-config.md)，最新集成回归17组通过；固定配置桥、CAS、草稿与错误处理保留 |
| M2-04 插件管理 | [管理验收](M2-plugins.md)，受控启停、用户代码移除与数据保留；内置功能策略已在M2-05修正 |
| M2-05 来源、审批、预设与审计 | [安全验收](M2-security.md)，11组原生通过；内置逻辑卸载与显式恢复不会自动信任/启用 |
| M2-06 宿主贡献注册与清理 | [贡献记录](M2-contributions.md)，按owner清理并保留世代隔离 |
| M2-07 角色与气泡 | Demo接入真实阶段、识别文字、回复与停止；原创角色随功能启停显示/隐藏，见 [Demo记录](demo-status.md) |
| M2-08 停止与托盘 | [停止记录](M2-stop-all.md)；实际应用托盘已接入打开设置、显示桌宠、停止和退出 |

当前交付以 [Demo使用说明](../../research/docs/21-demo-guide.md)为准；13组完整应用验收、两个真实ASR模型与全工作区检查统一记在 [Demo记录](demo-status.md)。早期接口约定见 [M2契约](../../research/docs/32-m2-console-v1.md)，历史交接见 [交接说明](../../../../2026-10/10-28-plugin-settings-redesign/research/33-m2-frontend-handoff.md)。

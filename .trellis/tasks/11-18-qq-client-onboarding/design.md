# 插件栏、气泡与协议端管理页

QQ 插件在「设置 → 插件」贡献自己的管理入口，在气泡插件提供的交互接口上注册基础引导。用户从哪一处回答，客户端选择、暂缓位置和账号配置都归同一份 QQ 接入记录。气泡展示问题和选项，将操作交回 QQ 插件。设置页可以单独使用。

选定 NapCat 或 SnowLuma 后，QQ 插件负责准备独立实例或连接已有实例，记录它的类型、身份和实际管理入口。「打开服务设置」按当前选择打开该实例的 Web 界面，详细协议配置和登录由协议端处理。项目的本机宿主负责协议接入、凭据和通往 Agent 的桥接。Agent 服务负责名单、参与策略和消息投递。

QQ 插件通过[设置栏目契约](../../spec/shared/adr/0001-controlled-ui-contributions.md#插件怎样增加一个设置栏)登记气泡和侧栏入口。桌面主进程保存客户端选择、各选项的管理地址和暂缓状态，用宿主身份和配置修订校验账号提交。插件管理页和当前启用的兼容气泡共用这份进度。

生命周期与公共交互接口见[桌宠主入口与 Agent 生命周期](../../spec/shared/adr/0017-pet-entry-and-agent-lifecycle.md)。宿主侧契约见[本机宿主规范](../../spec/backend/local-plugin-host.md)，交互参考见[Coopanion 交互评审](../archive/2026-11/11-28-legacy-project-records/research/docs/02-coopanion-ui-review.md)。

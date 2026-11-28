# `.9` 日常录音取消后重试

`.9` 原生记录了清理结算后重试仍返回 `conflict`，设备计数为 0。该记录没有保存首票取消的 HTTP 回执。以下使用 Windows 上的隔离资料、真实 Companion Service HTTP 和本地模拟网关复现定位，不使用麦克风或在运行的桌宠。[原生记录](windows-acceptance.md#9-真实网关设备与任务)

1. 用服务返回的配置和 Agent ID 创建第一张票据。保持 `clientId`、`agentId`、功能修订、提供者、绑定和结束模式，仅给下一轮换一个 `captureId`。首票存在时，新一轮返回 `conflict`。[同客户端活跃采集校验](../../../../plugins/shared-voice/src/index.ts#L140)
2. `.9` Main 将完整票据传给 HTTP 客户端。旧客户端只从票据剔除 `captureId`，将 `bindingId`、`finishMode` 和音频格式等额外字段发给取消路由。路由只接收 `clientId`、`agentId`、`serviceEpoch`，所以在调用服务端取消前返回 `invalid-input`。Main 等待取消请求返回后可以结算本地释放，服务端票据仍占用客户端录音位。`.9` 随包的 `resources/app/dist/main/desktop.mjs:24760` 保留了旧编码。[取消路由](../../../../apps/companion-service/src/voice-http.ts#L122) · [Main 清理](../../../../apps/desktop/src/main/shared-voice-controller.ts#L474)

| 版本 | 取消完整票据 | 读回首票 | 同客户端重试 |
| --- | --- | --- | --- |
| 修复前 | `invalid-input` | `awaiting-audio` / `pending` | `conflict` |
| 修复后 | `cancelled` | `cancelled` / `settled` | 获得新票据 |

改动仅在客户端显式编码取消请求字段。服务端准入及 `begin` 的选择和身份校验继续执行。新增真实 HTTP 回归，断言这条路径发出零 ASR 请求。语音服务 23 项、桌面采集与宿主 12 项、文字客户端 323 项通过。[客户端修复](../../../../plugins/text-client/src/client/voice-protocol.ts#L157) · [回归](../../../../apps/companion-service/src/voice.test.ts#L674)

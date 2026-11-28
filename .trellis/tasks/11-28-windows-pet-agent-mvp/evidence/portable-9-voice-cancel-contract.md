# `.9` 日常录音取消后重试

`.9` 原生记录了清理结算后重试仍返回 `conflict`，设备计数为 0。该记录没有保存首票取消的 HTTP 回执。以下使用 Windows 上的隔离资料、真实 Companion Service HTTP 和本地模拟网关复现定位，不使用麦克风或在运行的桌宠。[原生记录](windows-acceptance.md#9-真实网关设备与任务)

1. 用服务返回的配置和 Agent ID 创建第一张票据。保持 `clientId`、`agentId`、功能修订、提供者、绑定和结束模式，仅给下一轮换一个 `captureId`。首票存在时，新一轮返回 `conflict`。[同客户端活跃采集校验](../../../../plugins/shared-voice/src/index.ts#L140)
2. `.9` Main 将完整票据传给 HTTP 客户端。旧客户端只从票据剔除 `captureId`，将 `bindingId`、`finishMode` 和音频格式等额外字段发给取消路由。路由只接收 `clientId`、`agentId`、`serviceEpoch`，所以在调用服务端取消前返回 `invalid-input`。Main 等待取消请求返回后可以结算本地释放，服务端票据仍占用客户端录音位。`.9` 随包的 `resources/app/dist/main/desktop.mjs:24760` 保留了旧编码。[取消路由](../../../../apps/companion-service/src/voice-http.ts#L122) · [Main 清理](../../../../apps/desktop/src/main/shared-voice-controller.ts#L474)

| 版本 | 取消完整票据 | 读回首票 | 同客户端重试 |
| --- | --- | --- | --- |
| 修复前 | `invalid-input` | `awaiting-audio` / `pending` | `conflict` |
| 修复后 | `cancelled` | `cancelled` / `settled` | 获得新票据 |

客户端现在显式编码取消字段。HTTP 回归确认取消后可申请新票据，期间 ASR 请求为零。[客户端修复](../../../../plugins/text-client/src/client/voice-protocol.ts#L157) · [回归](../../../../apps/companion-service/src/voice.test.ts#L733)

## 首用保存后在同一进程录音

隔离服务用真实 HTTP 验证保存后的首次采集。沿用旧绑定或旧修订号均返回 409，使用保存返回的值返回 201，上传测试音频后得到 `final` / `settled` 与预期转写。[回归](../../../../apps/companion-service/src/voice.test.ts#L306)

`.9` 首次失败时的绑定、修订号和活跃票据状态未知，原因待实机确认。复验步骤见[交接记录](../progress.md#接手顺序)。

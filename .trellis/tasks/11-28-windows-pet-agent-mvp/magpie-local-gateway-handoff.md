# 本机 Magpie 文本模型接线

## 前端协议

- `CompanionMagpieSource` 为 `'handoff' | 'local-gateway'`。渲染层共享 hook 将 `readMagpieCatalog(source?: CompanionMagpieSource)` 透传至现有 `bridge.readMagpieCatalog({ connectionId, source })`。省略 `source` 保持历史 Pet Agent handoff 行为。用户点击「连接本机 Magpie」时传 `'local-gateway'`。已经保存的直连选择可按 `connector.magpie?.source` 恢复和刷新。
- `CompanionMagpieCatalog.source` 和 `connector.magpie.source` 是可选字段。直连返回 `'local-gateway'`，无该字段按 `'handoff'` 读。目录仍返回 `ready | unlinked | empty | invalid`、`revision` 和 `{ id, label }`。`unlinked` 对直连表示本机 Magpie 未响应，`invalid` 表示收到无效身份、配置或目录。目录读和连接动作不验证推理。
- 保存沿用 `bridge.saveModel({ connectionId, command })`。直连时 `command.magpie` 传 `{ source: 'local-gateway', catalogRevision, modelId }`。选择 Pet Agent 专属目录时传 `'handoff'` 或沿用旧格式。保存时来源、目录和模型必须对应，来源不匹配或目录变更返回 `conflict`。`testModel` 和 `completeAgentSetup` 参数保持原样，由已保存绑定确认测试归属。
- 同一个模型 ID 可能在两类目录都出现。表单比对已保存选择、允许测试和应用状态时，同时匹配模型 ID 和来源。用户可显式选择其他来源，专属目录撤回时保留旧模型并提示不可用。

## 文件边界

本子任务修改 `packages/contracts/src/companion-model.ts`、`packages/contracts/src/desktop-companion.ts`、`packages/contracts/src/index.ts` 对应模型声明，`plugins/text-client/src/client/{protocol,guards}.ts` 对应模型协议，`apps/desktop/src/main/companion-client-{request,controller}.ts` 对应目录和保存分支，以及 `apps/companion-service/src/{server,model-controller}.ts` 和 `plugins/model-connection-magpie/` 对应模型实现。服务装配或本地角色如需追加测试入口，只作单点签名接线。Frontend 负责 `apps/desktop/src/renderer/`，包括 `use-companion.ts` 中的可选来源透传。语音、工作执行和其他 bridge 分支由各任务所有者维护。

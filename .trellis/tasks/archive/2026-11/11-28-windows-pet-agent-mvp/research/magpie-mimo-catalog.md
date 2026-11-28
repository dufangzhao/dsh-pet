# Magpie 下的 MiMo 语音模型

- MiMo 按量付费 Key 使用 `https://api.xiaomimimo.com/v1`。实测将该 Key 配到中国区 Token Plan 端点时，Native 目录返回 `401 invalid_key`。修正端点后，Magpie `0.1.4969` 的 Xiaomi Native 目录列出 ASR 和 TTS，通用目录 `GET /v1/models?kind=all` 只列了 ASR。不同账户及目录版本的可见性由实际请求确认。[小米鉴权说明](https://mimo.mi.com/docs/en-US/quick-start/faq/api-integration) · [Magpie Xiaomi 预设](https://usemagpie.ai/docs/xiaomi-mimo)
- 桌宠首用语音输入可选 `xiaomi/mimo-v2.5-asr`。语音输出找不到候选时可直接填 `xiaomi/mimo-v2.5-tts`。两项各自点「测试连接」。`.9` 在 Magpie `0.1.4987` 上已验证该流程。[Windows 实机验收](../evidence/windows-acceptance.md)
- 通用聊天形式的供应商测试对 ASR 曾返回 `400 Param Incorrect`。桌宠的 ASR 连通测试发送随包 WAV，TTS 连通测试校验流式响应中收到的非空 PCM。两条链路走 Magpie Native 的 Xiaomi 端点。[Magpie Native 集成](https://usemagpie.ai/docs/integrate) · [MiMo ASR](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/Speech-Recognition) · [MiMo TTS](https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5)

# 已撤回的 Windows 系统语音提案

2026-11-28 用户确认 ASR 和 TTS 均通过 Magpie 网关。当前交接以 [产品链路设计](design.md) 和 [验收要求](prd.md) 为准。下文保留用于核对早期未提交改动。

| Capability | `providerRef` | `protocol` | `modelRef` after selection | Additional setting |
| --- | --- | --- | --- | --- |
| ASR | `pet.asr-windows/windows` | `windows-sapi` | `windows-zh-cn` | |
| TTS | `pet.tts-windows/windows` | `windows-sapi-pcm16` | `windows-zh-cn` | `voice: 'windows-default'` |

Both native settings have `baseUrl: ''` and `authMode: 'none'`. The initial native model is unselected (`modelRef: ''`). No URL or credential is accepted for this provider. The credential projection reports `available: false`, `writable: false`, `source: 'none'`. The existing MiMo settings and selection survive until a user explicitly changes them. Match the Windows provider by its reference or discriminant, and preserve the exact settings shape when filling in the catalog row's `modelRef`.

- ASR changes the feature selection with the existing `POST /api/voice/settings` (`providerRef`, `expectedRevision` from the feature view, `finishMode`). TTS uses `POST /api/speech/settings` (`providerRef`, `expectedRevision` from the feature view), returning the ordinary `SpeechView`. Provider settings are saved through the existing `/provider` routes with the provider's own revision. Read the replacement binding from the successful response.
- Query the currently selected provider's existing catalog using its current binding. A Windows catalog probes the real local SAPI installation and returns at most one selectable `metadata` row for `windows-zh-cn`. Its label comes from the installed recognizer or voice. A missing Chinese recognizer/voice or a native launch failure is an explicit error. A successful catalog is a presence check. The recording and playback path still has to succeed.
- Desktop Main must continue to use the current target/owner, preserve binding/revision checks, and pass the speech selection call through the fixed IPC. No separate microphone, player, or native URL is needed. The shared decoder must accept the Windows settings and catalog protocol; the worker will update the shared HTTP codecs and service route. Desktop source files remain owned by Main and Frontend.

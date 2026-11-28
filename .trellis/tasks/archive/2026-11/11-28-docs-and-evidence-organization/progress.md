# 文档与验收归档记录

2026-11-28 完成迁移。以 `e833d3a` 和整理前的工作树为对照，共移动 816 个文件。796 个历史文件归入 Trellis 任务，17 份架构决策归入共享规格，两份探针读取的报告移至 QA 夹具，Windows 开发说明改用现行文件名。

- [早期调研与 M0–M3 归档](../11-28-legacy-project-records/prd.md)收录接入 Trellis 之前的 183 个文件。后续阶段的交接、设计和验收证据归各自任务，包括 [Windows 服务交接](../11-16-windows-service-deployment/evidence/windows-handoff-2026-11-18.md)、[精简设置预览](../../2026-10/10-31-minimal-settings-preview/evidence/screenshots/)和[首用复验](../11-25-agent-first-use-bubble/evidence/first-use-entry/README.md)。保留历史报告原始字段及其当时记录的路径。
- [现行文档](../../../../../docs/README.md)提供部署、开发和使用入口。[Windows 首用](../../../../../qa/first-use-entry/README.md)和两套静态预览保留原启动路径。构建、许可和复跑输入留在工具原有位置。
- 本次调整的探针将截图和报告写入 `.cache/`。历史 M1 报告归档，`pnpm test:m1:native` 新报告写入 `.cache/m1-native-acceptance-results.json`。继续使用的固定输入包括[两份界面报告基准](../../../../../qa/fixtures/start-design-baselines/README.md)、[ASR 下载清单](../../../../../qa/M0-asr-fixtures.json)和[语音观测器](../../../../../qa/fixtures/companion-voice-input/evidence/native-observers.mjs)、[语音专项用例](../../../../../qa/fixtures/companion-voice-input/evidence/targeted-cases.mjs)。四份历史 `workspace-check.log` 是选定的归档证据，Git 忽略规则已为其保留入口。
- 后续按 [Trellis 文档和证据约定](../../../../spec/shared/project-baseline.md#documentation-and-evidence)管理需求、进展、长期规范和可复验的证据。会话记入开发日志。

## 验收

- 816 个目的文件逐一存在且可由 Git 收录。52 个调整过的 JavaScript 探针通过 `node --check`，两份界面报告夹具与迁移前的 Git 内容逐字节一致。第一轮留在旧预览目录的 38 张截图和两份报告已移到 `.cache/qa/pre-redirect-run/`，归档证据仍与迁移前逐字节一致。
- 复核现行文档、QA、集成和规格的 895 个相对路径均能解析。历史文档另有 57 个既有缺失引用，涵盖旧工作区、外部参考源码、当时的生成目录和已移除文件。迁移未新增失效路径。
- 八项浏览器预览探针中七项通过，包括精简设置和网站风格入口。失败项在对照工作树同样等不到 `#voice-model-select`。两项主预览报告已在 `.cache/qa/` 实际生成。
- Windows 串行 QA 执行 `node --test --test-concurrency=1 --test-reporter=spec qa/probes/*.test.mjs`，当前 182 通过、1 失败、5 跳过，对照 175 通过、8 失败、5 跳过。当前失败为[执行镜像配置用例](../../../../../qa/probes/companion-service-lifecycle.test.mjs#L123)，Windows 上云执行插件启用断言失败，在迁移前对照工作树中复现。首用入口确认指向现有便携包并核对既有双击记录，本轮未重复启动桌宠实例。
- 首用和 Magpie 已验收的任务随阶段收尾归档。剩余复验集中在 [Windows Agent MVP](../../../11-28-windows-pet-agent-mvp/progress.md)。

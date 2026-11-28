# AI 桌宠项目（暂定名）

桌宠是应用主入口。目标体验是从「设置 → 插件」启用 Agent、QQ 和气泡等能力。Agent 插件默认在本机部署，退出整个桌宠应用时一同停止。选择远端挂载后，桌宠退出只断开连接，服务器可继续工作。[项目导览 · 架构、进度与路线](docs/project-overview.html) · [架构决策与验收条件](.trellis/spec/shared/adr/0017-pet-entry-and-agent-lifecycle.md)

Windows 便携版可在气泡中完成 Agent 首次连接。本地 Agent 随桌宠启停，远端地址和管理令牌在气泡中填写。Magpie 模型验收版在本地 Agent 连通后进入模型选择、保存和测试，通过后继续 QQ 引导。桌宠和设置台共用同一份模型配置。[Magpie 插件安装](integrations/magpie-pet-agent/README.md) · [共享桌面 Agent](docs/36-shared-desktop-agent.md) · [QQ 首次接入进度](.trellis/tasks/11-18-qq-client-onboarding/prd.md)

项目采用统一插件规范，用户可按需组合角色、语音、模型和其他能力。DSH 可作为集成选项。既有桌面 Demo 和独立服务各有使用说明与验证记录。[插件式桌宠指南](docs/34-plugin-pet-guide.md) · [文字 Agent 服务](docs/35-text-agent-foundation.md) · [服务验收](.trellis/tasks/archive/2026-11/11-07-text-agent-foundation/evidence/qa/companion-acceptance.md)

## 启动独立文字服务

Linux 服务端使用 Node 26.13.0+。完成依赖安装后运行 `pnpm companion:build`，配置独立的 `COMPANION_DATA_DIR` 和 `COMPANION_TOKEN`，再运行 `pnpm companion:start`。默认监听 `http://127.0.0.1:4120`；默认脚本模式有明确标记。真实模型、Docker 镜像、数据恢复与云端运行方法见[文字服务指南](docs/35-text-agent-foundation.md)。

QQ 官方机器人与 OneBot 双入口的配置、身份名单、可选语音和投递说明见[QQ 接入指南](docs/40-qq-platform-entry.md)。两个入口默认停用，沿用同一 Agent 的持久状态与工作。桌面设置台管理本地协议接入，Web 管理服务端名单和投递。

## Windows 启动入口

| 用途 | 打开方式 | 启动内容与资料 |
| --- | --- | --- |
| **正式使用** | 双击便携包内的 [Start Pet.cmd](<dist/portable/windows-first-use-20261127/Start Pet.cmd>) | 使用日常资料，沿用已保存的部署选择。 |
| **首次体验验收** | 双击 [Start Pet First Use.cmd](<qa/Start Pet First Use.cmd>) | 启动脚本指定的便携包，每次创建独立空白资料，从部署选择气泡开始。 |
| **源码开发** | 在仓库根目录运行 `pnpm dev` | 重新构建并启动桌面应用，沿用仓库内的 `.cache/pet-prototype-profile` 开发资料。 |
| **打开已有开发构建** | 双击根目录的 [启动桌宠.cmd](启动桌宠.cmd) | 用项目内的 Electron 打开已有构建和设置台，沿用开发资料。 |
| **Electron 界面预览** | 双击 [Start-Website-Style.cmd](Start-Website-Style.cmd) | 打开当前开发构建的设置界面，使用独立的 `website-source-preview` 预览资料。需要先安装依赖并完成桌面构建。 |
| **浏览器样板预览** | 双击 [Preview-Minimal-Settings.cmd](Preview-Minimal-Settings.cmd) 或 [Preview-Website-Styles.cmd](Preview-Website-Styles.cmd) | 分别在浏览器打开精简设置和网站风格的静态样板。 |

日常便携包为 `0.1.0-local-agent.20261127.2`（Windows x64）。首用验收入口、实测和后续事项见 [Windows Agent MVP 交接](.trellis/tasks/11-28-windows-pet-agent-mvp/progress.md)。

[Start-Design-Lab.cmd](Start-Design-Lab.cmd) 是历史评审脚本。当前桌面入口未接入五套方案画廊，相关样板见[风格评审记录](.trellis/tasks/archive/2026-10/10-30-start-style-families/evidence/qa/start-style-families-review.md)。

## 工作区目录

| 位置 | 用途与保留方式 |
| --- | --- |
| `apps/`、`packages/`、`plugins/`、`integrations/` | 应用、共享代码、插件和集成随 Git 管理。新建独立工作树时，放到仓库外的 `dsh-pet-worktrees/<任务名>/`。成果合入后，确认没有未提交改动或还需保留的文件，再用 `git worktree remove` 回收。 |
| `dist/portable/` | 保留当前 Windows 正式包和最近三个旧包，另存正在验收的候选包。候选通过验收、正式与首用入口均指向新版后，轮换最旧版本。需要分发 ZIP 时从对应便携包生成。 |
| `qa/`、`.trellis/tasks/` | 可复跑的公共验收脚本和夹具放在 `qa/`，每个任务的截图、结果和复跑说明留在对应的 Trellis `evidence/`。 |
| `.cache/`、`%TEMP%` | 工具下载、临时构建和隔离资料按任务归拢。验收完成后按[首用验收说明](qa/first-use-entry/README.md)退出实例及夹具、留存证据，再清理本轮临时产物。 |
| `.companion-data/`、Windows 应用资料目录、`.cache/pet-prototype-profile` | 分别存放本地 Agent 数据及锁定工具、便携版日常资料和源码开发资料，按需单独备份。长期使用的预览资料和真实账号实测资料也按持久资料管理。 |

依赖安装、固定运行时与迁移说明见 [Windows 开发指南](docs/41-windows-development.md)。

## 文档与任务

- [当前开发与使用说明](docs/README.md)
- [Trellis 开发规范与归档约定](.trellis/spec/shared/project-baseline.md#documentation-and-evidence)
- [架构决策](.trellis/spec/shared/adr/)与[项目术语](CONTEXT.md)
- [早期调研与 M0–M3 归档](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/prd.md)

## 参考项目边界

Coopanion仅作为交互、设置台与架构参考，本阶段不二开，见[ADR-0006](.trellis/spec/shared/adr/0006-reference-coopanion-without-fork.md)。这不排斥按许可复用合适的基础框架和引擎。

## 版本管理

本地 Git 主分支为 main；实现阶段按工作包审查、验证并使用约定式提交。
不提交密钥、个人聊天、录音、模型权重、依赖目录与临时截图。公开仓库：[dufangzhao/dsh-pet](https://github.com/dufangzhao/dsh-pet)，主分支为 main。

## 在 Windows 继续开发

另一台 Windows 机器的环境安装、PowerShell 启动命令、已有服务连接和当前验收入口统一见 [Windows 开发指南](docs/41-windows-development.md)。源码从 GitHub 获取；依赖与 Windows Electron 在新机器重新安装，服务数据与密钥不随 Git 迁移。

## 开发检查

现有桌面曾在 Node 24.18.0 验证；新文字服务与本轮完整工作区检查使用 Node 26.13.0 + pnpm 11.24.0。安装依赖时默认不运行第三方构建脚本；原生依赖逐项审阅。

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm -r typecheck
pnpm -r test
pnpm lint
pnpm format:check
pnpm test:qa
```

或运行 `pnpm check` 一次完成工作区类型/测试、QA回归、lint、格式与构建；该命令不接管真实鼠标或键盘。M6 服务集成测试还会创建和清理自有 Docker 夹具，需预先准备固定 codec/worker 镜像；构建方法和验收层次见[QQ 验收记录](.trellis/tasks/archive/2026-11/11-12-qq-platform-entry/evidence/qa/companion-qq-acceptance.md)与[codec 说明](plugins/qq-media-codec/README.md)，测试不会自动拉取镜像或使用真实账号。

M0-01曾为空跑；当前已有真实工作区测试、下载安全测试与Electron集成探针。

Windows上复跑M1自有原生流程：

```sh
pnpm test:m1:native
```

该命令先构建，再顺序验证 worker、迁移、权限、SDK 流、敏感管道、凭据、只读桥与实际工作结算。它启动并关闭自有 Electron 测试进程，新报告写入 `.cache/m1-native-acceptance-results.json`。早期通过结果见 [M1 历史验收快照](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/evidence/qa/M1-native-acceptance-results.json)。

```sh
pnpm dev
```

该命令重新构建并运行当前 Demo；通过托盘打开设置台。单独构建用 `pnpm build`；完整 Demo 原生验收用 `node qa/probes/demo-ui-e2e.mjs`，使用已有公开 WAV 假设备并保留真实权限判断，不采集环境音。历史 M0 说话键/ASR/窗口记录分别见[按键记录](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/evidence/qa/V-key.md)、[ASR记录](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/evidence/qa/V-03.md)、[窗口记录](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/evidence/qa/V-06.md)。

## 许可

自有代码与原创文档采用[MIT](LICENSE)。第三方代码、工具资源、模型、声音和角色不自动继承本项目许可，见[第三方材料边界](THIRD_PARTY_NOTICES.md)。

## 资料与决策的区别

调研材料是选型依据，不代表采用其中项目的代码、许可或全部功能。正式开发以用户确认后的文档和决策记录为准。

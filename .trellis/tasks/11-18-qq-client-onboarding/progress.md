# QQ 接入联调进度

2026 年 11 月 28 日，Windows 独立环境已准备到测试账号扫码。首次私聊的受控 OneBot 投递与重连去重已在 `75c1497` 验证。真实账号登录、桥接连接与好友收件待核对。

- Windows 便携候选版 `0.1.0-magpie.20261128.1` 的 Agent 进程在独立资料目录返回 `ready`。鉴权后的快照确认 `scripted` 模式、两种 QQ 来源停用、好友和群名单为空。独立桌面宿主也返回 `ready`。源码 Agent 改用 Windows 原生绝对路径后曾成功启动，后续鉴权请求返回 HTTP 403 `permission-denied`，本轮扫码改用便携版进程。
- NapCat 使用 `ghcr.io/napneko/nodenapcat` 的 Linux amd64 镜像，摘要 `sha256:c8b726cb6e8e73d80b362afd7ab92c090b8a3ca25913c3003491215fab2ba0ed`，内含 QQ `3.2.34-53644`。容器的 QQ 资料、管理配置和插件绑定到 `.cache/qq-live-win/napcat-ghcr-20261128/`，仅向 `127.0.0.1:6109` 发布管理端口。管理页返回 HTTP 200。独立 Chrome 窗口从同一容器读取实时二维码，已核对图像加载和可见性。
- 由用户用手机 QQ 扫描独立窗口里的二维码并确认。确认真实登录后，再根据[首次私聊文字步骤](../../../docs/40-qq-platform-entry.md#首次实测私聊文字)核对 OneBot 反向连接和好友收件。扫码准备阶段的实际 QQ 发送次数为零。

## 2026-11-28 · 桌宠启动弹窗复查

- 用户截图显示 Electron 主进程在 `bootSource()` 解析 `@pet/qq-official` 时抛出 `ERR_MODULE_NOT_FOUND`。QQ 接入联调当天运行过源码桌面宿主和便携测试 Agent。弹窗已消失，未能把该窗口绑定到具体的测试 PID。
- 桌宠主进程 bundle 中的 `bootSource()` 从桌宠目录解析 `@pet/qq-official`、`@pet/qq-onebot`、`@pet/local-agent-link`。02:42:12 三个本地依赖链接同时补入后，源码构建均可解析。当时的桌宠依赖清单和 lockfile 缺少这三项直接依赖。
- 02:48:01 在资源管理器双击 [Start Pet First Use.cmd](<../../../qa/Start Pet First Use.cmd>)。便携候选版 `0.1.0-magpie.20261128.1` 的 PID `37924` 使用 `pet-first-use-19333169910630`，正常显示两种部署选项。设置窗口未显示，部署方式为 `unset`、修订号为 `1`，该桌宠没有启动伴生 Agent。包内三项依赖均可解析。从桌宠菜单退出后，确认该 PID 和本轮子进程全部退出。
- Windows x64、Node 26.13.0 和 pnpm 11.24.0 下，从 `e833d3a` 导出两个独立工作区，以 `pnpm install --offline --frozen-lockfile --ignore-scripts` 分别安装。以 `apps/desktop/dist/main/desktop.mjs` 为父模块执行 ESM 解析，基线三项均抛出 `ERR_MODULE_NOT_FOUND`。只在桌宠清单和对应 lockfile importer 补入三项 `workspace:*` 后，pnpm 创建了三个桌宠依赖链接，解析均落到隔离工作区内的真实插件目录。[桌宠依赖清单](../../../apps/desktop/package.json#L44) · [桌宠 lockfile importer](../../../pnpm-lock.yaml#L184)
- 新的源码检查同时核对直接依赖声明和 ESM 解析。运行 `node --experimental-import-meta-resolve qa/fixtures/local-host/production-resolution.mjs --source <工作区绝对路径>`，基线失败，修复后通过。源码检查已接入 G0 探针的隔离安装阶段。在 Windows 上单独验证了这一步，整套 G0 探针面向 Linux。用同一夹具的原包内模式复查上述便携版，三项物理包、共享模块身份和原生脚本均通过。[解析检查](../../../qa/fixtures/local-host/production-resolution.mjs#L9) · [G0 探针](../../../qa/probes/companion-local-host-package.mjs#L113)
- 当前源码的另一份隔离快照也通过冻结安装和 `pnpm --filter @pet/desktop build`，生成的 Main 通过源码解析检查。复测时已有便携首用测试窗口，源码桌面界面启动留待下一轮单实例验收。共享工作区的依赖没有重装。
- 缓存中的桌面宿主脚本启动 `dist/local-host-app`，便携 Agent 脚本启动 `dist/local-agent/main.mjs`。现有日志没有把截图里的 `dist/main/desktop.mjs` 异常关联到具体 PID、启动脚本或 Bot。

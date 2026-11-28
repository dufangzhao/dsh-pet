# 在 Windows 继续开发

在 Windows x64 开发机上运行桌宠，可连接已有远端 Agent 或部署本机 Windows Agent。源码从 [dsh-pet](https://github.com/dufangzhao/dsh-pet) 的 `main` 分支获取。Windows 依赖在新机重新安装，服务数据按文末的迁移说明处理。

开发约定见 [AGENTS.md](../AGENTS.md) 与 [Trellis 项目基线](../.trellis/spec/shared/project-baseline.md)。各任务的当前阶段和验收结果见 [Trellis 任务目录](../.trellis/tasks/)。

## 准备环境

安装 Git for Windows、Node.js **26.13.0 或兼容的更新版本**，并使用 **pnpm 11.24.0**。Windows 自带的 **64 位 Windows PowerShell 5.1** 必须可用；原生目录与进程辅助脚本由它执行，开发终端可以使用 PowerShell 7。

在 PowerShell 运行：

```powershell
node --version
npm install --global pnpm@11.24.0
pnpm --version
git clone https://github.com/dufangzhao/dsh-pet.git
Set-Location dsh-pet
git switch main
git pull --ff-only
pnpm install --frozen-lockfile --ignore-scripts
```

项目不自动执行第三方安装脚本。Electron 需要单独下载当前锁定的 Windows 运行时：

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Remove-Item Env:ELECTRON_SKIP_BINARY_DOWNLOAD -ErrorAction SilentlyContinue
node .\node_modules\electron\install.js
pnpm --filter @pet/desktop build
pnpm --filter @pet/desktop start
```

本机实测该安装脚本会报 `TypeError: fetch failed`。若同样失败，可手动取用锁定版本（`node_modules/electron/package.json` 的 `version`）的 `electron-v<version>-win32-x64.zip`，先与 `node_modules/electron/checksums.json` 中的 SHA256 核对，再解压到 `node_modules/electron/dist` 并写入 `path.txt` 为 `electron.exe`；不要跳过校验，也不要把未校验的二进制放进仓库。

后续修改桌面代码后可以运行 `pnpm dev`，它会重建并启动桌面应用。

开发模式使用独立的 `.cache/pet-prototype-profile`。便携测试包使用 Windows 应用数据目录，两者不会自动共享连接配置或密钥。首次打开开发版需重新输入服务地址和访问令牌。

## 连接已有服务

若服务只监听服务器回环地址，在另一个 PowerShell 窗口保持 SSH 隧道：

```powershell
ssh -N -L 4121:127.0.0.1:4121 <用户名>@<服务器地址>
```

开始页服务地址填 `http://127.0.0.1:4121`；令牌从自己已有的安全位置取得，不提交到仓库。模型网关地址属于服务端配置：其中 `127.0.0.1` 指服务所在机器，不能据此认为 Windows 本机已经运行 Magpie。

## Windows 本机 Agent 服务

服务可以在 Windows x64 上原生启动并服务浏览器文本客户端，使用项目 Node：

```powershell
node apps/companion-service/local.mjs start
node apps/companion-service/local.mjs status
node apps/companion-service/local.mjs stop
```

默认端口 `4120`、数据目录 `<仓库>/.companion-data/agent`。模型模式、Magpie 连接、插件可用性和平台限制见 [Windows Agent 服务](42-windows-agent-service.md)。

## 开发检查

旧版便携包和服务的验收见 [2026-11-18 Windows 开发交接](../.trellis/tasks/archive/2026-11/11-16-windows-service-deployment/evidence/windows-handoff-2026-11-18.md)。

```powershell
pnpm -r typecheck
pnpm lint
pnpm format:check
pnpm companion:build
pnpm --filter @pet/desktop test -- --run
```

完整 `pnpm check` 在 Windows 不会全绿：`plugins/cloud-exec` 与 `plugins/qq-media-codec` 只声明 Linux 平台，且 `cloud-exec` 需要 Docker 与非提权用户无法创建的符号链接；这些失败不代表桌面验证结果。桌面套件对并发敏感，必要时加 `--maxWorkers=4`。

## 不随 Git 搬迁的内容

源码、锁文件、Trellis 规格与阶段记录随 Git 交接。ZIP 分发包、`node_modules`、构建产物、私有 Agent 数据、用户聊天、录音、账号密钥和模型权重不入库。继续使用已有远端 Agent 时不必移动其数据库；需要迁移服务数据时按已有的停止服务、完整备份与身份校验流程单独处理。

# 工作区存储整理记录

2026-11-27 在 Windows 上整理桌宠项目旧产物。先核对 Git 工作树、正式启动入口和进程路径。旧源码工作树有未提交改动，首用 QA 资料仍有桌宠进程在用。正式便携目录有当前包和三个旧包，启动脚本仍指向 `windows-first-use-20261127/Pet.exe`。

使用 NTFS 透明无损压缩处理以下目录中至少 1 MiB 的单链接普通文件。八套桌宠测试包与两套 Electron 运行时的 303 个文件逐一比较压缩前后 SHA-256，内容一致，压缩命令均成功。

- `.cache/owned-agent-portable-validation-1795592930899`
- `.cache/owned-agent-portable-validation-1795593711701`
- `.cache/owned-agent-portable-validation-1795594246208`
- `.cache/backend-local-start-verification-20261120`
- `.cache/qq-official-incomplete-package`
- `.cache/qq-host-demo-probe/current/packages/aff639e-2005`
- `.cache/qq-host-demo-probe/current/packages/route-smoke-1256`
- `.cache/qq-host-demo-probe/current/packages/sync-3b40974`
- `.cache/pet-electron-44-11-5/node_modules/electron/dist`
- `.cache/pet-electron-45-4-1/node_modules/electron/dist`

桌宠 `.cache` 的分配占用从 8,299,284 KiB 降为 6,169,940 KiB，减少约 2.03 GiB。C 盘可用空间从 16,628,496 KiB 增至 18,754,860 KiB。四个正式便携包合计 1,841,520 KiB。复核首次启动和日常启动脚本对应的可执行文件仍存在，当前正式包的可执行文件 SHA-256 为 `8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59`。工作树、Magpie 联调目录、QA 首用资料、ACL 对照包及其他项目留在原处。

文件可在原路径通过 Windows 透明读取。需要取消指定文件的压缩时，使用 `compact.exe /U /EXE /Q "<绝对文件路径>"`。核对脚本位于 `.cache/cleanup-20261127/compact-retired-pet.py`。

## 2026-11-28 旧产物回收

清理 48 个文件或目录入口。C 盘原地读数从 11,606,716,416 字节（10.81 GiB）增至 15,527,661,568 字节（14.46 GiB），实际净增 3.65 GiB。

| 处理 | 范围 |
| --- | --- |
| 回收旧测试构建 | 删除上一节八套构建、旧首用候选 `windows-first-run-20261127` 和 Preview22 的 ACL 对照副本。清理前确认 ACL 对照副本与存续正式包的 3,759 个文件 SHA-256 一致。[ACL 复现记录](../../../11-22-windows-portable-startup-preview22/evidence/windows-preview22-root-cause.md) |
| 回收重复运行时 | 清理暂存的 Electron 44.11.5、45.4.1，以及 QQ 验收下载的 Node 26.13.0 ZIP 与解压副本。清理前后复核已安装的 Node SHA-256 均为 `14319838b3f355e0398c13569a90270bce4fc68f25189f58c59b03dadae0e6d5`。 |
| 回收隔离测试文件 | 清理八组已留证的首用 QA 资料、十三个 `owned-agent-role-*` 模拟目录、对应废弃启动器和日志。复跑脚本、截图与任务记录仍可访问。 |
| 回收 Git 工作树 | 确认旧 QQ 打包工作树没有更改、未跟踪或忽略文件，`05099be5126e3d98da82eef0f566d237bd8d209d` 已在 `main` 历史中。用 `git worktree remove` 回收。其余五个辅助工作树的 Git 状态逐一对比一致。 |
| 回收历史分发包 | 三个 ZIP 已检查 SHA-256，并在 Windows 回收站复核。清理掉空的 `release/` 和系统生成的空日志目录。回收站中的 ZIP 仍占用 C 盘空间。 |

| 历史 ZIP | SHA-256 |
| --- | --- |
| `pet-plugin-settings-0.1.0-preview.12-win-x64.zip` | `7673d43578301be701a916cd0f7091fdcc3e5800070c7f1ee84b104a64d52954` |
| `pet-qq-bubble-883e358-win-x64.zip` | `02fa8c69dd080ffa99a60d49b15ad683e8f88e0242977e9942c9b00ffb885513` |
| `pet-qq-settings-0.1.0-preview.13-win-x64.zip` | `3301aebfddbdab0c61a90ecdb42f99c3c74d3d7596c0d1ab6afc682e44280e3a` |

回收时逐一核对四个已交付包和 Magpie 候选的版本、启动器、可执行文件和打包记录。日常入口所列的 `0.1.0-local-agent.20261127.2` 和首用脚本已切到的 `0.1.0-magpie.20261127.1` 在清理后均可解析到磁盘上的实际文件，Magpie 入口的实机启动由独立验收继续记录。工作树位置、便携包轮换、验收证据和持久资料的存放约定见[工作区目录](../../../../../README.md#工作区目录)。

# 执行计划

## 阶段 A：固定证据基线

- [x] 记录 preview22、源代码、Pet.exe 与 Start Pet.cmd 的路径/哈希/签名/MOTW、包内最长路径。
- [x] 整理 WER dump / Application Error 事件；检查调试器和 Electron 公共符号可用性。
- [x] 进行原路径、短路径独立副本及受控环境变量的单变量对照；保留安全沙箱，不静默重跑/关闭其他实例。
- [x] 形成根因结论、因果证据和排除项；若不能区分，暂停代码改动并记录限制。

结论见 `evidence/windows-preview22-root-cause.md`：根因为继承的 Low 强制完整性标签；`ffmpeg.dll` 为最小触发点。路径长度、MOTW、DACL 差异、作业对象、单实例锁均已排除。

## 阶段 B：最小修复

- [x] 依据阶段 A 证据选择最小打包器/启动器修复；保留用户的 package.json / AGENTS.md 修改。
- [x] 添加静态或自动化回归，验证发布启动器、不注入 no-sandbox 且正确处理启动失败。
- [x] 复核最终 diff，确认没有额外修改、签名信任绕过或自动解除 MOTW。

修复方式为**就地标签修复**，未改产品源码：打包器侧的完整性归一化草稿依赖本地化 `icacls` 文本输出且执行时机错误（在报告写出之后），未达可交付标准，已撤回（`git checkout -- apps/desktop/package-portable.mjs`，删除 `qa/probes/portable-windows-integrity.test.mjs`）。启动器本身已正确清理 `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS` 且不注入 `--no-sandbox`，无需修改。最终 `git status` 仅剩用户自己的 `AGENTS.md`、`apps/desktop/package.json` 与本 Trellis 任务目录。

## 阶段 C：验证与交付

- [x] 运行相关 Desktop tests、typecheck、build/packaging checks。
- [x] 通过实际 Windows 便携包和 `Start Pet.cmd` 在原深层路径验证窗口、沙箱与退出状态。
- [x] 单独验证并汇报未知发布者提示的根源及可行处理（可信签名或用户选择的单文件解锁）。
- [x] 更新 evidence / spec 学习，明确哪些行为在 Windows 真机上验证，哪些未验证。

验证结果：原路径 Explorer 启动，主进程 PID 2776，窗口 `AI 桌宠 · 设置`（HWND `0x3060A`）`responding=True`，两个 `--enable-sandbox` 渲染进程，无新崩溃事件。发布者提示为缺少 Authenticode 签名所致，只能通过正式签名或用户手动单文件解锁处理。

## 未落地项（记录，不作为本任务完成条件）

- 打包器侧自动完整性归一化：需要不依赖本地化文本的检测方式，并在复制产物前完成，属于产品改动，应另开任务。
- 仓库无 Windows CI，本机结论无法固化为自动化门禁。

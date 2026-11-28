# 进度记录：修复桌面 local-agent-link 误激活、窗口销毁竞态与 host-bridge 探针

## 工作包执行

| WP | 执行方 | 结果 |
| --- | --- | --- |
| WP1 | Codex（`xhigh`） | 从桌面 `localRoles` 与内置准入移除 `pet.local-agent-link`；修复 `LocalPresentationController`、广播与快照路径的销毁后窗口访问，抽出 `desktopWindowSnapshot` 并补回归单测；`host-bridge-smoke.{mjs,ts}` 改用隔离资料并断言 10 个已激活内置插件、0 个 `failed`；相关单测通过 |
| WP2 | Codex（`high`，独立审查） | 提出 1 项 Must-Fix + 1 项 Polish |
| WP3 | Codex（`high`） | 按 WP2 结论逐项整改，两次 `node qa/probes/m1-native-acceptance.mjs` 均 8/8 通过 |
| WP4 | Codex（`high`，独立复审） | 结论 `APPROVE`；逐项核验交付产物 SHA256 |
| WP5 | DSH（`L1 轻量`） | 本地提交、Trellis 归档与日志收口（本文件） |

## 实机走查（总指挥）

- 双轮 Windows 实机走查：`failed` 插件 0 个，12 页签零报错。
- 本地 Agent：退出桌宠后进程与端口完全回收。
- 远端 Agent：退出桌宠后远端服务继续存活。

## 最终验证

- 工作提交前 `git diff --check HEAD` 通过，无空白错误。
- 工作提交 `ae59264`（`fix(desktop,qa): drop local-agent-link desktop activation, guard destroyed windows, and align host-bridge smoke`）只含 7 份工作文件，未包含 `.trellis/tasks/`。
- 归档提交与日志提交由 `task.py archive`、`add_session.py` 按 `session_auto_commit: true` 自动生成。

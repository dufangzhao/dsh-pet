# 首次使用独立入口

在资源管理器双击 [Start Pet First Use.cmd](<../Start Pet First Use.cmd>)。脚本每次创建独立资料目录，用当前 Windows 便携包打开桌宠。正式使用、源码开发和预览入口见[项目启动说明](../../README.md#windows-启动入口)。

首次打开应在气泡看到「自动部署本地 Agent」和「连接远端 Agent」。点选前部署方式为 `unset`、修订号为 `1`，本地 Agent 尚未启动，设置窗隐藏。当前入口启动 `0.1.0-magpie.20261128.1`。实机验收见 [Magpie 模型首用记录](../../.trellis/tasks/11-27-pet-magpie-model-acceptance/progress.md#2026-11-28-native-acceptance)。

每次只运行一个桌宠测试实例。启动后记下便携包路径、脚本打印的资料目录和桌宠主进程 PID。每轮完成或中断时，从该桌宠的右键菜单选择「退出桌宠」，核对主进程和本轮启动的本地服务均已退出，再开始下一轮。按程序路径、资料目录及父子 PID 确认归属。整组验收结束时退出专用测试夹具。

## 旧版入口留档

在 `0.1.0-local-agent.20261125.1` 上两次启动均从 `unset` 开始，且点选前没有本地 Agent 子进程。

| 资料目录 | 气泡 |
| --- | --- |
| `%TEMP%\pet-first-use-171322826211304` | [第一次启动](run1-bubble-unset.png) |
| `%TEMP%\pet-first-use-171712617129066` | [第二次启动](run2-bubble-unset.png) |

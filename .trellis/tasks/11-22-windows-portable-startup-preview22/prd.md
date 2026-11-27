# 修复 Windows 便携版启动失败及签名警告诊断

## Goal

定位并修复用户报告的 Windows 便携版 `0.1.0-preview.22` 从深层项目目录启动失败；将此启动问题与 Windows 未知发布者提示分开处理。

## Requirements

- 以用户实际的 `Start Pet.cmd` 入口与 `dist/portable/windows-qq-official-preview.22` 包为起点，记录其完整文件/包身份、进程退出或保留状态及 Windows 事件证据。
- 通过能区分候选原因的对照试验定位启动失败；不把 `0x80000003` 单独当作根因。
- 修复应限定在启动或打包所需的最小源码范围，并添加可重复的防回归验证。
- 保留 Electron/Chromium 默认沙箱与窗口安全配置；不得静默添加 `--no-sandbox`、降低系统安全策略或自动提升权限。
- 单独判断发布者提示是 Mark-of-the-Web / 文件来源标记还是缺少可信 Authenticode 签名；不得用自签证书、隐藏提示或未核验来源的自动解锁冒充可信发布。
- 不覆盖或回滚现有用户修改（尤其 `apps/desktop/package.json` 与 `AGENTS.md`）。

## Acceptance Criteria

- [x] 根因有直接证据，且有对照结果排除至少一个主要竞争假设；若环境不足以定位，明确记录证据上限而不伪称修复完成。
- [x] 修复后的 portable 包在原深层工作区路径通过正常启动器入口启动并保留预期窗口；记录实际 Windows 运行结果。
- [x] 自动化/静态回归确认 launcher 清理必要的 Electron/Node 环境变量但不绕过沙箱，并核对打包器输出。
- [x] Windows 发布者提示给出基于文件签名与 Zone.Identifier 检查的处置结论；只有可验证签名或显式验证并由用户选择的单文件解锁可消除来源提示，不采用降低系统信任的办法。
- [x] 相关检查通过；报告没有把 Linux、静态或开发态结果说成 Windows 便携运行通过。

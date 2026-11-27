# 技术设计

## 范围与现状

本任务分别处理 portable Electron 进程异常退出和 Windows 对启动脚本的来源/签名警告。当前源打包器 `apps/desktop/package-portable.mjs` 在 Windows 输出 `Start Pet.cmd`，清理 `ELECTRON_RUN_AS_NODE`、`NODE_OPTIONS` 后以 `start` detached 启动 `Pet.exe`。现有诊断中，preview22 `Pet.exe` 在 Windows 上退出 `0x80000003`；`Application Error` 的模块是 `Pet.exe`、偏移 `0x33fa4d1`。退出码只证明断点异常，不单独指出 Electron 沙箱、路径或输入法注入等原因。项目历史中的全局 `--no-sandbox` workaround 曾使预览版启动失败，后来被撤销；不得恢复。

## 诊断策略

1. 通过 WER / Application Error 读取异常码、偏移、映像版本/哈希和 loaded modules；如可用，检查 dump 的线程栈/符号，不通过猜测替代。
2. 对实际 portable 包做受控对照：原路径、短路径的独立复制；清理与 allowlist 环境；统一隔离 userData；正常 CMD 入口与受控直启。每次记录启动参数、cwd、env 条件、退出状态、窗口状态和相关日志。
3. 对照包的 Pet.exe 哈希、Windows Zone.Identifier、ACL/路径长度，分离路径位置、文件源标记、环境变量和二进制启动问题。
4. 只有 A/B 结果能稳定区分原因后才选择产品修复。若原环境受 Windows Job Object / sandbox 限制，另行标注执行边界，不把测试宿主的策略冒充用户设备结果。

## 修复与安全边界

优先修改 `apps/desktop/package-portable.mjs` 生成的 launcher/可执行打包内容，并添加其生成结果回归。不得改变 Electron 的 sandbox、contextIsolation、nodeIntegration 或全局 SmartScreen/Attachment Manager 行为。launcher 若需改为前台直启、错误展示或显式 cwd，必须依据诊断结果；避免不相关的临时兼容路径。

未签名文件的未知发布者提示与启动崩溃独立。持久消除警告需要可信代码签名与相应证书/发布流程；自签名不等于用户信任。若仅为互联网区域标记，只有先核验来源/哈希后，用户明确选择时才可针对那份文件单独解除标记；产品不能自动解锁任意下载文件。

## 验证

- 运行 launcher/打包器静态回归与 Desktop typecheck/tests/build。
- 用 Windows 实际 portable 包从原始深层路径经 `Start Pet.cmd` 启动；观察两个预期窗口及安全配置，确认无 crash / 单实例误判。
- 记录文件哈希、签名状态、MOTW 和事件结果；签名警告处理与应用启动结果分开报告。

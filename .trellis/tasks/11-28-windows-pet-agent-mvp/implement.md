# 执行与集成

1. Backend 负责 companion-service / companion-runtime / Harness 及 Windows 工作执行链。核对模型模式、真实工具执行和回执，复用已验收的文本 Magpie 连接。
2. Architect 审查 SuperAgent 对应实现、语音与插件加载实际边界。语音 IPC 及适配器的改动与 Frontend 对齐，按不同文件所有权发起实现。
3. Frontend 负责桌宠气泡的首用和日常语音操作。复用已通过验收的本地／远端部署及 Magpie 模型表单，以主进程持有的受信桥为准。与 Backend 对齐产物结果和保存入口。
4. QA 核对真实 Magpie 模型和语音候选、Windows 设备、可复现指令和证据。实现期间可完成环境只读核对。Chief 串行协调最终一次原生包测试并检查清理。
5. 集成时运行受影响包的类型检查及测试、关键 Windows/服务合同验证、桌面构建和 diff 检查。用正式 `Start Pet.cmd` 和指到同一构建的隔离入口依次测试，不并行启动桌宠。实际供应商请求、合成音频、产物、退出分别留证。通过后更新日常入口并轮换保留旧版。

共享工作树已有未提交改动。各实现者以当前工作树为基线并走明确文件边界，不重置、不全量格式化。涉及 `apps/companion-service/src/service.ts`、`apps/desktop/src/main/index.ts`、共享 contracts 或包清单的交集先与 Chief 对齐。收尾保留原有工作树修改及其归属。

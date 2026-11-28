# Magpie 模型选择器验证

2026-11-28 在共享工作树 `e833d3a` 验证了新配置的显式来源选择和首用放行条件。选择器在没有已保存 Magpie 来源时保留空值，选定来源后才读取对应目录。已有 Magpie 元数据缺少来源时按旧版专属目录读回。同一个模型切换来源后需重新保存并验证。首用气泡根据当前绑定及本次测试命令的网络验证结果开启继续按钮。

更新旧 QQ 首用回归，使它先完成本地模型验证和语音步骤，再检查接受和关闭邀请。部署测试替身按 Main 契约返回待配置模型状态，保留本地启动失败重试、远端切换和清除管理令牌的覆盖。[Magpie 回归](../../../../../apps/desktop/tests/browser/magpie-first-use.fixture.mjs) · [QQ 首用回归](../../../../../apps/desktop/tests/browser/qq-onboarding.browser.mjs)

- `pnpm --filter @pet/desktop typecheck` 通过。
- `pnpm --filter @pet/desktop test --maxWorkers=4 --reporter=dot` 通过，129 个文件、1,215 个测试。
- Windows Chrome 加载桌宠和设置的隔离构建，两页通过测试替身读取 Main 状态，44 项浏览器检查通过。
- 选择器和浏览器回归的 ESLint、Prettier 及 `git diff --check` 通过。

原生 `.1` 包的实际界面验收由 Chief 记录。源码验证时的选择器 Git blob 为 `12171f789cf262ce6256c52243fff53923019be0`。

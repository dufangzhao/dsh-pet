---
status: accepted
date: 2026-10-24
source: 用户在Q1明确选择B
---

# 采用能力插件与受控界面贡献点

项目采用“能力 + 受控界面扩展”模式。插件除了提供可替换的模型、语音、工具等能力，也能按统一规范注册设置页、快捷命令/按钮和结果/任务面板等界面入口；宿主统一管理入口、主题、权限、状态与生命周期。首版具体开放的贡献点清单随MVP另行确认。

用户同时要求扩展性强和交互顺滑。只开放能力、固定全部普通界面会限制完整功能扩展；从首版开放可重组的整套工作台则增加不必要的兼容和性能治理成本，因此选择受控贡献点。

## 考虑过的其他选项

- A：能力可换、普通界面固定。实现更简单，但扩展常要改主程序或另开应用。
- C：高度可定制工作台。表达能力更强，但首版范围、兼容和维护成本更大。

## 后果

- 插件不能任意修改宿主DOM、绕过授权或劫持全局快捷键。
- 卸载/停用必须同步清理入口、监听、任务和资源，不能留下失效按钮。
- 统一契约需包含配置、版本、状态、错误与取消，不只是加载模块。
- 慢插件与重计算不能阻塞日常输入和角色交互；隔离技术和性能阈值仍待选。
- 该决定不选择Cordis/Cortico/DSH、Electron/Tauri或代码许可证。

## 插件怎样增加一个设置栏

普通插件在清单的 `contributes` 中声明 `kind: "settings"`，在 `config.schema` 中定义字段，在 `activate(context)` 中调用 `context.contribute(id)`。启用成功后，设置页的「插件」分组按贡献标题增加一栏。`bubble: true` 让同一份表单也出现在桌宠聊天的「插件设置」里，省略该字段时只在设置页展示。插件作者只需编写清单和激活入口。[贡献契约](../../../../packages/contracts/src/contribution.ts) · [注册示例](../../../../plugins/page-qq/src/index.ts)

例如，带有「提醒名称」字段的插件可以把下面两段配置合并进清单，并在激活时调用 `context.contribute('preferences')`。

```json
{
  "contributes": [
    {
      "id": "preferences",
      "kind": "settings",
      "section": "reminders",
      "title": { "zh-CN": "提醒设置" },
      "bubble": true
    }
  ],
  "config": {
    "version": 1,
    "schema": {
      "type": "object",
      "additionalProperties": false,
      "properties": { "label": { "type": "string", "title": "提醒名称" } }
    }
  }
}
```

默认启用的 `pet.ui-settings` 分别为设置侧栏和聊天气泡登记 `settings-surface`。停用它会同时收起两个窗口的插件栏目。可以从「设置 → 插件 → 桌面呈现」重新启用「插件设置界面」，重新打开栏目后可读回各插件已保存的值。[设置界面插件](../../../../plugins/ui-settings/plugin.json)

设置页和气泡通过 `PluginSettingsBridge` 列出当前窗口可用的栏目。普通栏位编辑该插件实例的整份配置。每次保存都附带读取时的修订号，宿主提交后通知两个窗口重新读取。未编辑的表单随之更新；有未保存输入的表单保留草稿并提示冲突。停用插件会撤回栏目及草稿，再启用时按同一插件和实例读回已保存的值。新一轮启用产生新的 `generation`，旧表单无法提交到新实例。[窗口接口](../../../../packages/contracts/src/plugin-settings.ts) · [宿主回归](../../../../apps/desktop/src/main/console-config-request.test.ts)

内置 `pet.page-qq` 用同一契约登记「QQ 接入」。宿主为随桌宠发布且通过来源核验的默认实例提供分步向导。QQ 插件启用时，即使关闭默认界面，仍可从「设置 → 插件 → QQ 接入」打开它的配置。启用提供 `bubble` 入口的兼容插件后，气泡从 QQ 已保存的客户端、账号和管理地址接着配置。停用 QQ 会收起向导和插件行的配置入口。[QQ 设置声明](../../../../plugins/page-qq/plugin.json)

### 与 DSH 内置插件的对应关系

下表使用本机安装中的包名，均省略 `@deepseek-ai/` 前缀。

| DSH 内置包 | 桌宠采用的做法 |
| --- | --- |
| `dsh-client-ui-settings` | 设置外壳承接 `settings.section` 并生成导航。桌宠的 `pet.ui-settings` 开放侧栏和气泡入口，两个窗口从宿主读取各自可展示的 `settings` 栏目。 |
| `dsh-client-ui-settings-models`、`dsh-client-ui-settings-session-log`、`dsh-client-ui-settings-web-search` | 模型、会话日志和搜索各有页面插件。桌宠沿用自己的 `pet.page-*` 命名，首个接入动态设置栏的是 `pet.page-qq`。 |
| `dsh-client-ui-plugin-manager`、`dsh-client-ui-settings-plugin-inventory`、`dsh-plugin-manager` | 插件管理界面和宿主负责清点、启停。桌宠沿用已有插件管理器和信任流程，设置页订阅已启用插件的栏目。 |
| `dsh-config-editor`、`dsh-settings` | 配置由服务统一读写。桌宠沿用已有 `ConfigService` 的实例存储和版本检查，两个窗口订阅提交结果。 |

桌宠采用 DSH 的栏目注册和变更订阅方式。第三方栏目的界面由宿主根据配置 Schema 绘制，字体、控件、键盘操作和两个窗口的保存行为保持一致。

相关：[扩展产品规格](../../../tasks/archive/2026-11/11-28-legacy-project-records/research/docs/03-extension-product-spec.md) · [选型清单](../../../tasks/archive/2026-11/11-28-legacy-project-records/research/docs/01-discovery-plan.md)

# 内置插件自动信任

**状态:** ✅ 已完成  
**日期:** 2024-11-24  
**负责人:** Chief

## 问题描述

用户取消所有插件授权后,QQ 和 Agent 两个**内置插件**显示为"不可用"状态,需要重新手动授权才能使用。

这违背了设计原则:
> "用户认为桌宠内置的本地 Agent 要求手动阅读源码和授权过于繁琐,这个信任机制应该只用于外部第三方插件,内置核心功能应该自动获得信任。"

## 根因分析

在 `packages/companion-runtime/src/plugin-host.ts` 中,`PluginManager` 的 `trust` 回调:

```typescript
trust: async (snapshot) =>
  permission.service.isTrusted(
    identity(snapshot.owner.pluginId),
    sourceFor(snapshot.owner.pluginId).fingerprint,
  ),
```

**问题:**
- 所有插件(包括内置的)都需要通过 `permission.service.isTrusted()` 检查
- 没有区分 `origin: 'builtin'` 和 `origin: 'user'`
- 导致内置插件也需要用户手动授权

## 解决方案

修改 `trust` 回调,让内置插件自动获得信任:

```typescript
trust: async (snapshot) => {
  // Built-in plugins are automatically trusted without manual authorization
  if (snapshot.origin === 'builtin') return true;
  // Third-party user plugins require explicit trust
  return permission.service.isTrusted(
    identity(snapshot.owner.pluginId),
    sourceFor(snapshot.owner.pluginId).fingerprint,
  );
},
```

## 验收标准

✅ 1. 编译通过  
⏳ 2. 重启桌宠后,Agent 和 QQ 插件自动可用(无需手动授权)  
⏳ 3. 第三方插件仍需用户明确授权

## 下一步

1. 用户重启桌宠验证
2. 如果验证通过,提交 Git commit
3. 更新插件配置 UI,改造成卡片形式(另一个任务)

## 相关文件

- `packages/companion-runtime/src/plugin-host.ts` (修改)
- `packages/host-kernel/src/runtime/plugin-manager.ts` (参考)

## 技术细节

- **插件来源标识:** `Installation.origin: 'builtin' | 'user'`
- **信任检查位置:** `PluginManager.activate()` 中的 `this.options.trust` 回调
- **权限服务:** `PermissionService.isTrusted()` 仅用于第三方插件

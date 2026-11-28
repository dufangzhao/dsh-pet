# Windows 文档附件发布的目录同步

修复前，真实文档提供者生成 `交付清单.md` 和 `Release checklist.txt`。两项均通过来源路径校验、暂存文件同步和对象硬链接，在 `objects` 目录同步时失败。两份原始输入的 `staging` 定向测试也在同一个目录同步调用失败。[来源路径校验](../../../../apps/companion-service/src/reply-materials.ts#L145)

```text
Error: EPERM: operation not permitted, fsync
  at HostMaterialStore.syncDirectory (src/material-store.ts:433:7)
  at HostMaterialStore.write (src/material-store.ts:532:7)
```

原始输入的调用点为修复前的 `src/material-store.ts:697:9`。Windows x64 原生 Node 对临时目录运行 `FileHandle.sync()` 也返回相同的 `EPERM`。

材料库在 Windows 上打开并核验目录句柄，POSIX 还同步该句柄。两个发布路径都同步普通暂存文件，以无覆盖硬链接发布，再核对目标是同一普通文件、链接数为一且长度匹配，随后检查租约并提交 `ready` 或记录原始输入托管。释放原始输入时复用目录句柄校验。[发布校验](../../../../apps/companion-service/src/material-store.ts#L426) · [对象发布](../../../../apps/companion-service/src/material-store.ts#L537) · [暂存发布](../../../../apps/companion-service/src/material-store.ts#L708) · [暂存释放](../../../../apps/companion-service/src/material-store.ts#L864)

Windows x64、Node 26.13.0、Vitest 5.0.5 上通过材料库 28 项、回复附件 16 项。两份真实文档的跨任务选择均返回 `permission-denied`。本任务选择提交了 `ready`，回读字节与原文一致，回读计算的 SHA-256 与入库元数据一致。原始输入测试回读两份字节并释放，暂存目录为空。[文档测试](../../../../apps/companion-service/src/reply-materials.test.ts#L315) · [原始输入测试](../../../../apps/companion-service/src/material-store.test.ts#L710)

普通权限下创建文件 symlink 返回 `EPERM`。Windows 的夹具用真实目录 junction 指向含相同字节的文件，验证材料目录重定向和附件祖先重定向都被拒绝。POSIX 测试保留文件 symlink 用例。硬链接替换、长度变化、越权访问、重复写入冲突、并发暂存及清理用例通过。[材料守卫](../../../../apps/companion-service/src/material-store.test.ts#L422) · [附件守卫](../../../../apps/companion-service/src/reply-materials.test.ts#L644)

```bash
pnpm --filter @pet/companion-service test src/material-store.test.ts src/reply-materials.test.ts
```

新版便携包中的工作回复附件打开仍待实机复验。

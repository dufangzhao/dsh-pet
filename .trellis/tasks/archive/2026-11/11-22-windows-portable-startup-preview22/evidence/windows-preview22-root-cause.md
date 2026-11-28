# preview.22 启动失败根因与修复证据（Windows 10.0.19045）

## 结论

`Start Pet.cmd` 点击「运行」后无窗口、无进程残留，根因是 **NTFS 继承的 Low 强制完整性标签**（`Mandatory Label\Low Mandatory Level:(OI)(CI)(NW)`）作用到了 `Pet.exe`。
Chromium/Electron 的沙箱初始化在主进程加载 DLL 阶段被低完整性阻断，触发 `STATUS_BREAKPOINT`（`0x80000003`，十进制 `2147483651`），进程在创建任何窗口之前就退出；`Start Pet.cmd` 用 `start ""` 分离启动，因此错误被吞掉，用户侧表现为「弹窗消失、桌宠没出现、无反应」。

与「未知发布者」安全警告是两件事：警告由**缺少 Authenticode 签名**引起（`Pet.exe` 与 `Start Pet.cmd` 均为 `NotSigned`），它不阻止启动，也不解释启动失败。

## 直接证据（单变量对照）

| 变量 | 结果 |
| --- | --- |
| 同一二进制、Low 标签 | `0x80000003`，无窗口 |
| 同一二进制、Medium 标签 | 正常启动 |
| 仅 `ffmpeg.dll` 从 Low 提为 Medium | **启动成功** |
| 仅其它 DLL（d3dcompiler_47 / dxcompiler / electron_wer / vk_swiftshader / vulkan-1）提为 Medium | 仍然 `0x80000003` |

最小复现：整目录复制 `node_modules/electron/dist` 到临时目录 → `icacls ... /setintegritylevel '(OI)(CI)Low'` → 必崩；整体或仅 `ffmpeg.dll` 提为 Medium → 必成。位置（深路径 / `C:\`）不是变量，已排除。

排除项：路径长度（最长全路径 224，`LongPathsEnabled=1`）、MOTW（原项目包无 `Zone.Identifier`）、DACL 差异（除标签外 ACE 一致）、Windows 作业对象（`WmiPrvSE` 脱离 job 后仍复现）、Electron 单实例锁（已清理孤儿实例后复现）。

## 修复（就地，未改产品源码）

对 `Projects/dsh-pet/dist/portable/windows-qq-official-preview.22` 内 3758 个文件执行 `icacls <file> /setintegritylevel Medium`，逐文件校验；目录保持 Low。

- `Pet.exe` SHA256 `8e84549b05d27d444da2957653200d1e0ac287eff0fc5722b92835b9e0821a59`（未变）
- `Start Pet.cmd` SHA256 `ce8616b32c458d07f2ef4b0b08bd6a47d4535bce9dcea36d5cdd9ae15dc3800b`（未变）

## 真实入口验证

原路径 `dist/portable/windows-qq-official-preview.22/Start Pet.cmd` 经 Explorer 启动：

- 主进程 PID 2776，启动于 `2026-11-23T09:09:10.410502+08:00`
- 窗口 `AI 桌宠 · 设置`，HWND `0x3060A`，`responding=True`
- 两个渲染进程带 `--enable-sandbox`（未走 `--no-sandbox` 回退）
- 无新的 Application Error / WER 事件

## 发布者警告结论

`Pet.exe` / `Start Pet.cmd` 均无 Authenticode 签名，因此「无法验证发布者」是**正确行为**，无法在保持信任的前提下消除；可选路径只有：正式代码签名（OV/EV 证书）或由用户自行核实来源后对单个文件手动「解除锁定」。不采用自签证书、关闭 SmartScreen、批量解锁或降低系统策略。

## 未验证 / 边界

- 未在其它 Windows 版本、其它机器或域环境复测。
- 未做正式代码签名，签名后的提示行为未验证。
- 打包器侧防回归未落地：曾起草 `package-portable.mjs` 的完整性归一化逻辑，但依赖本地化 `icacls` 文本输出、且在报告写出之后才执行，未达到可交付标准，已 `git checkout` 撤回；`qa/probes/portable-windows-integrity.test.mjs` 一并删除。
- 仓库内无 Windows CI，无法把本机结论固化为自动化门禁。

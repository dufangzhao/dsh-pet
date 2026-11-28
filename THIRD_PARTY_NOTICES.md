# 第三方材料与许可边界

本项目自有代码与原创文档采用[MIT许可证](LICENSE)。该声明不重新授权第三方代码、字体、模型权重、声音、角色、美术、商标或被引用的原始材料。

## 当前仓库

- 调研文档与 JSON 中的第三方资料、短摘录、文件路径和链接用于研究溯源；原始材料依其各自权利与许可。
- [既有可视化研究报告](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/research/report/ai-desktop-pet-research-20261023.html)由 visual-explainer 工具生成，其中内嵌的第三方渲染脚本/样式不因根目录 MIT 声明而被重新许可。该文件是研究交付物，不作为产品运行时代码复用；若未来要随产品分发，先核验工具包及内嵌资源许可并保留必要声明。
- Coopanion 官方截图只用于本地研究缓存，未作为产品资产纳入版本；文档中的外部截图链接不表示再分发授权。
- 已建立工程与验证依赖，精确版本见[版本基线](.trellis/tasks/archive/2026-11/11-28-legacy-project-records/evidence/qa/versions.md)，完整依赖图见[pnpm 锁文件](pnpm-lock.yaml)。Electron、React、Tailwind、Cordis、Vite、Vitest、esbuild、Morphicons 等直接依赖声明 MIT；TypeScript、Playwright 声明 Apache-2.0。分发前仍须生成完整传递依赖及 NOTICE 清单，不能只凭此摘要完成发行许可验收。
- 未把 Coopanion 或其他桌宠项目的产品源码、素材、图片或文案复制进来。

## 后续引入要求

1. 固定来源、版本/提交、许可证、适用 NOTICE 和用途，建立第三方清单。
2. 代码与模型权重分别核验；模型转换、压缩或微调不自动清除原始许可义务。
3. 声音参考录音、克隆结果、角色形象和商标独立核验，不由代码许可证覆盖。
4. 现行 Coopanion 的 AGPL 产品代码不得直接改标 MIT；其 MIT 的 Cortico 子项目也不授权复制 AGPL 桌宠 World 或受限素材。
5. 如果考虑旧版本 MIT 快照，需要单独固定代码与当时许可，检查后续差异和第三方内容；不能据此把当前版本整体视作 MIT。
6. 独立第三方插件不因遵守 SDK 就自动采用 MIT；兼容、分发和产品内安装政策另行制定。

以上是工程合规边界，不替代具体分发场景的法律审查。

## 智能体底层与加载器

- Cortico 0.2.7：MIT，Copyright (c) 2026 Phantivia，发布提交 cb9ddbd685bcccba1f29905098648f46a79b3862。保留随包 LICENSE；来源 https://github.com/Pal-AI-Lab/Cortico 。此依赖不包含 Coopanion 产品代码或角色资产。
- tsx 4.23.15：MIT，作者 privatenumber，用于 Cortico TypeScript/ESM 加载与桌面构建脚本。保留随包许可；来源 https://github.com/privatenumber/tsx 。

## 界面图标与动效

设置台使用 Morphicons 网站发布、以 Tabler outline 为字形的资源组合。17 个实际 SVG 与 IconNode 数据固定在 Tabler 提交 `ed177a085b652fe04ec4f37ced867c94621e7840`，[原始图标](apps/desktop/src/renderer/console/site-ui/assets/icons/)附 [MIT 许可](apps/desktop/src/renderer/console/site-ui/assets/TABLER-LICENSE.txt)，Copyright (c) 2020-2026 Paweł Kuna。

形变使用已安装的 morphicons 2.0.2，附其 [MIT 许可](apps/desktop/src/renderer/console/site-ui/assets/MORPHICONS-LICENSE.txt)，Copyright (c) 2026 Guillermo。字形数据不是项目自绘数据；仓库不再保留已退场的旧版网站控件原件或模型厂商图标。

## QQ transport and fixed codec (2026-11-13)

The QQ adapters are independent implementations. AstrBot's AGPL-3.0-or-later adapter and the pinned SnowLuma source archive were read as protocol/reference material; neither implementation nor their account/runtime assets were copied into the product. The SnowLuma archive has its own source-available/noncommercial terms and is not relicensed here. Fixed references and the selected interoperability profile are recorded in [QQ research](.trellis/tasks/archive/2026-11/11-12-qq-platform-entry/research/astrbot-qq.md) and [protocol environment evidence](.trellis/tasks/archive/2026-11/11-12-qq-platform-entry/research/onebot-environment.md).

The optional Docker codec contains FFmpeg 7.1.2 (the selected LGPL 2.1-or-later build), static LAME 3.100 (LGPL 2-or-later), and silk-wasm 3.7.1. The wrapper's MIT declaration does not replace the embedded SILK notices: the image retains the Russell two-clause notice and Skype SDK BSD-style notice, including its explicit no-patent-grant language. glibc and GCC runtime notices are retained as well. Source/archive integrity, build configuration and every embedded notice hash are maintained in [codec provenance](qa/fixtures/companion-qq-codec/provenance.json) and [the artifact lock](plugins/qq-media-codec/codec-image.lock.json); [codec documentation](plugins/qq-media-codec/README.md) points to the reproducible build recipe. Distribution of that image must preserve the applicable source/notice obligations rather than presenting the whole image as MIT.

The source service additionally uses ws 8.22.0 under its package MIT license. Its precise dependency graph remains in the workspace lockfile.

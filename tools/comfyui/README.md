# ComfyUI 2D 角色拆层固定工作流（See-through）

本目录固化 `单张正面立绘 -> 24 语义透明图层 + 深度排序 + 遮挡补全` 的可复现 ComfyUI 工作流，用于为 `dsh-pet` 的 2D 骨骼绑定流水线（OpenBone）产出零件素材。

## 文件说明

- [seethrough-avatar-split-gui.json](./seethrough-avatar-split-gui.json)：直接拖进 ComfyUI 网页即可使用的完整工作流（包含一键 `Download PSD` 导出与 ComfyUI 内置 `ImageCompositor` 图层检查器）。
- [seethrough-avatar-split-api.json](./seethrough-avatar-split-api.json)：供脚本通过 `/prompt` 接口无头调用的 API 工作流模板。
- [run_seethrough.py](./run_seethrough.py)：命令行执行器，自动上传正面立绘、执行拆层、拉取所有透明 PNG 与标准化 `layers.json`，自动通过**原图前景差集回补**找回 See-through 漏拆的非人类兽耳/鲸鳍耳/犄角等部件（附水平向内延展防旋转露缝），并生成 `composite_rgba.png`、`composite_preview.png` 和带标签的 `contact_sheet.png`。

## 本地 ComfyUI 前置准备

1. 安装自定义节点（MIT）：
   ```powershell
   git clone --depth 1 https://github.com/24yearsold/ComfyUI-See-through "<ComfyUI>\ComfyUI\custom_nodes\ComfyUI-See-through"
   ```
2. 将以下两个权重目录放在 `<ComfyUI>\ComfyUI\models\SeeThrough\` 下（工作流会自动优先走本地离线加载）：
   - `seethroughv0.0.2_layerdiff3d`（来源：`layerdifforg/seethroughv0.0.2_layerdiff3d`，约 9.5 GB）
   - `seethroughv0.0.1_marigold`（来源：`24yearsold/seethroughv0.0.1_marigold`，约 3.1 GB）
3. 显存与内存调参参考：
   - **RTX 4060 Ti 16 GB VRAM + 16 GB 物理内存（本机默认推荐）**：
     - `quant_mode="none"`（保留全精度 BF16 画面质量）+ `cache_tag_embeds=true` + `group_offload=false`
     - `resolution=1024`（13 层联合注意力刚好稳在 16 GB 显存内，避免 `1280` 触发 WDDM 共享内存抖动）、`num_inference_steps=25`、`resolution_depth=768`
     - 16 GB 内存机器建议确保 `ComfyUI-See-through/nodes.py` 的 `from_pretrained(...)` 传入 `torch_dtype=torch.bfloat16`，防止 7.58 GB BF16 UNet 加载时先被临时转成 15 GB FP32 导致内存崩溃。
   - **10–12 GB VRAM**：开启 `group_offload=true` 或切换 `quant_mode="nf4"`。

## 使用方式

### 方式一：ComfyUI 界面拖入（可视化调参 / 导出 PSD）

1. 启动 ComfyUI。
2. 将 [seethrough-avatar-split-gui.json](./seethrough-avatar-split-gui.json) 拖入画布。
3. 在 `1. Load Front-View Character` 中选择干净的正面全身立绘，点击运行。
4. 运行完成后：
   - 在 `8. Interactive Layer Inspector` 中可直接开关/检查每个部位图层；
   - 点击 `7. Export Layers JSON + Transparent PNGs` 上的 **Download PSD** 可一键导出分层 PSD（可直接进 Photoshop / Clip Studio / Live2D / OpenBone）。

### 方式二：命令行一键复现（自动化流水线）

确保 ComfyUI 已在 `http://127.0.0.1:8188` 启动后执行：

```powershell
python tools/comfyui/run_seethrough.py `
  --input path/to/character_front.png `
  --output path/to/out_layers `
  --prefix dafeiyu
```

输出目录结构：

```text
out_layers/
├── layers.json            # 画布尺寸、部位名、坐标框 (left/top/right/bottom)、depth_median
├── layers/                # 每个语义部位的透明 RGBA PNG（back_hair, front_hair, face, irides-l/r, mouth, tail...）
├── composite_rgba.png     # 透明底合成校验图
├── composite_preview.png  # 棋盘格合成校验图
└── contact_sheet.png      # 所有拆层缩略图总览（供快速人工/视觉复核）
```

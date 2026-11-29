#!/usr/bin/env python3
"""avatar.pack@1 素材处理管线：抠图、切帧、基线对齐、雪碧图打包、命中区拟合、清单生成。

配方模式（推荐，一次生成整包）：

    python tools/avatar-pack/process_avatar.py --spec recipe.json --out <pack_dir>

单图 / 雪碧图模式（快速验证单组素材）：

    python tools/avatar-pack/process_avatar.py --image sheet.png --grid 2x2 --pick 0,1,2 \
        --out <pack_dir> --id mypet --name 我的宠物

输出目录结构：

    <pack_dir>/avatar.json
    <pack_dir>/preview.webp
    <pack_dir>/assets/<state>.webp
    <pack_dir>/assets/expressions/<expression>.webp

处理顺序固定为「整图去背 -> 切帧 -> 统一缩放对齐 -> 导出」，因此 `--grid auto`
可以用去背后的透明缝自动找格子。
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Iterable, Sequence

import cv2
import numpy as np
from PIL import Image

BG_MODES = ("chroma-green", "chroma-magenta", "border-flood", "auto", "none")
ALIGN_MODES = ("bottom", "center")
FACING_MODES = ("left", "right")

STATE_KEYS = ("idle", "listening", "thinking", "replying", "error", "grab", "walk")
EXPRESSION_KEYS = ("neutral", "happy", "blush", "surprised", "thinking", "sad", "sleepy", "dizzy", "wink", "pat")
PROCEDURAL_PRESETS = ("jump", "wave", "nod", "shake", "spin", "bounce", "pat", "land")

AVATAR_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

CANVAS_DEFAULT = (320, 320)
TARGET_HEIGHT_RATIO_DEFAULT = 0.82
FOOT_BASELINE_Y_DEFAULT = 0.94
HEAD_SPLIT_RATIO_DEFAULT = 0.52
FPS_DEFAULT = 6.0
BORDER_TOLERANCE_DEFAULT = 12.0
ALPHA_THRESHOLD = 8
PREVIEW_SIZE = 256

HIT_MIN_POINTS = 6
HIT_MAX_POINTS = 14

PHYSICS_DEFAULTS = {
    "idleBreathAmp": 0.015,
    "idleBreathPeriodMs": 3200,
    "grabSwingStiffness": 0.12,
    "grabSwingDamping": 0.86,
    "grabMaxTiltDeg": 12,
    "landSquashAmp": 0.18,
    "walkSpeedPxPerSec": 42,
}

EXAMPLE_RECIPE = """\
配方示例（recipe.json）：
{
  "id": "dafeiyu",
  "name": "大肥鱼",
  "clips": {
    "states": {
      "idle": {"source": "idle.png", "bg": "chroma-green", "grid": "2x2", "fps": 6}
    },
    "expressions": {
      "happy": {"source": "happy.png", "bg": "border-flood"}
    }
  }
}"""


class AvatarToolError(RuntimeError):
    """可直接展示给用户的输入错误。"""


@dataclass
class ClipJob:
    key: str
    kind: str
    source: Path
    bg: str
    grid: tuple[int, int] | None
    pick: list[int] | None
    fps: float
    loop: bool
    align: str
    tolerance: float
    target_height_ratio: float
    foot_baseline_y: float
    expected_frames: int | None = None
    default_facing: str | None = None

    @property
    def rel_path(self) -> str:
        if self.kind == "expression":
            return f"assets/expressions/{self.key}.webp"
        if self.kind == "action":
            return f"assets/actions/{self.key}.webp"
        return f"assets/{self.key}.webp"


# --------------------------------------------------------------------------- 基础工具


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise AvatarToolError(message)


def _number(value: Any, name: str) -> float:
    _require(isinstance(value, (int, float)) and not isinstance(value, bool), f"{name} 必须是数字")
    return float(value)


def _tidy_number(value: float) -> float | int:
    """整数值写成整数，避免清单里出现 6.0 这类噪声。"""
    return int(value) if float(value).is_integer() else float(value)


def _ratio(value: Any, name: str) -> float:
    number = _number(value, name)
    _require(0.0 < number <= 1.0, f"{name} 必须在 (0, 1] 区间")
    return number


def _parse_canvas(value: Any) -> tuple[int, int]:
    if value is None:
        return CANVAS_DEFAULT
    if isinstance(value, str):
        match = re.fullmatch(r"(\d+)\s*[xX]\s*(\d+)", value.strip())
        _require(match is not None, f"画布尺寸格式应为 WxH，实际为 {value!r}")
        width, height = int(match.group(1)), int(match.group(2))
    elif isinstance(value, dict):
        width = value.get("width")
        height = value.get("height")
        _require(isinstance(width, int) and isinstance(height, int), "canvas 的 width/height 必须是整数")
    else:
        raise AvatarToolError("canvas 必须是 {width, height} 或 \"320x320\"")
    _require(width > 0 and height > 0, "画布尺寸必须为正")
    _require(width <= 2048 and height <= 2048, "画布尺寸上限 2048x2048")
    return width, height


def _parse_grid(value: Any) -> tuple[int, int] | None:
    if value is None or value == "auto":
        return None
    if isinstance(value, (list, tuple)) and len(value) == 2:
        rows, cols = value
    else:
        match = re.fullmatch(r"(\d+)\s*[xX]\s*(\d+)", str(value).strip())
        _require(match is not None, f"grid 格式应为 \"行x列\" 或 \"auto\"，实际为 {value!r}")
        rows, cols = int(match.group(1)), int(match.group(2))
    _require(isinstance(rows, int) and isinstance(cols, int), "grid 行列必须是整数")
    _require(rows > 0 and cols > 0, "grid 行列必须为正")
    return rows, cols


def _parse_pick(value: Any, count: int) -> list[int]:
    if value is None:
        return list(range(count))
    if isinstance(value, str):
        items = [item for item in value.replace(" ", "").split(",") if item]
        _require(all(re.fullmatch(r"-?\d+", item) for item in items), "pick 必须是逗号分隔的整数索引")
        value = [int(item) for item in items]
    _require(isinstance(value, (list, tuple)) and len(value) > 0, "pick 必须是非空整数数组")
    picked: list[int] = []
    for item in value:
        _require(isinstance(item, int) and not isinstance(item, bool), "pick 只能包含整数")
        _require(0 <= item < count, f"pick 索引 {item} 超出 0..{count - 1}")
        picked.append(item)
    return picked


def _alpha_bbox(image: Image.Image, threshold: int = ALPHA_THRESHOLD) -> tuple[int, int, int, int] | None:
    mask = np.asarray(image.getchannel("A")) > threshold
    rows = np.flatnonzero(mask.any(axis=1))
    cols = np.flatnonzero(mask.any(axis=0))
    if rows.size == 0 or cols.size == 0:
        return None
    return int(cols[0]), int(rows[0]), int(cols[-1]) + 1, int(rows[-1]) + 1


def load_rgba(path: Path) -> np.ndarray:
    try:
        with Image.open(path) as image:
            return np.array(image.convert("RGBA"))
    except (OSError, ValueError) as exc:
        raise AvatarToolError(f"无法读取图片 {path}: {exc}") from exc


# --------------------------------------------------------------------------- 背景去除


def _border_ring(rgba: np.ndarray, width: int = 3) -> np.ndarray:
    height, frame_width = rgba.shape[:2]
    band = max(1, min(width, height // 2, frame_width // 2))
    return np.concatenate(
        [
            rgba[:band].reshape(-1, 4),
            rgba[-band:].reshape(-1, 4),
            rgba[:, :band].reshape(-1, 4),
            rgba[:, -band:].reshape(-1, 4),
        ],
        axis=0,
    )


def _sample_border_color(rgba: np.ndarray) -> np.ndarray:
    ring = _border_ring(rgba)
    opaque = ring[ring[:, 3] > 200]
    sample = opaque[:, :3] if opaque.size else ring[:, :3]
    return np.median(sample, axis=0).astype(np.uint8)


def _to_lab(rgb: np.ndarray) -> np.ndarray:
    return cv2.cvtColor(rgb.astype(np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32)


def detect_bg_mode(rgba: np.ndarray) -> str:
    ring = _border_ring(rgba)
    if np.count_nonzero(ring[:, 3] > 200) * 2 < ring.shape[0]:
        return "none"
    red, green, blue = (float(channel) for channel in _sample_border_color(rgba))
    if green - max(red, blue) > 24:
        return "chroma-green"
    if min(red, blue) - green > 24:
        return "chroma-magenta"
    return "border-flood"


def _border_connected(mask: np.ndarray) -> np.ndarray:
    count, labels = cv2.connectedComponents(mask.astype(np.uint8), connectivity=8)
    if count <= 1:
        return np.zeros(mask.shape, dtype=bool)
    edges = np.concatenate([labels[0], labels[-1], labels[:, 0], labels[:, -1]])
    touching = np.unique(edges)
    touching = touching[touching != 0]
    if touching.size == 0:
        return np.zeros(mask.shape, dtype=bool)
    return np.isin(labels, touching)


def _enclosed_background(
    candidate: np.ndarray, connected: np.ndarray, rgba: np.ndarray, tolerance: float = 35.0
) -> np.ndarray:
    """找出被角色圈住、核心颜色接近幕布底色的夹缝块（如双腿或卷发间的绿幕）。

    这些块不与四边连通，靠边缘 flood-fill 够不到，但确实是背景。
    用 25 分位 ΔE 而非整块中位数，避免细窄发丝夹缝因抗锯齿边拉偏中位色而漏抠。
    只在 chroma 模式下使用：高饱和绿/品红是幕布专属特征，灰底图不启用以免误伤浅色布料。
    """
    enclosed = candidate & ~connected
    if not enclosed.any():
        return np.zeros_like(candidate)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(enclosed.astype(np.uint8), connectivity=8)
    lab = _to_lab(rgba[..., :3])
    background_lab = _to_lab(_sample_border_color(rgba)[None, None, :])[0, 0]
    found = np.zeros_like(candidate)
    for label in range(1, count):
        if stats[label, cv2.CC_STAT_AREA] < 4:
            continue
        region = labels == label
        distances = np.linalg.norm(lab[region] - background_lab, axis=1)
        if float(np.percentile(distances, 25)) < tolerance:
            found[region] = True
    return found


def _drop_small_blobs(foreground: np.ndarray) -> np.ndarray:
    count, labels, stats, _ = cv2.connectedComponentsWithStats(foreground.astype(np.uint8), connectivity=8)
    if count <= 2:
        return foreground
    areas = stats[1:, cv2.CC_STAT_AREA]
    min_area = max(1, int(round(float(areas.max()) * 0.005)))
    keep = [index + 1 for index, area in enumerate(areas) if area >= min_area]
    if not keep:
        return foreground
    return np.isin(labels, keep)


def _chroma_candidate(rgba: np.ndarray, mode: str) -> np.ndarray:
    rgb = rgba[..., :3]
    as_int = rgb.astype(np.int16)
    red, green, blue = as_int[..., 0], as_int[..., 1], as_int[..., 2]
    hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
    hue = hsv[..., 0].astype(np.int16)
    saturation = hsv[..., 1].astype(np.int16)
    value = hsv[..., 2].astype(np.int16)
    strong = (saturation >= 60) & (value >= 40)
    if mode == "chroma-green":
        spill = green - np.maximum(red, blue)
        hue_ok = (hue >= 38) & (hue <= 85)
    else:
        spill = np.minimum(red, blue) - green
        hue_ok = (hue <= 12) | (hue >= 145)
    return (hue_ok & strong & (spill > 8)) | (spill > 18)


def _border_color_candidate(rgba: np.ndarray, tolerance: float) -> np.ndarray:
    lab = cv2.cvtColor(rgba[..., :3], cv2.COLOR_RGB2LAB).astype(np.float32)
    height, width = lab.shape[:2]
    patch = max(1, min(10, height // 8, width // 8))
    corners = np.concatenate(
        [
            lab[:patch, :patch].reshape(-1, 3),
            lab[:patch, -patch:].reshape(-1, 3),
            lab[-patch:, :patch].reshape(-1, 3),
            lab[-patch:, -patch:].reshape(-1, 3),
        ],
        axis=0,
    )
    background = np.median(corners, axis=0)
    distance = np.sqrt(((lab - background) ** 2).sum(axis=2))
    return distance <= tolerance


def _soft_alpha(foreground: np.ndarray) -> np.ndarray:
    blurred = cv2.GaussianBlur((~foreground).astype(np.float32), (5, 5), 1.2)
    alpha = np.clip((1.0 - blurred) * 255.0, 0.0, 255.0).astype(np.uint8)
    core = cv2.erode(foreground.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1).astype(bool)
    alpha[core] = 255
    alpha[~foreground] = 0
    return alpha


def _despill(rgba: np.ndarray, mode: str) -> np.ndarray:
    out = rgba.copy()
    rgb = out[..., :3].astype(np.int16)
    red, green, blue = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    if mode == "chroma-green":
        spill = green - np.maximum(red, blue)
    else:
        spill = np.minimum(red, blue) - green
    edge = (out[..., 3] > 0) & (out[..., 3] < 255)
    edge = cv2.dilate(edge.astype(np.uint8), np.ones((3, 3), np.uint8), iterations=1).astype(bool)
    hit = edge & (spill > 0)
    if mode == "chroma-green":
        rgb[..., 1] = np.where(hit, np.maximum(red, blue), green)
    else:
        rgb[..., 0] = np.where(hit, green, red)
        rgb[..., 2] = np.where(hit, green, blue)
    out[..., :3] = np.clip(rgb, 0, 255).astype(np.uint8)
    return out


def remove_background(rgba: np.ndarray, mode: str, tolerance: float = BORDER_TOLERANCE_DEFAULT) -> np.ndarray:
    if mode == "auto":
        mode = detect_bg_mode(rgba)
    if mode == "none":
        return rgba
    if mode in ("chroma-green", "chroma-magenta"):
        candidate = _chroma_candidate(rgba, mode)
    elif mode == "border-flood":
        candidate = _border_color_candidate(rgba, tolerance)
    else:
        raise AvatarToolError(f"未知背景模式 {mode!r}")

    background = _border_connected(candidate)
    if mode in ("chroma-green", "chroma-magenta"):
        background = background | _enclosed_background(candidate, background, rgba)
    foreground = _drop_small_blobs(~background)
    if not foreground.any():
        raise AvatarToolError("去背后没有任何前景像素，请检查背景模式或原图")
    out = rgba.copy()
    out[..., 3] = np.minimum(out[..., 3], _soft_alpha(foreground))
    if mode in ("chroma-green", "chroma-magenta"):
        out = _despill(out, mode)
    return out


# --------------------------------------------------------------------------- 切帧


def _runs(flags: np.ndarray) -> list[tuple[int, int]]:
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for index, flag in enumerate(flags):
        if flag and start is None:
            start = index
        elif not flag and start is not None:
            runs.append((start, index))
            start = None
    if start is not None:
        runs.append((start, len(flags)))
    return runs


def _auto_boxes(rgba: np.ndarray) -> list[tuple[int, int, int, int]]:
    alpha = rgba[..., 3]
    rows = _runs(alpha.max(axis=1) > ALPHA_THRESHOLD)
    cols = _runs(alpha.max(axis=0) > ALPHA_THRESHOLD)
    if not rows or not cols:
        raise AvatarToolError("去背后整张图都是透明的，没有可切分的帧")
    return [(x0, y0, x1, y1) for y0, y1 in rows for x0, x1 in cols]


def _uniform_boxes(width: int, height: int, grid: tuple[int, int]) -> list[tuple[int, int, int, int]]:
    rows, cols = grid
    _require(rows <= height and cols <= width, f"网格 {rows}x{cols} 超出图片尺寸 {width}x{height}")
    y_edges = [round(index * height / rows) for index in range(rows + 1)]
    x_edges = [round(index * width / cols) for index in range(cols + 1)]
    return [(x_edges[c], y_edges[r], x_edges[c + 1], y_edges[r + 1]) for r in range(rows) for c in range(cols)]


def slice_frames(rgba: np.ndarray, grid: tuple[int, int] | None, pick: Any) -> list[np.ndarray]:
    height, width = rgba.shape[:2]
    boxes = _uniform_boxes(width, height, grid) if grid else _auto_boxes(rgba)
    chosen = _parse_pick(pick, len(boxes))
    frames = [rgba[y0:y1, x0:x1].copy() for x0, y0, x1, y1 in (boxes[index] for index in chosen)]
    _require(all(frame.size > 0 for frame in frames), "切分出的帧为空")
    return frames


# --------------------------------------------------------------------------- 缩放对齐


def normalize_frame(
    frame: np.ndarray,
    canvas: tuple[int, int],
    height_ratio: float,
    baseline_ratio: float,
    align: str,
) -> Image.Image:
    image = Image.fromarray(frame, "RGBA")
    bbox = _alpha_bbox(image)
    if bbox is None:
        raise AvatarToolError("切分出的帧在去背后完全透明，请检查背景模式或网格")
    content = image.crop(bbox)
    target_height = max(1, round(canvas[1] * height_ratio))
    scale = target_height / content.height
    max_width = canvas[0] * 0.98
    if content.width * scale > max_width:
        scale = max_width / content.width
    size = (max(1, round(content.width * scale)), max(1, round(content.height * scale)))
    resized = content.resize(size, Image.LANCZOS)

    placed = _alpha_bbox(resized)
    _require(placed is not None, "缩放后帧内容为空")
    # 水平始终居中；垂直按 align 决定贴基线还是居中
    offset_x = round(canvas[0] / 2 - (placed[0] + placed[2]) / 2)
    if align == "center":
        offset_y = round(canvas[1] / 2 - (placed[1] + placed[3]) / 2)
    else:
        # bbox 下边界是开区间，+1 让脚底落在基线那一行上
        offset_y = int(canvas[1] * baseline_ratio) + 1 - placed[3]
    offset_x = min(max(offset_x, 0), max(0, canvas[0] - resized.width))
    offset_y = min(max(offset_y, 0), max(0, canvas[1] - resized.height))

    result = Image.new("RGBA", canvas, (0, 0, 0, 0))
    result.alpha_composite(resized, (offset_x, offset_y))
    return result


# --------------------------------------------------------------------------- 命中区拟合


def _resample_polygon(points: np.ndarray, count: int) -> np.ndarray:
    pts = np.asarray(points, dtype=np.float64)
    closed = np.vstack([pts, pts[:1]])
    segments = np.linalg.norm(np.diff(closed, axis=0), axis=1)
    total = float(segments.sum())
    if total <= 0:
        return pts[:count]
    cumulative = np.concatenate([[0.0], np.cumsum(segments)])
    sampled = []
    for target in np.linspace(0.0, total, count, endpoint=False):
        index = int(np.searchsorted(cumulative, target, side="right") - 1)
        index = min(max(index, 0), len(segments) - 1)
        length = segments[index]
        ratio = 0.0 if length <= 0 else (target - cumulative[index]) / length
        sampled.append(closed[index] + (closed[index + 1] - closed[index]) * ratio)
    return np.asarray(sampled, dtype=np.float64)


def _approx_polygon(hull: np.ndarray, min_points: int, max_points: int) -> np.ndarray:
    points = hull.reshape(-1, 2)
    if min_points <= len(points) <= max_points:
        return points.astype(np.float64)
    perimeter = cv2.arcLength(hull, True)
    low, high = 0.0, max(0.35 * perimeter, 1.0)
    for _ in range(28):
        epsilon = (low + high) / 2
        approx = cv2.approxPolyDP(hull, epsilon, True).reshape(-1, 2)
        if len(approx) > max_points:
            low = epsilon
        elif len(approx) < min_points:
            high = epsilon
        else:
            return approx.astype(np.float64)
    resampled = _resample_polygon(points, min_points)
    if len(resampled) > max_points:
        resampled = _resample_polygon(resampled, max_points)
    return resampled


def _fit_polygon(mask: np.ndarray, canvas: tuple[int, int], label: str) -> dict[str, Any]:
    binary = (mask > ALPHA_THRESHOLD).astype(np.uint8) * 255
    contours, _ = cv2.findContours(binary, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        raise AvatarToolError(f"{label} 命中区没有可用轮廓，请检查 headSplitRatio 或 idle 首帧")
    contour = max(contours, key=cv2.contourArea)
    if cv2.contourArea(contour) < 16:
        raise AvatarToolError(f"{label} 命中区轮廓过小（{cv2.contourArea(contour):.0f}px²）")
    points = _approx_polygon(cv2.convexHull(contour), HIT_MIN_POINTS, HIT_MAX_POINTS)
    width, height = canvas
    # 契约（packages/contracts/src/avatar-pack.ts）要求命中区坐标是 0..1 归一化值
    rounded = [
        {
            "x": round(min(max(float(x) / width, 0.0), 1.0), 4),
            "y": round(min(max(float(y) / height, 0.0), 1.0), 4),
        }
        for x, y in points
    ]
    return {"kind": "polygon", "points": rounded}


def fit_hit_regions(frame: Image.Image, canvas: tuple[int, int], head_split_ratio: float) -> dict[str, Any]:
    alpha = np.asarray(frame.getchannel("A"))
    height = alpha.shape[0]
    split = min(max(int(round(height * head_split_ratio)), 1), height - 1)
    head_mask = np.zeros_like(alpha)
    head_mask[:split] = alpha[:split]
    body_mask = np.zeros_like(alpha)
    body_mask[split:] = alpha[split:]
    return {
        "head": [_fit_polygon(head_mask, canvas, "head")],
        "body": [_fit_polygon(body_mask, canvas, "body")],
    }


# --------------------------------------------------------------------------- 导出


def export_clip(frames: Sequence[Image.Image], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    if len(frames) == 1:
        sheet = frames[0]
    else:
        width, height = frames[0].size
        sheet = Image.new("RGBA", (width * len(frames), height), (0, 0, 0, 0))
        for index, frame in enumerate(frames):
            sheet.alpha_composite(frame, (index * width, 0))
    sheet.save(path, "WEBP", quality=92, method=6)


def export_preview(frame: Image.Image, path: Path) -> None:
    frame.resize((PREVIEW_SIZE, PREVIEW_SIZE), Image.LANCZOS).save(path, "WEBP", quality=92, method=6)


# --------------------------------------------------------------------------- 配方与清单


def load_recipe(path: Path) -> dict[str, Any]:
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise AvatarToolError(f"无法读取配方 {path}: {exc}") from exc
    try:
        data = json.loads(text)
    except json.JSONDecodeError as exc:
        raise AvatarToolError(f"配方 {path} 不是合法 JSON: {exc}") from exc
    _require(isinstance(data, dict), "配方根节点必须是对象")
    return data


def _pack_meta(recipe: dict[str, Any], out_dir: Path) -> dict[str, str]:
    avatar_id = recipe.get("id") or out_dir.name
    _require(isinstance(avatar_id, str), "id 必须是字符串")
    _require(
        AVATAR_ID_PATTERN.fullmatch(avatar_id) is not None,
        f"id {avatar_id!r} 不匹配 {AVATAR_ID_PATTERN.pattern}",
    )
    name = recipe.get("name") or avatar_id
    _require(isinstance(name, str) and name.strip(), "name 必须是非空字符串")
    return {
        "id": avatar_id,
        "name": name,
        "version": str(recipe.get("version") or "1.0.0"),
        "author": str(recipe.get("author") or "anonymous"),
        "license": str(recipe.get("license") or "MIT"),
        "description": str(recipe.get("description") or ""),
    }


def _clip_jobs(
    recipe: dict[str, Any],
    base_dir: Path,
    canvas: tuple[int, int],
    layout: dict[str, Any],
    args: argparse.Namespace,
) -> list[ClipJob]:
    clips = recipe.get("clips")
    _require(isinstance(clips, dict), "配方缺少 clips 对象")
    states = clips.get("states") or {}
    expressions = clips.get("expressions") or {}
    action_clips = clips.get("actions") or {}
    _require(isinstance(states, dict) and states, "配方缺少 clips.states（至少需要 idle）")
    _require(isinstance(expressions, dict), "clips.expressions 必须是对象")
    _require(isinstance(action_clips, dict), "clips.actions 必须是对象")

    default_bg = recipe.get("bg") or args.bg or "auto"
    default_grid = recipe.get("grid") if recipe.get("grid") is not None else args.grid
    default_fps = recipe.get("fps") or args.fps or FPS_DEFAULT

    jobs: list[ClipJob] = []
    for kind, table, allowed in (
        ("state", states, STATE_KEYS),
        ("expression", expressions, EXPRESSION_KEYS),
        ("action", action_clips, None),
    ):
        for key, raw in table.items():
            if allowed is not None:
                _require(key in allowed, f"未知 {kind} key {key!r}，允许：{', '.join(allowed)}")
            else:
                _require(
                    isinstance(key, str) and AVATAR_ID_PATTERN.fullmatch(key) is not None,
                    f"action clip key {key!r} 不匹配 {AVATAR_ID_PATTERN.pattern}",
                )
            _require(isinstance(raw, dict), f"{kind} {key} 的配置必须是对象")
            source = raw.get("source")
            _require(isinstance(source, str) and source.strip(), f"{kind} {key} 缺少 source")
            source_path = Path(source)
            if not source_path.is_absolute():
                source_path = (base_dir / source_path).resolve()
            _require(source_path.is_file(), f"{kind} {key} 的素材不存在: {source_path}")
            grid = _parse_grid(raw.get("grid", default_grid))
            align = raw.get("align") or args.align or "bottom"
            _require(align in ALIGN_MODES, f"{kind} {key} 的 align 只能是 {ALIGN_MODES}")
            bg = raw.get("bg") or default_bg
            _require(bg in BG_MODES, f"{kind} {key} 的 bg 只能是 {BG_MODES}")
            frames_hint = raw.get("frames")
            if frames_hint is not None:
                _require(isinstance(frames_hint, int) and frames_hint > 0, f"{kind} {key} 的 frames 必须为正整数")
            default_facing = raw.get("defaultFacing")
            if default_facing is not None:
                _require(default_facing in FACING_MODES, f"{kind} {key} 的 defaultFacing 只能是 {FACING_MODES}")
            jobs.append(
                ClipJob(
                    key=key,
                    kind=kind,
                    source=source_path,
                    bg=bg,
                    grid=grid,
                    pick=raw.get("pick"),
                    fps=float(raw.get("fps") or default_fps),
                    loop=bool(raw.get("loop", True)),
                    align=align,
                    tolerance=float(raw.get("tolerance") or BORDER_TOLERANCE_DEFAULT),
                    target_height_ratio=_ratio(
                        raw.get("targetHeightRatio", layout["targetHeightRatio"]), "targetHeightRatio"
                    ),
                    foot_baseline_y=_ratio(
                        raw.get("footBaselineY", layout["footBaselineY"]), "footBaselineY"
                    ),
                    expected_frames=frames_hint,
                    default_facing=default_facing,
                )
            )
    _require(any(job.key == "idle" for job in jobs), "配方必须包含 idle 状态（命中区从 idle 首帧拟合）")
    return jobs


def _expand_action(name: str, raw: Any, clips: dict[str, dict[str, Any]]) -> dict[str, Any]:
    _require(isinstance(raw, dict), f"action {name} 必须是对象")
    action = dict(raw)
    duration = action.get("durationMs")
    _require(
        isinstance(duration, (int, float)) and not isinstance(duration, bool) and duration > 0,
        f"action {name} 的 durationMs 必须是正数",
    )
    clip = action.get("clip")
    if isinstance(clip, str):
        _require(clip in clips, f"action {name} 引用了不存在的 clip {clip!r}")
        action["clip"] = dict(clips[clip])
    elif clip is not None:
        _require(isinstance(clip, dict), f"action {name} 的 clip 必须是 clip 名称或对象")
    procedural = action.get("procedural")
    if procedural is not None:
        _require(procedural in PROCEDURAL_PRESETS, f"action {name} 的 procedural 只能是 {PROCEDURAL_PRESETS}")
    return action


def _ordered_keys(keys: Iterable[str], canonical: Sequence[str]) -> list[str]:
    rank = {key: index for index, key in enumerate(canonical)}
    return sorted(keys, key=lambda key: (rank.get(key, len(rank)), key))


def build_pack(recipe: dict[str, Any], base_dir: Path, out_dir: Path, args: argparse.Namespace) -> dict[str, Any]:
    meta = _pack_meta(recipe, out_dir)
    canvas = _parse_canvas(recipe.get("canvas", args.frame_size))
    raw_layout = recipe.get("layout") or {}
    _require(isinstance(raw_layout, dict), "layout 必须是对象")
    layout = {
        "targetHeightRatio": _ratio(
            raw_layout.get("targetHeightRatio", args.target_height_ratio or TARGET_HEIGHT_RATIO_DEFAULT),
            "layout.targetHeightRatio",
        ),
        "footBaselineY": _ratio(
            raw_layout.get("footBaselineY", args.foot_baseline_y or FOOT_BASELINE_Y_DEFAULT),
            "layout.footBaselineY",
        ),
        "headSplitRatio": _ratio(
            raw_layout.get("headSplitRatio", args.head_split_ratio or HEAD_SPLIT_RATIO_DEFAULT),
            "layout.headSplitRatio",
        ),
    }
    jobs = _clip_jobs(recipe, base_dir, canvas, layout, args)
    out_dir.mkdir(parents=True, exist_ok=True)

    state_specs: dict[str, dict[str, Any]] = {}
    expression_specs: dict[str, dict[str, Any]] = {}
    action_clip_specs: dict[str, dict[str, Any]] = {}
    idle_first: Image.Image | None = None
    for job in jobs:
        rgba = remove_background(load_rgba(job.source), job.bg, job.tolerance)
        frames = slice_frames(rgba, job.grid, job.pick)
        if job.expected_frames is not None:
            _require(
                len(frames) == job.expected_frames,
                f"{job.kind} {job.key} 声明 {job.expected_frames} 帧，实际切出 {len(frames)} 帧",
            )
        normalized = [
            normalize_frame(frame, canvas, job.target_height_ratio, job.foot_baseline_y, job.align)
            for frame in frames
        ]
        export_clip(normalized, out_dir / job.rel_path)
        if job.key == "idle" and idle_first is None:
            idle_first = normalized[0]
        spec: dict[str, Any] = {
            "src": job.rel_path,
            "frameWidth": canvas[0],
            "frameHeight": canvas[1],
            "frames": len(normalized),
            "fps": _tidy_number(job.fps),
            "loop": job.loop and len(normalized) > 1,
        }
        if job.default_facing is not None:
            spec["defaultFacing"] = job.default_facing
        target_specs = (
            state_specs
            if job.kind == "state"
            else expression_specs
            if job.kind == "expression"
            else action_clip_specs
        )
        target_specs[job.key] = spec
        print(f"  {job.kind:<10} {job.key:<11} {len(normalized)} 帧 <- {job.source.name}")

    _require(idle_first is not None, "缺少 idle 首帧，无法生成预览与命中区")
    export_preview(idle_first, out_dir / "preview.webp")
    hit_regions = fit_hit_regions(idle_first, canvas, layout["headSplitRatio"])

    physics = dict(PHYSICS_DEFAULTS)
    raw_physics = recipe.get("physics") or {}
    _require(isinstance(raw_physics, dict), "physics 必须是对象")
    for key, value in raw_physics.items():
        _require(key in PHYSICS_DEFAULTS, f"physics 未知字段 {key!r}")
        physics[key] = _tidy_number(_number(value, f"physics.{key}"))

    raw_actions = recipe.get("actions") or {}
    _require(isinstance(raw_actions, dict), "actions 必须是对象")
    clip_lookup = {**state_specs, **expression_specs, **action_clip_specs}
    actions = {name: _expand_action(name, value, clip_lookup) for name, value in raw_actions.items()}

    raw_vocab = recipe.get("vocab") or {}
    _require(isinstance(raw_vocab, dict), "vocab 必须是对象")
    vocab = {"actions": raw_vocab.get("actions") or {}, "expressions": raw_vocab.get("expressions") or {}}
    for group in ("actions", "expressions"):
        _require(isinstance(vocab[group], dict), f"vocab.{group} 必须是对象")
        for alias, words in vocab[group].items():
            _require(isinstance(words, list), f"vocab.{group}.{alias} 必须是字符串数组")

    states = {key: state_specs[key] for key in _ordered_keys(state_specs, STATE_KEYS)}
    expressions = {key: expression_specs[key] for key in _ordered_keys(expression_specs, EXPRESSION_KEYS)}

    manifest = {
        "schemaVersion": 1,
        **meta,
        "renderer": "sprite",
        "preview": "preview.webp",
        "canvas": {"width": canvas[0], "height": canvas[1]},
        "anchors": {"footBaselineY": layout["footBaselineY"]},
        "hitRegions": hit_regions,
        "physics": physics,
        "states": states,
        "expressions": expressions,
        "actions": actions,
        "vocab": vocab,
    }
    (out_dir / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


def recipe_from_args(args: argparse.Namespace) -> dict[str, Any]:
    _require(args.image is not None, "缺少 --image")
    state = args.state or "idle"
    clip: dict[str, Any] = {"source": str(args.image.resolve())}
    for key, value in (
        ("bg", args.bg),
        ("grid", args.grid),
        ("pick", args.pick),
        ("align", args.align),
        ("fps", args.fps),
    ):
        if value is not None:
            clip[key] = value
    return {
        "id": args.id,
        "name": args.name,
        "version": args.version,
        "author": args.author,
        "license": args.license,
        "description": args.description,
        "canvas": args.frame_size,
        "clips": {"states": {state: clip}},
    }


# --------------------------------------------------------------------------- CLI


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="process_avatar.py",
        description="把原图/雪碧图处理成 avatar.pack@1 形象包（去背、切帧、脚底对齐、WebP、命中区、avatar.json）。",
        epilog=EXAMPLE_RECIPE,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--spec", type=Path, help="配方 JSON 路径；素材 source 相对配方文件所在目录解析")
    source.add_argument("--image", type=Path, help="单图或雪碧图路径（命令行模式）")
    parser.add_argument("--out", type=Path, required=True, help="形象包输出目录")

    parser.add_argument("--id", help="形象 id（默认取输出目录名），须匹配 ^[a-z0-9][a-z0-9_-]{0,63}$")
    parser.add_argument("--name", help="展示名称")
    parser.add_argument("--version", default="1.0.0", help="版本号（默认 1.0.0）")
    parser.add_argument("--author", default="", help="作者")
    parser.add_argument("--license", default="MIT", help="许可证（默认 MIT）")
    parser.add_argument("--description", default="", help="简介")

    parser.add_argument("--bg", choices=BG_MODES, help="去背模式（默认 auto）")
    parser.add_argument("--grid", help="网格切分：\"2x2\" / \"1x3\" / \"auto\"（默认 auto）")
    parser.add_argument("--pick", help="按索引取帧并重排，如 \"0,1,2\"")
    parser.add_argument("--state", help="命令行模式写入的状态 key（默认 idle）")
    parser.add_argument("--fps", type=float, help=f"帧率（默认 {FPS_DEFAULT:g}）")
    parser.add_argument("--align", choices=ALIGN_MODES, help="垂直对齐：bottom 贴脚底基线，center 居中（默认 bottom）")

    parser.add_argument("--frame-size", default="320x320", help="单帧画布 WxH（默认 320x320）")
    parser.add_argument("--target-height-ratio", type=float, help="角色高度占画布比例（默认 0.82）")
    parser.add_argument("--foot-baseline-y", type=float, help="脚底基线比例（默认 0.94）")
    parser.add_argument("--head-split-ratio", type=float, help="头部/躯干分界比例（默认 0.52）")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.spec:
            recipe = load_recipe(args.spec)
            base_dir = args.spec.resolve().parent
        else:
            recipe = recipe_from_args(args)
            base_dir = Path.cwd()
        print(f"处理形象包 -> {args.out}")
        manifest = build_pack(recipe, base_dir, args.out, args)
    except AvatarToolError as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"错误: {exc}", file=sys.stderr)
        return 1
    states = len(manifest["states"])
    expressions = len(manifest["expressions"])
    print(f"完成: {manifest['id']}（{states} 个状态、{expressions} 个表情）-> {args.out / 'avatar.json'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

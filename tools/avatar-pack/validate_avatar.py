#!/usr/bin/env python3
"""avatar.pack@1 离线校验器。

    python tools/avatar-pack/validate_avatar.py <pack_dir> [--json]

逐项检查：清单结构与 id、渲染器、资源路径安全与体积、图片实测尺寸与 Alpha、
hitRegions 形状与范围。全部通过退出码 0，任一失败打印逐项错误并退出码 1。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import stat
import sys
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath
from typing import Any, Iterator, Sequence

import cv2
import numpy as np
from PIL import Image

AVATAR_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
RENDERERS = ("sprite", "svg", "puppet")
STATE_KEYS = ("idle", "listening", "thinking", "replying", "error", "grab", "walk")
EXPRESSION_KEYS = ("neutral", "happy", "blush", "surprised", "thinking", "sad", "sleepy", "dizzy", "wink", "pat")
PROCEDURAL_PRESETS = ("jump", "wave", "nod", "shake", "spin", "bounce", "pat", "land")
TAG_MAX_LENGTH = 32
# 与 packages/contracts/src/avatar-pack.ts 同步，避免依赖运行时 Unicode 数据库。
_LABEL_WORD = r"[A-Za-z0-9_\u00C0-\u024F\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF-]+"
_AVATAR_LABEL_PATTERN = re.compile(rf"{_LABEL_WORD}(?: {_LABEL_WORD})*")
VOCAB_MAX_ENTRIES = 24
MAX_FRAMES = 120
RASTER_EXTENSIONS = {".webp", ".png"}
ALLOWED_EXTENSIONS = {".webp", ".png", ".svg"}
RIG_EXTENSIONS = (".obone", ".obonb")
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_RIG_BYTES = 8 * 1024 * 1024
MAX_TOTAL_BYTES = 16 * 1024 * 1024
MAX_ENTRIES = 1024
MAX_MANIFEST_BYTES = 65536
INVALID_PATH_CHARS = re.compile(r'[<>:"\\|?*%#\x00-\x1f]')
WINDOWS_RESERVED = re.compile(r"^(?:con|prn|aux|nul|null|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)", re.IGNORECASE | re.ASCII)
SVG_ROOT = "{http://www.w3.org/2000/svg}svg"


def _is_number(value: Any) -> bool:
    return type(value) is int or (isinstance(value, float) and math.isfinite(value))


def _is_integer(value: Any) -> bool:
    return _is_number(value) and (isinstance(value, int) or value.is_integer())


def _check_fields(value: dict[str, Any], fields: Sequence[str], label: str, errors: list[str]) -> None:
    for key in sorted(value.keys() - set(fields)):
        errors.append(f"{label} 含未知字段 {key!r}")


def _check_json_budget(manifest: dict[str, Any]) -> None:
    # Keep the serialized manifest and member budget aligned with jsonPreflight.
    keys = 0
    stack: list[tuple[Any, int]] = [(manifest, 0)]
    while stack:
        value, depth = stack.pop()
        if isinstance(value, (dict, list)):
            keys += len(value)
            if depth > 32 or keys > 4096:
                raise ValueError("清单嵌套或字段数量超过上限")
            if isinstance(value, dict):
                if value.keys() & {"__proto__", "constructor", "prototype"}:
                    raise ValueError("清单含保留字段")
                value = value.values()
            stack.extend((item, depth + 1) for item in value)
        elif isinstance(value, float) and not math.isfinite(value):
            raise ValueError("清单包含非有限数值")


def _safe_path(rel: Any) -> str | None:
    """返回错误信息；None 表示路径合法。"""
    if not isinstance(rel, str) or not rel or len(rel.encode("utf-16-le", errors="surrogatepass")) > 480:
        return "资源路径必须是 1..240 UTF-16 代码单元的字符串"
    if "\\" in rel:
        return f"资源路径不能包含反斜杠: {rel!r}"
    if rel.startswith("/") or re.match(r"^[A-Za-z]:", rel):
        return f"资源路径不能是绝对路径: {rel!r}"
    parts = rel.split("/")
    if any(part in ("..", ".") for part in parts):
        return f"资源路径不能包含 .. 或 . 段: {rel!r}"
    if any(not part or INVALID_PATH_CHARS.search(part) or part.endswith((" ", ".")) for part in parts):
        return f"资源路径含非法字符或路径段: {rel!r}"
    if any(WINDOWS_RESERVED.match(part) for part in parts):
        return f"资源路径包含 Windows 保留名称: {rel!r}"
    return None


def _clip_ref(value: Any) -> dict[str, Any] | None:
    if isinstance(value, dict) and isinstance(value.get("src"), str):
        return value
    return None


def _collect_files(pack_dir: Path, errors: list[str]) -> dict[str, int]:
    files: dict[str, int] = {}
    paths: set[str] = set()
    directories = [pack_dir]
    while directories:
        for entry in directories.pop().iterdir():
            rel = entry.relative_to(pack_dir).as_posix()
            problem = _safe_path(rel)
            if problem is not None:
                errors.append(problem)
                continue
            key = rel.lower()
            if key in paths:
                errors.append(f"形象包有重复的文件名: {rel}")
                continue
            if len(paths) >= MAX_ENTRIES:
                errors.append("形象包文件或目录数量超过上限")
                return files
            paths.add(key)
            info = entry.lstat()
            if stat.S_ISLNK(info.st_mode) or entry.resolve() != entry:
                errors.append(f"形象包不允许符号链接或目录联接: {rel}")
            elif stat.S_ISDIR(info.st_mode):
                directories.append(entry)
            elif not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                errors.append(f"形象包需要单一普通文件: {rel}")
            else:
                limit = MAX_RIG_BYTES if rel.endswith(RIG_EXTENSIONS) else MAX_FILE_BYTES
                if info.st_size > limit:
                    limit_mb = limit // (1024 * 1024)
                    errors.append(f"{rel} 单文件 {info.st_size} 字节，超过 {limit_mb} MB 上限")
                files[rel] = info.st_size
    return files


def _rig_source(manifest: dict[str, Any], errors: list[str]) -> str | None:
    if manifest.get("renderer") != "puppet":
        if "rig" in manifest:
            errors.append("只有 puppet 渲染器可以声明 rig")
        return None
    rig = manifest.get("rig")
    if not isinstance(rig, dict):
        errors.append("puppet 必须声明 rig 对象")
        return None
    _check_fields(rig, ("src", "stateMachine"), "rig", errors)
    machine = rig.get("stateMachine")
    if not isinstance(machine, str) or not 1 <= len(machine) <= 64:
        errors.append("rig.stateMachine 必须是 1..64 字符的字符串")
    rel = rig.get("src")
    problem = _safe_path(rel)
    if problem is not None:
        errors.append(f"rig.src: {problem}")
    elif not rel.endswith(RIG_EXTENSIONS):
        errors.append("rig.src 必须指向 .obone 或 .obonb 文件")
    else:
        return rel
    return None


def _check_rig_file(file: Path) -> None:
    def reject_constant(value: str) -> None:
        raise ValueError(f"不是合法 JSON 常量: {value}")

    with file.open("rb") as stream:
        if file.name.endswith(".obonb"):
            header = stream.read(6)
            if len(header) < 6 or header[:4] != b"OBNB" or header[4] > 1:
                raise ValueError("OBNB 文件头或版本无效")
            return
        data = stream.read(MAX_RIG_BYTES + 1)
    if len(data) > MAX_RIG_BYTES:
        raise ValueError("骨骼文件超过 8 MB 上限")
    doc = json.loads(data.decode("utf-8-sig"), parse_constant=reject_constant)
    if (not isinstance(doc, dict) or not isinstance(doc.get("skeleton"), dict)
            or not isinstance(doc.get("stateMachines"), list)):
        raise ValueError("需要 skeleton 对象与 stateMachines 数组")


def _iter_assets(
    manifest: dict[str, Any], errors: list[str]
) -> Iterator[tuple[str, dict[str, Any], bool]]:
    """产出 (标签, clip 引用, 是否为预览图)。预览图不参与雪碧图尺寸推导。"""
    preview = manifest.get("preview")
    if preview is not None:
        if not isinstance(preview, str):
            errors.append(f"preview: 必须是相对路径字符串或 null，实际为 {preview!r}")
        else:
            yield "preview", {"src": preview}, True
    for group in ("states", "expressions"):
        table = manifest.get(group)
        if not isinstance(table, dict):
            continue
        for key, value in table.items():
            ref = _clip_ref(value)
            if ref is None:
                errors.append(f"{group}.{key}: 必须是完整 clip 对象（含 src/frameWidth/frameHeight/frames/fps/loop），实际为 {value!r}")
                continue
            yield f"{group}.{key}", ref, False
    actions = manifest.get("actions")
    if isinstance(actions, dict):
        for key, value in actions.items():
            if not isinstance(value, dict):
                errors.append(f"actions.{key}: 必须是对象")
                continue
            if "clip" not in value:
                continue
            clip = value["clip"]
            ref = _clip_ref(clip)
            if ref is None:
                errors.append(f"actions.{key}.clip: 必须是完整 clip 对象，实际为 {clip!r}")
                continue
            yield f"actions.{key}.clip", ref, False


def _clip_dimensions(ref: dict[str, Any], canvas: dict[str, int], label: str, errors: list[str]) -> tuple[int, int, int]:
    _check_fields(ref, ("src", "frameWidth", "frameHeight", "frames", "fps", "loop", "defaultFacing"), label, errors)
    for required in ("frameWidth", "frameHeight", "frames", "fps", "loop"):
        if required not in ref:
            errors.append(f"{label}: clip 缺少必填字段 {required}")
    frames = ref.get("frames", 1)
    if not _is_integer(frames) or frames <= 0:
        errors.append(f"{label}: frames 必须是正整数")
        frames = 1
    elif frames > MAX_FRAMES:
        errors.append(f"{label}: frames={frames} 超过上限 {MAX_FRAMES}")
    def dimension(name: str, axis: str) -> int:
        value = ref.get(name)
        if not _is_integer(value) or not 1 <= value <= 2048:
            errors.append(f"{label}: {name} 必须是 1..2048 的整数")
            return canvas[axis]
        return int(value)

    frame_width = dimension("frameWidth", "width")
    frame_height = dimension("frameHeight", "height")
    fps = ref.get("fps")
    if "fps" in ref and (not _is_number(fps) or not 1 <= fps <= 60):
        errors.append(f"{label}: fps 必须在 1..60")
    if "loop" in ref and not isinstance(ref["loop"], bool):
        errors.append(f"{label}: loop 必须是布尔值")
    if "defaultFacing" in ref and ref["defaultFacing"] not in ("left", "right"):
        errors.append(f"{label}: defaultFacing 只能是 'left' 或 'right'")
    return frame_width, frame_height, int(frames)


def _alpha_extrema(image: Image.Image, source: Path) -> tuple[int, int]:
    if image.format == "PNG":
        with source.open("rb") as stream:
            stream.seek(24)  # IHDR bit depth and color type
            depth, color = stream.read(2)
        transparent = image.info.get("transparency")
        if color == 0 and depth in (2, 4, 16) and transparent is not None:
            # Pillow expands packed grayscale samples but retains the original tRNS value.
            sample = transparent if depth == 16 else transparent * (255 // ((1 << depth) - 1))
            matches = np.asarray(image) == sample
            return (0 if matches.any() else 255, 0 if matches.all() else 255)
        if depth == 16 and (color in (4, 6) or (color == 2 and transparent is not None)):
            # RGBA conversion in Pillow discards the low byte of 16-bit PNG samples.
            pixels = cv2.imdecode(np.frombuffer(source.read_bytes(), dtype=np.uint8), cv2.IMREAD_UNCHANGED)
            if pixels is None or pixels.ndim != 3 or pixels.shape[2] != 4:
                raise ValueError("无法读取 16 位 PNG 的 Alpha 通道")
            alpha = pixels[:, :, 3]
            return int(alpha.min()), int(alpha.max())
    return image.convert("RGBA").getchannel("A").getextrema()


def _check_alpha(image: Image.Image, source: Path, label: str, errors: list[str]) -> None:
    low, high = _alpha_extrema(image, source)
    if low is None or high is None:
        errors.append(f"{label}: 无法读取 Alpha 通道")
        return
    if low != 0:
        errors.append(f"{label}: 缺少透明像素（Alpha 最小值 {low}），抠图未生效或图片无 Alpha 通道")
    if high == 0:
        errors.append(f"{label}: 整张图完全透明，没有可见内容")


def _svg_size(file: Path) -> tuple[float, float]:
    root = ET.parse(file).getroot()
    if root.tag != SVG_ROOT:
        raise ValueError("根节点必须是 SVG")
    view_box = re.split(r"[\s,]+", root.get("viewBox", "").strip())

    def dimension(name: str, index: int, default: float) -> float:
        value = root.get(name, "").strip().removesuffix("px")
        if not value or value.endswith("%"):
            return float(view_box[index]) if len(view_box) > index else default
        return float(value)

    return dimension("width", 2, 300), dimension("height", 3, 150)


def _is_avatar_label(value: Any) -> bool:
    return (
        isinstance(value, str)
        and len(value) <= TAG_MAX_LENGTH
        and _AVATAR_LABEL_PATTERN.fullmatch(value) is not None
    )


def _check_shape(value: Any, label: str, errors: list[str]) -> None:
    """契约要求 head/body 是 0..1 归一化形状数组（最多 16 个）。"""
    if not isinstance(value, list):
        errors.append(f"{label}: 必须是命中形状数组")
        return
    if len(value) > 16:
        errors.append(f"{label}: 命中形状超过 16 个上限")
    for index, shape in enumerate(value):
        where = f"{label}[{index}]"
        if not isinstance(shape, dict):
            errors.append(f"{where}: 命中区必须是对象")
            continue
        kind = shape.get("kind")
        if kind == "ellipse":
            fields = ("cx", "cy", "rx", "ry")
            _check_fields(shape, ("kind", *fields), where, errors)
            if not all(_is_number(shape.get(name)) for name in fields):
                errors.append(f"{where}: 椭圆命中区需要数值 cx/cy/rx/ry")
                continue
            if shape["rx"] <= 0 or shape["ry"] <= 0:
                errors.append(f"{where}: 椭圆 rx/ry 必须为正")
            for name in fields:
                if not 0 <= shape[name] <= 1:
                    errors.append(f"{where}: 椭圆 {name}={shape[name]} 超出归一化范围 0..1")
            if all(0 <= shape[name] <= 1 for name in fields) and any(
                shape[r] > min(shape[c], 1 - shape[c]) + sys.float_info.epsilon
                for c, r in (("cx", "rx"), ("cy", "ry"))
            ):
                errors.append(f"{where}: 椭圆边界超出归一化范围 0..1")
        elif kind == "polygon":
            _check_fields(shape, ("kind", "points"), where, errors)
            points = shape.get("points")
            if not isinstance(points, list) or len(points) < 3:
                errors.append(f"{where}: 多边形至少需要 3 个顶点")
                continue
            if len(points) > 64:
                errors.append(f"{where}: 多边形最多 64 个顶点，实际 {len(points)}")
            valid = True
            for point_index, point in enumerate(points):
                if isinstance(point, dict):
                    _check_fields(point, ("x", "y"), f"{where}.points[{point_index}]", errors)
                if not isinstance(point, dict) or not _is_number(point.get("x")) or not _is_number(point.get("y")):
                    errors.append(f"{where}: 第 {point_index} 个顶点必须是 {{x, y}} 数值")
                    valid = False
                elif not (0 <= point["x"] <= 1 and 0 <= point["y"] <= 1):
                    errors.append(f"{where}: 顶点 ({point['x']}, {point['y']}) 超出归一化范围 0..1")
                    valid = False
            if valid:
                area = 0.0
                previous = points[-1]
                for point in points:
                    area += previous["x"] * point["y"] - point["x"] * previous["y"]
                    previous = point
                if abs(area) <= sys.float_info.epsilon:
                    errors.append(f"{where}: 多边形面积必须大于零")
        else:
            errors.append(f"{where}: kind 必须是 'ellipse' 或 'polygon'，实际为 {kind!r}")


def _check_vocab(manifest: dict[str, Any], errors: list[str]) -> None:
    vocab = manifest.get("vocab")
    if not isinstance(vocab, dict):
        errors.append("vocab 必须是 {actions, expressions} 对象")
        return
    _check_fields(vocab, ("actions", "expressions"), "vocab", errors)
    actions = manifest.get("actions") if isinstance(manifest.get("actions"), dict) else {}
    for group, allowed in (("actions", None), ("expressions", EXPRESSION_KEYS)):
        table = vocab.get(group)
        if not isinstance(table, dict):
            errors.append(f"vocab.{group} 必须是对象")
            continue
        if len(table) > VOCAB_MAX_ENTRIES:
            errors.append(f"vocab.{group} 超过 {VOCAB_MAX_ENTRIES} 项")
        seen: set[str] = set()
        for key, aliases in table.items():
            if allowed is not None and key not in allowed:
                errors.append(f"vocab.{group} 含未知 key {key!r}，允许：{', '.join(allowed)}")
            if group == "actions" and key not in actions:
                errors.append(f"vocab.actions.{key} 没有对应的 actions 条目")
            if not isinstance(aliases, list) or not all(isinstance(alias, str) for alias in aliases):
                errors.append(f"vocab.{group}.{key} 必须是字符串数组")
                continue
            if len(aliases) > 16:
                errors.append(f"vocab.{group}.{key} 别名超过 16 个")
            if len(set(aliases)) != len(aliases):
                errors.append(f"vocab.{group}.{key} 含重复别名")
            for label in dict.fromkeys([key, *aliases]):
                if not _is_avatar_label(label):
                    errors.append(
                        f"vocab.{group}.{key} 的标签 {label!r} 不是合法词表标签"
                        f"（≤{TAG_MAX_LENGTH} 字符、无首尾空白、仅字母/数字/_/- 与单空格分隔）"
                    )
                else:
                    lowered = label.lower()
                    if lowered in seen:
                        errors.append(f"vocab.{group} 标签 {label!r} 重复")
                    seen.add(lowered)


def _check_actions(manifest: dict[str, Any], errors: list[str]) -> None:
    actions = manifest.get("actions")
    if not isinstance(actions, dict):
        errors.append("actions 必须是对象")
        return
    if len(actions) > VOCAB_MAX_ENTRIES:
        errors.append(f"actions 超过 {VOCAB_MAX_ENTRIES} 项")
    for key, value in actions.items():
        if AVATAR_ID_PATTERN.fullmatch(key) is None:
            errors.append(f"actions 的 key {key!r} 不匹配 {AVATAR_ID_PATTERN.pattern}")
        if not isinstance(value, dict):
            errors.append(f"actions.{key} 必须是对象")
            continue
        _check_fields(value, ("clip", "procedural", "expression", "locomotion", "durationMs"), f"actions.{key}", errors)
        if len(value) < 2:
            errors.append(f"actions.{key} 至少需要 durationMs 之外的一个字段")
        duration = value.get("durationMs")
        if not _is_integer(duration) or not 1 <= duration <= 15000:
            errors.append(f"actions.{key}.durationMs 必须是 1..15000 的整数")
        procedural = value.get("procedural")
        if "procedural" in value and procedural not in PROCEDURAL_PRESETS:
            errors.append(f"actions.{key}.procedural 只能是 {PROCEDURAL_PRESETS}")
        locomotion = value.get("locomotion")
        if "locomotion" in value and locomotion not in ("left", "right"):
            errors.append(f"actions.{key}.locomotion 只能是 'left' 或 'right'")
        expression = value.get("expression")
        if "expression" in value and expression not in EXPRESSION_KEYS:
            errors.append(f"actions.{key}.expression 只能是 {EXPRESSION_KEYS}")


def _check_physics(manifest: dict[str, Any], errors: list[str]) -> None:
    physics = manifest.get("physics")
    if not isinstance(physics, dict):
        errors.append("physics 必须是对象")
        return
    expected = {
        "idleBreathAmp": (0, 0.3),
        "idleBreathPeriodMs": (200, 30000),
        "grabSwingStiffness": (0, 1000),
        "grabSwingDamping": (0, 100),
        "grabMaxTiltDeg": (0, 90),
        "landSquashAmp": (0, 0.5),
        "walkSpeedPxPerSec": (1, 1000),
    }
    for name, (minimum, maximum) in expected.items():
        value = physics.get(name)
        integer = name == "idleBreathPeriodMs"
        valid_type = _is_integer(value) if integer else _is_number(value)
        if not valid_type or not minimum <= value <= maximum:
            kind = "整数" if integer else "数值"
            errors.append(f"physics.{name} 必须是 {minimum}..{maximum} 的{kind}")
    _check_fields(physics, tuple(expected), "physics", errors)


def validate_pack(pack_dir: Path) -> tuple[list[str], dict[str, Any]]:
    errors: list[str] = []
    summary: dict[str, Any] = {"id": None, "renderer": None, "assets": 0, "totalBytes": 0}

    pack_dir = Path(os.path.abspath(pack_dir))
    try:
        if pack_dir.resolve() != pack_dir:
            return ["形象包目录不能包含符号链接或目录联接"], summary
        files = _collect_files(pack_dir, errors)
    except (OSError, RuntimeError) as exc:
        errors.append(f"无法读取形象包目录: {exc}")
        return errors, summary
    summary["totalBytes"] = sum(files.values())
    if summary["totalBytes"] > MAX_TOTAL_BYTES:
        errors.append(f"形象包合计 {summary['totalBytes']} 字节，超过 16 MB 上限")

    if "avatar.json" not in files:
        errors.append("avatar.json 不存在")
        return errors, summary
    try:
        with (pack_dir / "avatar.json").open("rb") as file:
            raw = file.read(MAX_MANIFEST_BYTES + 1)
    except OSError as exc:
        errors.append(f"avatar.json 无法读取: {exc}")
        return errors, summary
    if len(raw) > MAX_MANIFEST_BYTES:
        errors.append("avatar.json 超过 64 KiB 上限")
        return errors, summary
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        errors.append(f"avatar.json 不是合法 UTF-8: {exc}")
        return errors, summary
    try:
        manifest = json.loads(text)
    except (ValueError, RecursionError) as exc:
        errors.append(f"avatar.json 不是合法 JSON: {exc}")
        return errors, summary
    if not isinstance(manifest, dict):
        errors.append("avatar.json 根节点必须是对象")
        return errors, summary
    try:
        _check_json_budget(manifest)
    except ValueError as exc:
        errors.append(f"avatar.json: {exc}")
        return errors, summary

    _check_fields(manifest, (
        "schemaVersion", "id", "name", "version", "author", "license", "description", "renderer",
        "preview", "canvas", "anchors", "hitRegions", "physics", "states", "expressions", "actions", "vocab", "rig",
    ), "avatar.json", errors)

    if not _is_integer(manifest.get("schemaVersion")) or manifest["schemaVersion"] != 1:
        errors.append(f"schemaVersion 必须为 1，实际为 {manifest.get('schemaVersion')!r}")
    for field, max_len in (("name", 80), ("version", 64), ("author", 128), ("license", 128)):
        val = manifest.get(field)
        if not isinstance(val, str) or not (1 <= len(val) <= max_len):
            errors.append(f"{field} 必须是 1..{max_len} 字符的非空字符串")
    desc = manifest.get("description")
    if not isinstance(desc, str) or len(desc) > 1024:
        errors.append("description 必须是 ≤1024 字符的字符串")
    avatar_id = manifest.get("id")
    if (not isinstance(avatar_id, str) or AVATAR_ID_PATTERN.fullmatch(avatar_id) is None
            or _safe_path(avatar_id) is not None):
        errors.append(f"id {avatar_id!r} 不匹配 {AVATAR_ID_PATTERN.pattern}")
    else:
        summary["id"] = avatar_id

    renderer = manifest.get("renderer")
    if renderer not in RENDERERS:
        errors.append(f"renderer 必须是 {RENDERERS} 之一，实际为 {renderer!r}")
    else:
        summary["renderer"] = renderer

    rig_src = _rig_source(manifest, errors)
    if rig_src is not None:
        rig_size = files.get(rig_src)
        if rig_size is None:
            errors.append(f"rig.src: 资源文件不存在: {rig_src}")
        else:
            summary["assets"] += 1
            if rig_size <= MAX_RIG_BYTES:
                try:
                    _check_rig_file(pack_dir / rig_src)
                except (OSError, ValueError, RecursionError) as exc:
                    errors.append(f"rig.src: 骨骼资源格式无效: {exc}")

    canvas_raw = manifest.get("canvas")
    if isinstance(canvas_raw, dict):
        _check_fields(canvas_raw, ("width", "height"), "canvas", errors)
    canvas: dict[str, int] = {"width": 0, "height": 0}
    if not isinstance(canvas_raw, dict) or not all(
        _is_integer(canvas_raw.get(name)) and 1 <= canvas_raw[name] <= 2048 for name in ("width", "height")
    ):
        errors.append("canvas 的 width/height 必须是 1..2048 的整数")
    else:
        canvas = {"width": int(canvas_raw["width"]), "height": int(canvas_raw["height"])}

    states = manifest.get("states")
    if not isinstance(states, dict):
        errors.append("states 必须是对象")
    else:
        for key in states:
            if key not in STATE_KEYS:
                errors.append(f"states 含未知 key {key!r}，允许：{', '.join(STATE_KEYS)}")
        if renderer == "sprite" and "idle" not in states:
            errors.append("renderer 为 sprite 时必须包含 states.idle")
    if "preview" not in manifest:
        errors.append("preview 字段缺失")

    expressions = manifest.get("expressions")
    if not isinstance(expressions, dict):
        errors.append("expressions 必须是对象")
    else:
        for key in expressions:
            if key not in EXPRESSION_KEYS:
                errors.append(f"expressions 含未知 key {key!r}，允许：{', '.join(EXPRESSION_KEYS)}")

    anchors = manifest.get("anchors")
    if isinstance(anchors, dict):
        _check_fields(anchors, ("footBaselineY",), "anchors", errors)
    if not isinstance(anchors, dict) or not _is_number(anchors.get("footBaselineY")):
        errors.append("anchors 必须是 {footBaselineY: 0..1}")
    elif not 0 <= anchors["footBaselineY"] <= 1:
        errors.append(f"anchors.footBaselineY={anchors['footBaselineY']} 超出 0..1")

    _check_actions(manifest, errors)
    _check_physics(manifest, errors)
    _check_vocab(manifest, errors)

    hit_regions = manifest.get("hitRegions")
    if not isinstance(hit_regions, dict):
        errors.append("hitRegions 必须是对象")
    else:
        _check_fields(hit_regions, ("head", "body"), "hitRegions", errors)
        for name in ("head", "body"):
            if name not in hit_regions:
                errors.append(f"hitRegions.{name} 缺失")
            else:
                _check_shape(hit_regions[name], f"hitRegions.{name}", errors)

    if canvas["width"] <= 0:
        return errors, summary

    seen: set[str] = set()
    for label, ref, is_preview in _iter_assets(manifest, errors):
        clip = None if is_preview else _clip_dimensions(ref, canvas, label, errors)
        rel = ref.get("src")
        problem = _safe_path(rel)
        if problem is not None:
            errors.append(f"{label}: {problem}")
            continue
        suffix = PurePosixPath(rel).suffix
        if suffix not in ALLOWED_EXTENSIONS:
            errors.append(f"{label}: 资源扩展名必须是 {sorted(ALLOWED_EXTENSIONS)}: {rel!r}")
            continue
        size = files.get(rel)
        if size is None:
            errors.append(f"{label}: 资源文件不存在: {rel}")
            continue
        if rel not in seen:
            seen.add(rel)
            summary["assets"] += 1

        if size > MAX_FILE_BYTES:
            continue
        abs_path = pack_dir / rel
        try:
            if suffix in RASTER_EXTENSIONS:
                with Image.open(abs_path, formats=[suffix[1:].upper()]) as image:
                    width, height = image.size
                    _check_alpha(image, abs_path, label, errors)
            else:
                width, height = _svg_size(abs_path)
        except (OSError, ET.ParseError, ValueError, Image.DecompressionBombError, cv2.error) as exc:
            errors.append(f"{label}: {rel} 不是有效图片: {exc}")
            continue
        if not all(math.isfinite(value) and value > 0 for value in (width, height)):
            errors.append(f"{label}: {rel} 宽高必须大于零")
        if clip is not None:
            frame_width, frame_height, frames = clip
            expected_width, expected_height = frame_width * frames, frame_height
            if width != expected_width or height != expected_height:
                errors.append(f"{label}: {rel} 实际 {width}x{height}，应为 {expected_width}x{expected_height}")

    return errors, summary


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="validate_avatar.py",
        description="离线校验 avatar.pack@1 形象包目录（清单、路径安全、体积、尺寸、Alpha、hitRegions）。",
    )
    parser.add_argument("pack_dir", type=Path, help="形象包目录（含 avatar.json）")
    parser.add_argument("--json", action="store_true", dest="as_json", help="输出机器可读的 JSON 结果")
    args = parser.parse_args(argv)

    if not args.pack_dir.is_dir():
        message = f"形象包目录不存在: {args.pack_dir}"
        if args.as_json:
            print(json.dumps({"ok": False, "packDir": str(args.pack_dir), "errors": [message]}, ensure_ascii=False))
        else:
            print(f"[FAIL] {message}")
        return 1

    errors, summary = validate_pack(args.pack_dir)
    ok = not errors
    if args.as_json:
        payload = {"ok": ok, "packDir": str(args.pack_dir.resolve()), **summary, "errors": errors}
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0 if ok else 1

    if ok:
        megabytes = summary["totalBytes"] / (1024 * 1024)
        print(
            f"[OK] {summary['id']}（{summary['renderer']}，"
            f"{summary['assets']} 个资源，{megabytes:.2f} MB）校验通过"
        )
        return 0
    print(f"[FAIL] {args.pack_dir} 校验未通过，共 {len(errors)} 项：")
    for error in errors:
        print(f"  - {error}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

"""tools/avatar-pack 自测：合成素材端到端跑通处理管线与校验器的正负用例。

    python -m unittest discover -s tools/avatar-pack -p "test_*.py" -v
"""

from __future__ import annotations

import base64
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw
from validate_avatar import MAX_FILE_BYTES, MAX_RIG_BYTES, _is_avatar_label, validate_pack

TOOLS_DIR = Path(__file__).resolve().parent
PROCESS = TOOLS_DIR / "process_avatar.py"
VALIDATE = TOOLS_DIR / "validate_avatar.py"

CELL = 200
CANVAS = 320
FOOT_BASELINE = int(CANVAS * 0.94)
GREEN = (28, 198, 66)
WHITE = (250, 250, 252)
BLUE = (56, 104, 214)
INK = (48, 48, 66)


def _run(script: Path, *args: object) -> subprocess.CompletedProcess[str]:
    env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
    return subprocess.run(
        [sys.executable, str(script), *(str(arg) for arg in args)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        timeout=300,
        check=False,
    )


def _draw_cell(draw: ImageDraw.ImageDraw, ox: int, oy: int, variant: int) -> None:
    """画一只「白蕾丝 + 蓝发 + 呆毛」的二次元小角色，脚底在 y=187。"""
    draw.rounded_rectangle([ox + 66, oy + 96, ox + 134, oy + 180], radius=12, fill=WHITE + (255,))
    draw.rectangle([ox + 63, oy + 100, ox + 68, oy + 172], fill=(255, 255, 255, 255))
    draw.ellipse([ox + 58, oy + 28, ox + 142, oy + 112], fill=WHITE + (255,))
    draw.pieslice([ox + 56, oy + 24, ox + 144, oy + 112], start=180, end=360, fill=BLUE + (255,))
    draw.line([(ox + 100, oy + 30), (ox + 112, oy + 11)], fill=BLUE + (255,), width=3)
    if variant % 4 == 3:
        draw.line([(ox + 78, oy + 70), (ox + 92, oy + 70)], fill=INK + (255,), width=4)
        draw.line([(ox + 108, oy + 70), (ox + 122, oy + 70)], fill=INK + (255,), width=4)
    else:
        draw.ellipse([ox + 80, oy + 64, ox + 92, oy + 78], fill=INK + (255,))
        draw.ellipse([ox + 108, oy + 64, ox + 120, oy + 78], fill=INK + (255,))
    draw.ellipse([ox + 130 + variant * 3, oy + 120, ox + 152 + variant * 3, oy + 134], fill=BLUE + (255,))
    draw.rectangle([ox + 76, oy + 180, ox + 94, oy + 187], fill=INK + (255,))
    draw.rectangle([ox + 106, oy + 180, ox + 124, oy + 187], fill=INK + (255,))


def make_green_sheet(path: Path) -> None:
    rng = np.random.default_rng(7)
    base = np.zeros((CELL * 2, CELL * 2, 4), np.uint8)
    base[..., :3] = GREEN
    noise = rng.integers(-8, 9, (CELL * 2, CELL * 2, 1))
    base[..., :3] = np.clip(base[..., :3].astype(np.int16) + noise, 0, 255).astype(np.uint8)
    base[..., 3] = 255
    sheet = Image.fromarray(base, "RGBA")
    draw = ImageDraw.Draw(sheet)
    for index in range(4):
        ox, oy = (index % 2) * CELL, (index // 2) * CELL
        _draw_cell(draw, ox, oy, index)
        draw.rectangle([ox + 20, oy + 20, ox + 22, oy + 22], fill=BLUE + (255,))
    sheet.save(path, "PNG")


def make_gray_single(path: Path) -> None:
    image = Image.new("RGB", (240, 240), (198, 198, 198))
    draw = ImageDraw.Draw(image)
    draw.ellipse([78, 40, 162, 124], fill=(246, 200, 120))
    draw.rounded_rectangle([84, 108, 156, 208], radius=16, fill=(120, 168, 232))
    draw.rectangle([98, 200, 118, 212], fill=(70, 70, 90))
    draw.rectangle([122, 200, 142, 212], fill=(70, 70, 90))
    image.save(path, "PNG")


def alpha_of(frame: Image.Image) -> np.ndarray:
    return np.asarray(frame.convert("RGBA"))[..., 3]


def split_frames(path: Path, frames: int) -> list[Image.Image]:
    image = Image.open(path).convert("RGBA")
    width, height = image.size
    if width % frames != 0:
        raise AssertionError(f"{path} 宽度 {width} 不能被 {frames} 整除")
    step = width // frames
    return [image.crop((index * step, 0, (index + 1) * step, height)) for index in range(frames)]


def hole_count(alpha: np.ndarray) -> int:
    """统计被前景完全包住的透明孔洞数。"""
    background = (alpha <= 8).astype(np.uint8)
    count, labels = cv2.connectedComponents(background, connectivity=8)
    border = set(labels[0]) | set(labels[-1]) | set(labels[:, 0]) | set(labels[:, -1])
    return len([label for label in range(1, count) if label not in border])


def write_min_pack(root: Path) -> Path:
    """生成一个最小可用形象包，供负向用例按需改坏。"""
    pack = root / "minipet"
    (pack / "assets").mkdir(parents=True)
    image = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(image)
    draw.ellipse([16, 10, 48, 54], fill=(240, 240, 240, 255))
    image.save(pack / "assets" / "idle.webp", "WEBP", quality=92, method=6)
    image.save(pack / "preview.webp", "WEBP", quality=92, method=6)
    manifest = {
        "schemaVersion": 1,
        "id": "minipet",
        "name": "Mini",
        "version": "1.0.0",
        "author": "unittest",
        "license": "MIT",
        "description": "",
        "renderer": "sprite",
        "preview": "preview.webp",
        "canvas": {"width": 64, "height": 64},
        "anchors": {"footBaselineY": 0.94},
        "hitRegions": {
            "head": [{"kind": "ellipse", "cx": 0.5, "cy": 0.34, "rx": 0.25, "ry": 0.22}],
            "body": [
                {
                    "kind": "polygon",
                    "points": [
                        {"x": 0.25, "y": 0.53},
                        {"x": 0.75, "y": 0.53},
                        {"x": 0.75, "y": 0.88},
                        {"x": 0.25, "y": 0.88},
                    ],
                }
            ],
        },
        "physics": {
            "idleBreathAmp": 0.015,
            "idleBreathPeriodMs": 3200,
            "grabSwingStiffness": 0.12,
            "grabSwingDamping": 0.86,
            "grabMaxTiltDeg": 12,
            "landSquashAmp": 0.18,
            "walkSpeedPxPerSec": 42,
        },
        "states": {
            "idle": {
                "src": "assets/idle.webp",
                "frameWidth": 64,
                "frameHeight": 64,
                "frames": 1,
                "fps": 1,
                "loop": False,
            }
        },
        "expressions": {},
        "actions": {},
        "vocab": {"actions": {}, "expressions": {}},
    }
    (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    return pack


class AvatarPackEndToEndTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def test_green_screen_sheet_end_to_end(self) -> None:
        make_green_sheet(self.root / "sheet.png")
        recipe = {
            "id": "testpet",
            "name": "测试宠物",
            "version": "1.0.0",
            "author": "unittest",
            "clips": {
                "states": {
                    "idle": {"source": "sheet.png", "bg": "chroma-green", "grid": "2x2", "fps": 6},
                    "grab": {
                        "source": "sheet.png",
                        "bg": "chroma-green",
                        "grid": "2x2",
                        "pick": [0, 2],
                        "align": "center",
                        "fps": 8,
                    },
                    "thinking": {"source": "sheet.png", "bg": "chroma-green", "grid": "2x2", "pick": [0, 1]},
                },
                "expressions": {
                    "thinking": {"source": "sheet.png", "bg": "chroma-green", "grid": "2x2", "pick": [3]}
                },
            },
        }
        (self.root / "recipe.json").write_text(json.dumps(recipe, ensure_ascii=False), encoding="utf-8")
        pack = self.root / "pack"

        result = _run(PROCESS, "--spec", self.root / "recipe.json", "--out", pack)
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))

        self.assertEqual(manifest["schemaVersion"], 1)
        self.assertEqual(manifest["id"], "testpet")
        self.assertEqual(manifest["renderer"], "sprite")
        self.assertEqual(manifest["canvas"], {"width": CANVAS, "height": CANVAS})
        self.assertEqual(manifest["states"]["idle"]["frames"], 4)
        self.assertEqual(manifest["states"]["idle"]["frameWidth"], CANVAS)
        self.assertEqual(manifest["states"]["grab"]["frames"], 2)
        self.assertEqual(list(manifest["states"]), ["idle", "thinking", "grab"])
        # thinking 同时是状态与表情 key，两边的 clip 必须各自独立、互不覆盖
        self.assertEqual(manifest["states"]["thinking"]["frames"], 2)
        self.assertEqual(manifest["states"]["thinking"]["src"], "assets/thinking.webp")
        self.assertEqual(manifest["expressions"]["thinking"]["frames"], 1)
        self.assertEqual(manifest["expressions"]["thinking"]["src"], "assets/expressions/thinking.webp")
        self.assertTrue((pack / "preview.webp").is_file())
        with Image.open(pack / "preview.webp") as preview:
            self.assertEqual(preview.size, (256, 256))

        idle_frames = split_frames(pack / "assets" / "idle.webp", 4)
        self.assertEqual(len(idle_frames), 4)
        opaque_counts = []
        for index, frame in enumerate(idle_frames):
            self.assertEqual(frame.size, (CANVAS, CANVAS))
            alpha = alpha_of(frame)
            for corner in ((0, 0), (0, CANVAS - 1), (CANVAS - 1, 0), (CANVAS - 1, CANVAS - 1)):
                self.assertEqual(alpha[corner], 0, f"第 {index} 帧角落 {corner} 未透明")
            self.assertGreater(float((alpha == 0).mean()), 0.5, f"第 {index} 帧透明区域过少")

            rows = np.flatnonzero((alpha > 8).any(axis=1))
            self.assertLessEqual(abs(int(rows[-1]) - FOOT_BASELINE), 1, f"第 {index} 帧脚底未对齐")
            self.assertEqual(hole_count(alpha), 0, f"第 {index} 帧角色内部出现透明孔洞")

            rgba = np.asarray(frame)
            opaque = alpha > 64
            green_spill = rgba[..., 1].astype(np.int16) - np.maximum(rgba[..., 0], rgba[..., 2]).astype(np.int16)
            self.assertLessEqual(int(green_spill[opaque].max()), 12, f"第 {index} 帧存在绿色溢色")

            white = (rgba[..., :3].min(axis=2) > 235) & (alpha > 250)
            self.assertGreater(int(white.sum()), 2000, f"第 {index} 帧白色蕾丝/躯干被误抠")
            blue = (rgba[..., 2].astype(np.int16) - rgba[..., 0].astype(np.int16) > 60) & (alpha > 250)
            self.assertGreater(int(blue.sum()), 800, f"第 {index} 帧蓝色发丝被误抠")
            opaque_counts.append(int((alpha > 8).sum()))

        spread = max(opaque_counts) / min(opaque_counts)
        self.assertLess(spread, 1.1, f"各帧角色面积差异过大: {opaque_counts}")

        grab_frames = split_frames(pack / "assets" / "grab.webp", 2)
        for frame in grab_frames:
            alpha = alpha_of(frame)
            rows = np.flatnonzero((alpha > 8).any(axis=1))
            center = (int(rows[0]) + int(rows[-1])) / 2
            self.assertLessEqual(abs(center - CANVAS / 2), 2, "grab 帧未垂直居中")

        head = manifest["hitRegions"]["head"]
        body = manifest["hitRegions"]["body"]
        # 契约：head/body 是 0..1 归一化形状数组（见 packages/contracts/src/avatar-pack.ts）
        self.assertIsInstance(head, list)
        self.assertIsInstance(body, list)
        self.assertEqual(len(head), 1)
        self.assertEqual(len(body), 1)
        for name, group in (("head", head), ("body", body)):
            shape = group[0]
            self.assertEqual(shape["kind"], "polygon", name)
            self.assertGreaterEqual(len(shape["points"]), 6, f"{name} 顶点过少")
            self.assertLessEqual(len(shape["points"]), 14, f"{name} 顶点过多")
            for point in shape["points"]:
                self.assertTrue(0 <= point["x"] <= 1, f"{name} x 未归一化: {point}")
                self.assertTrue(0 <= point["y"] <= 1, f"{name} y 未归一化: {point}")
        head_bottom = max(point["y"] for point in head[0]["points"])
        body_top = min(point["y"] for point in body[0]["points"])
        self.assertLessEqual(head_bottom, 0.52 + 0.01)
        self.assertGreaterEqual(body_top, 0.52 - 0.01)

        check = _run(VALIDATE, pack)
        self.assertEqual(check.returncode, 0, check.stdout + check.stderr)

    def test_enclosed_background_pocket_is_removed(self) -> None:
        """角色把背景圈在中间（如双腿/环形道具）时，夹缝里的纯背景色也要被去掉。"""
        image = Image.new("RGBA", (200, 200), GREEN + (255,))
        draw = ImageDraw.Draw(image)
        draw.ellipse([40, 40, 160, 160], fill=WHITE + (255,))
        draw.ellipse([75, 75, 125, 125], fill=GREEN + (255,))
        image.save(self.root / "ring.png", "PNG")

        pack = self.root / "ringpack"
        result = _run(
            PROCESS, "--image", self.root / "ring.png", "--bg", "chroma-green", "--out", pack, "--id", "ringpet"
        )
        self.assertEqual(result.returncode, 0, result.stderr)

        alpha = alpha_of(split_frames(pack / "assets" / "idle.webp", 1)[0])
        self.assertEqual(alpha[160, 160], 0, "封闭夹缝里的背景没有被去掉")
        self.assertEqual(alpha[60, 160], 255, "环形角色本体被误抠")
        self.assertEqual(hole_count(alpha), 1, "应只剩环形中间这一个透明孔")

    def test_border_flood_single_image(self) -> None:
        make_gray_single(self.root / "gray.png")
        pack = self.root / "graypack"
        result = _run(
            PROCESS,
            "--image",
            self.root / "gray.png",
            "--bg",
            "border-flood",
            "--out",
            pack,
            "--id",
            "graypet",
            "--name",
            "灰底宠物",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["states"]["idle"]["frames"], 1)

        frames = split_frames(pack / "assets" / "idle.webp", 1)
        alpha = alpha_of(frames[0])
        for corner in ((0, 0), (0, CANVAS - 1), (CANVAS - 1, 0), (CANVAS - 1, CANVAS - 1)):
            self.assertEqual(alpha[corner], 0, f"角落 {corner} 未透明")
        self.assertEqual(hole_count(alpha), 0)

        check = _run(VALIDATE, pack, "--json")
        self.assertEqual(check.returncode, 0, check.stdout + check.stderr)
        payload = json.loads(check.stdout)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["id"], "graypet")
        self.assertEqual(payload["assets"], 2)


class ValidateRigTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.pack = write_min_pack(Path(self._tmp.name))
        self.manifest_file = self.pack / "avatar.json"
        self.manifest = json.loads(self.manifest_file.read_text(encoding="utf-8"))
        self.manifest.update(renderer="puppet", states={}, rig={"src": "assets/pet.obonb", "stateMachine": "pet"})
        self.binary = b"OBNB\x01\x00"

    def _validate(self) -> tuple[list[str], dict]:
        self.manifest_file.write_text(json.dumps(self.manifest), encoding="utf-8")
        return validate_pack(self.pack)

    def test_reads_binary_and_json_rigs_alongside_image_preview(self) -> None:
        for name, content in (
            ("pet.obonb", self.binary),
            ("pet.obone", b'{"skeleton":{},"stateMachines":[]}'),
        ):
            with self.subTest(name=name):
                self.manifest["rig"]["src"] = f"assets/{name}"
                (self.pack / "assets" / name).write_bytes(content)
                errors, summary = self._validate()
                self.assertEqual(errors, [])
                self.assertEqual(summary["renderer"], "puppet")
                self.assertEqual(summary["assets"], 2)

    def test_rejects_bad_rig_declarations(self) -> None:
        valid = self.manifest["rig"]
        for rig, needle in (
            (None, "puppet 必须声明 rig 对象"),
            ({**valid, "src": "../pet.obonb"}, ".."),
            ({**valid, "src": "pet.webp"}, ".obone 或 .obonb"),
            ({**valid, "stateMachine": ""}, "1..64"),
            ({**valid, "stateMachine": "x" * 65}, "1..64"),
            (valid, "资源文件不存在"),
        ):
            with self.subTest(rig=rig):
                self.manifest["rig"] = rig
                self.assertIn(needle, "\n".join(self._validate()[0]))
        self.manifest.update(renderer="svg", rig=valid)
        self.assertIn("只有 puppet 渲染器可以声明 rig", self._validate()[0])

    def test_rejects_corrupt_rig_headers_and_json(self) -> None:
        for name, data in (
            ("pet.obonb", b"OTHER\x00"),
            ("pet.obonb", b"OBNB\x01"),
            ("pet.obonb", b"OBNB\x02\x00"),
            ("pet.obone", b'{"stateMachines":[]}'),
            ("pet.obone", b'{"skeleton":{},"stateMachines":{}}'),
            ("pet.obone", b'{"skeleton":{},"stateMachines":[],"number":NaN}'),
        ):
            with self.subTest(name=name, data=data):
                self.manifest["rig"]["src"] = name
                (self.pack / name).write_bytes(data)
                self.assertIn("骨骼资源格式无效", "\n".join(self._validate()[0]))

    def test_applies_file_and_package_limits_to_every_pack_file(self) -> None:
        rig = self.pack / self.manifest["rig"]["src"]
        with rig.open("wb") as file:
            file.write(self.binary)
            file.truncate(MAX_RIG_BYTES + 1)
        self.assertIn("超过 8 MB 上限", "\n".join(self._validate()[0]))
        with rig.open("r+b") as file:
            file.truncate(MAX_RIG_BYTES)
        self.assertEqual(self._validate()[0], [])
        with (self.pack / "extra.obone").open("wb") as file:
            file.truncate(MAX_RIG_BYTES)
        self.assertIn("超过 16 MB 上限", "\n".join(self._validate()[0]))
        with (self.pack / "preview.webp").open("r+b") as file:
            file.truncate(MAX_FILE_BYTES + 1)
        self.assertIn("超过 2 MB 上限", "\n".join(self._validate()[0]))


class ValidateNegativeTest(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
        self.addCleanup(self._tmp.cleanup)

    def _expect_failure(self, pack: Path, needle: str) -> None:
        result = _run(VALIDATE, pack)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(needle, result.stdout)

    def test_label_ranges_and_length_match_the_desktop_contract(self) -> None:
        for label in ("挥手 㐀", "Latin café", "かなカナ", "한글", "A1_2-3", "中" * 32):
            with self.subTest(label=label):
                self.assertTrue(_is_avatar_label(label))
        for label in ("\U0002EBF0", "A  B", "A\tB", " A", "A\n", "中" * 33):
            with self.subTest(label=label):
                self.assertFalse(_is_avatar_label(label))

    def test_validates_packed_grayscale_and_16_bit_png_transparency(self) -> None:
        pack = write_min_pack(self.root)
        manifest_file = pack / "avatar.json"
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        manifest["preview"] = "preview.png"
        manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
        for name, data in (
            ("grayscale tRNS", "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADBAAAAABZcWxcAAAAAnRSTlMABQb5ObcAAAAMSURBVHicYwhiAEIAAugA98SATXAAAAAASUVORK5CYII="),
            ("16-bit RGBA", "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADEAYAAADpegLCAAAAEklEQVR4nGNggIL/EIqRgaAAAEseAwFQPMW3AAAAAElFTkSuQmCC"),
            ("16-bit RGB tRNS", "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADEAIAAABmGJWVAAAABnRSTlMBAAIAAwAk3k98AAAAGElEQVR4nGNgZGBiYGZgZGRiZGZkwMkBAANvAC4KlwD3AAAAAElFTkSuQmCC"),
        ):
            with self.subTest(name=name):
                (pack / "preview.png").write_bytes(base64.b64decode(data))
                result = _run(VALIDATE, pack)
                self.assertEqual(result.returncode, 0, result.stdout)

    def test_rejects_unknown_fields_in_closed_manifest_objects(self) -> None:
        pack = write_min_pack(self.root)
        manifest_file = pack / "avatar.json"
        source = manifest_file.read_text(encoding="utf-8")
        for object_path in (
            (), ("canvas",), ("anchors",), ("physics",), ("hitRegions",),
            ("states", "idle"), ("actions", "test-action"), ("vocab",),
            ("hitRegions", "head", 0), ("hitRegions", "body", 0),
            ("hitRegions", "body", 0, "points", 0),
        ):
            with self.subTest(object_path=object_path):
                manifest = json.loads(source)
                manifest["actions"]["test-action"] = {"procedural": "wave", "durationMs": 100}
                manifest["hitRegions"] = {
                    "head": [{"kind": "ellipse", "cx": 0.5, "cy": 0.5, "rx": 0.1, "ry": 0.1}],
                    "body": [{"kind": "polygon", "points": [
                        {"x": 0, "y": 0}, {"x": 1, "y": 0}, {"x": 0, "y": 1},
                    ]}],
                }
                target = manifest
                for part in object_path:
                    target = target[part]
                target["label"] = "unexpected"
                manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
                self._expect_failure(pack, "未知字段 'label'")

    def test_rejects_path_escape(self) -> None:
        pack = write_min_pack(self.root)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        manifest["preview"] = "../evil.webp"
        (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        self._expect_failure(pack, "..")

    def test_rejects_frame_size_mismatch(self) -> None:
        pack = write_min_pack(self.root)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        manifest["states"]["idle"]["frameWidth"] = 32
        manifest["states"]["idle"]["frames"] = 3
        (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        self._expect_failure(pack, "应为 96x64")

    def test_rejects_out_of_range_physics_and_frame_dimensions(self) -> None:
        pack = write_min_pack(self.root)
        manifest_file = pack / "avatar.json"
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        manifest["physics"].update({
            "idleBreathAmp": -0.1,
            "idleBreathPeriodMs": 200.5,
            "grabSwingStiffness": 1001,
            "grabSwingDamping": 101,
            "grabMaxTiltDeg": 91,
            "landSquashAmp": 0.51,
            "walkSpeedPxPerSec": 2000,
        })
        manifest["states"]["idle"].update(frameWidth=2049, frameHeight=True)
        manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
        result = _run(VALIDATE, pack, "--json")
        self.assertEqual(result.returncode, 1)
        errors = json.loads(result.stdout)["errors"]
        self.assertEqual(sum(error.startswith("physics.") for error in errors), 7)
        for field in ("walkSpeedPxPerSec", "frameWidth", "frameHeight"):
            self.assertTrue(any(field in error for error in errors), errors)

        manifest["canvas"] = {"width": 2049, "height": True}
        manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
        self._expect_failure(pack, "canvas")

    def test_rejects_ellipse_overflow_and_zero_area_polygon(self) -> None:
        pack = write_min_pack(self.root)
        manifest_file = pack / "avatar.json"
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        manifest["hitRegions"] = {
            "head": [{"kind": "ellipse", "cx": 0.1, "cy": 0.5, "rx": 0.2, "ry": 0.5}],
            "body": [{"kind": "polygon", "points": [{"x": x, "y": x} for x in (0, 0.5, 1)]}],
        }
        manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
        result = _run(VALIDATE, pack)
        self.assertEqual(result.returncode, 1)
        self.assertIn("椭圆边界", result.stdout)
        self.assertIn("多边形面积", result.stdout)

    def test_rejects_reserved_and_illegal_windows_paths(self) -> None:
        pack = write_min_pack(self.root)
        manifest_file = pack / "avatar.json"
        manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
        for rel, reason in (("assets/COM¹.webp", "Windows"), ("NUL/idle.webp", "Windows"),
                            ("assets /preview.webp", "非法"), ("assets/preview?.webp", "非法")):
            with self.subTest(rel=rel):
                manifest["preview"] = rel
                manifest_file.write_text(json.dumps(manifest), encoding="utf-8")
                self._expect_failure(pack, reason)

    def test_rejects_opaque_image(self) -> None:
        pack = write_min_pack(self.root)
        Image.new("RGB", (64, 64), (200, 200, 200)).save(pack / "assets" / "idle.webp", "WEBP")
        self._expect_failure(pack, "Alpha")

    def test_rejects_missing_idle(self) -> None:
        pack = write_min_pack(self.root)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        manifest["states"] = {}
        (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        self._expect_failure(pack, "states.idle")

    def test_rejects_pixel_coordinates_in_hit_regions(self) -> None:
        """契约要求命中区是 0..1 归一化坐标；写成像素会被真实契约拒绝。"""
        pack = write_min_pack(self.root)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        manifest["hitRegions"]["head"] = [
            {
                "kind": "polygon",
                "points": [{"x": 32, "y": 12}, {"x": 60, "y": 12}, {"x": 46, "y": 50}],
            }
        ]
        (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        self._expect_failure(pack, "归一化")

    def test_rejects_unknown_anchor_and_vocab_action(self) -> None:
        pack = write_min_pack(self.root)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        manifest["anchors"]["headSplitRatio"] = 0.52
        manifest["vocab"]["actions"] = {"wave": ["挥手"]}
        (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        result = _run(VALIDATE, pack)
        self.assertEqual(result.returncode, 1)
        self.assertIn("anchors 含未知字段", result.stdout)
        self.assertIn("vocab.actions.wave", result.stdout)

    def test_json_report_is_machine_readable(self) -> None:
        pack = write_min_pack(self.root)
        manifest = json.loads((pack / "avatar.json").read_text(encoding="utf-8"))
        manifest["schemaVersion"] = 2
        (pack / "avatar.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")
        result = _run(VALIDATE, pack, "--json")
        self.assertEqual(result.returncode, 1)
        payload = json.loads(result.stdout)
        self.assertFalse(payload["ok"])
        self.assertTrue(any("schemaVersion" in error for error in payload["errors"]))


if __name__ == "__main__":
    unittest.main()

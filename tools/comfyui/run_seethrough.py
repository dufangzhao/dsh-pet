#!/usr/bin/env python3
"""Headless ComfyUI runner for See-through 2D avatar layer decomposition.

Submits tools/comfyui/seethrough-avatar-split-api.json to a running ComfyUI server,
downloads all decomposed transparent RGBA layers + depth-ordered metadata, and writes
a normalized layers.json, composite RGBA preview, and labeled contact_sheet.png.
"""

from __future__ import annotations

import argparse
import io
import json
import math
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_WORKFLOW = SCRIPT_DIR / "seethrough-avatar-split-api.json"


def _http_request(
    url: str,
    *,
    method: str = "GET",
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    timeout: float = 60.0,
) -> bytes:
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def _http_json(url: str, *, method: str = "GET", payload: dict[str, Any] | None = None, timeout: float = 60.0) -> Any:
    data = None
    headers = {}
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    raw = _http_request(url, method=method, data=data, headers=headers, timeout=timeout)
    return json.loads(raw.decode("utf-8"))


def upload_image(base_url: str, image_path: Path, remote_name: str | None = None) -> str:
    boundary = f"----dshpet-{uuid.uuid4().hex}"
    filename = remote_name or image_path.name
    mime = mimetypes.guess_type(filename)[0] or "image/png"
    file_bytes = image_path.read_bytes()

    parts = [
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'
        f"Content-Type: {mime}\r\n\r\n".encode("utf-8"),
        file_bytes,
        b"\r\n",
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n'
        f"--{boundary}--\r\n".encode("utf-8"),
    ]
    body = b"".join(parts)
    headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
    raw = _http_request(f"{base_url}/upload/image", method="POST", data=body, headers=headers, timeout=120.0)
    resp = json.loads(raw.decode("utf-8"))
    name = resp.get("name")
    subfolder = resp.get("subfolder", "")
    return f"{subfolder}/{name}" if subfolder else name


def fetch_output_file(base_url: str, filename: str, subfolder: str = "", file_type: str = "output") -> bytes:
    query = urllib.parse.urlencode(
        {"filename": filename, "subfolder": subfolder, "type": file_type, "t": str(int(time.time() * 1000))}
    )
    return _http_request(f"{base_url}/view?{query}", timeout=120.0)


def wait_for_prompt(base_url: str, prompt_id: str, poll_interval: float = 3.0, timeout: float = 1800.0) -> dict[str, Any]:
    deadline = time.time() + timeout
    t0 = time.time()
    last_log = 0.0
    while time.time() < deadline:
        try:
            history = _http_json(f"{base_url}/history/{prompt_id}", timeout=30.0)
        except (TimeoutError, urllib.error.URLError, OSError) as exc:
            now = time.time()
            if now - last_log >= 15.0:
                print(f"[run_seethrough] Server busy while computing ({now - t0:.0f}s): {exc}", flush=True)
                last_log = now
            time.sleep(poll_interval)
            continue
        if prompt_id in history:
            entry = history[prompt_id]
            status = entry.get("status", {})
            status_str = status.get("status_str")
            if status_str == "error":
                messages = status.get("messages", [])
                raise RuntimeError(f"ComfyUI execution failed for {prompt_id}: {json.dumps(messages, ensure_ascii=False)}")
            if status.get("completed", False) or status_str == "success":
                return entry
        now = time.time()
        if now - last_log >= 15.0:
            print(f"[run_seethrough] Waiting for prompt {prompt_id} ({now - t0:.0f}s)...", flush=True)
            last_log = now
        time.sleep(poll_interval)
    raise TimeoutError(f"Timed out after {timeout:.0f}s waiting for prompt {prompt_id}")


def make_checkerboard(width: int, height: int, tile: int = 16) -> Image.Image:
    bg = Image.new("RGBA", (width, height), (218, 222, 228, 255))
    draw = ImageDraw.Draw(bg)
    dark = (188, 194, 202, 255)
    for y in range(0, height, tile):
        for x in range(0, width, tile):
            if ((x // tile) + (y // tile)) % 2 == 1:
                draw.rectangle([x, y, min(x + tile - 1, width - 1), min(y + tile - 1, height - 1)], fill=dark)
    return bg


def recover_missing_parts(
    input_path: Path,
    output_dir: Path,
    canvas_w: int,
    canvas_h: int,
    layers: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Recover non-standard appendages (e.g. whale-fin ears, horns, wings) dropped by See-through.

    Compares the original input's foreground silhouette against See-through's composite alpha,
    extracts large missing colored regions, de-fringes outer edges, and extends their inner roots
    via Voronoi nearest-pixel fill so rotating ear/accessory bones never expose seams or ghosting.
    """
    try:
        import cv2
        import numpy as np
    except ImportError:
        print("[run_seethrough] Skipping residual recovery (cv2/numpy not available).", flush=True)
        return layers

    comp_img = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    for layer in layers:
        li = Image.open(output_dir / layer["file"]).convert("RGBA")
        lw = max(1, layer["right"] - layer["left"])
        lh = max(1, layer["bottom"] - layer["top"])
        if li.size != (lw, lh):
            li = li.resize((lw, lh), Image.Resampling.LANCZOS)
        comp_img.alpha_composite(li, (layer["left"], layer["top"]))
    comp = np.array(comp_img)

    orig_rgba = np.array(Image.open(input_path).convert("RGBA"))
    oh, ow = orig_rgba.shape[:2]
    if oh != ow:
        sz = max(oh, ow)
        px = (sz - ow) // 2
        py = (sz - oh) // 2
        padded = np.zeros((sz, sz, 4), dtype=np.uint8)
        padded[py : py + oh, px : px + ow] = orig_rgba
        orig_rgba = padded
    orig_rs = cv2.resize(orig_rgba, (canvas_w, canvas_h), interpolation=cv2.INTER_LANCZOS4)

    has_alpha_bg = np.mean(orig_rs[:20, :20, 3]) < 15
    if has_alpha_bg:
        fg_mask = (orig_rs[..., 3] > 20).astype(np.uint8)
        soft_fg_alpha = orig_rs[..., 3].astype(np.float32) / 255.0
        bg_rgb = np.array([255.0, 255.0, 255.0], dtype=np.float32)
        dist = np.where(fg_mask > 0, 255.0, 0.0).astype(np.float32)
        hsv = cv2.cvtColor(orig_rs[..., :3], cv2.COLOR_RGB2HSV)
    else:
        corners = np.concatenate(
            [
                orig_rs[:20, :20, :3].reshape(-1, 3),
                orig_rs[:20, -20:, :3].reshape(-1, 3),
                orig_rs[-20:, :20, :3].reshape(-1, 3),
                orig_rs[-20:, -20:, :3].reshape(-1, 3),
            ],
            axis=0,
        )
        bg_rgb = np.median(corners, axis=0).astype(np.float32)
        dist = np.linalg.norm(orig_rs[..., :3].astype(np.float32) - bg_rgb[None, None, :], axis=-1)
        hsv = cv2.cvtColor(orig_rs[..., :3], cv2.COLOR_RGB2HSV)
        is_bg = (dist < 22.0) | ((hsv[..., 1] < 18) & (hsv[..., 2] > 155) & (dist < 62.0))
        fg_mask = (~is_bg).astype(np.uint8)
        soft_fg_alpha = np.clip((dist - 10.0) / 22.0, 0.0, 1.0)
        soft_fg_alpha = np.where(is_bg, 0.0, np.where(dist > 32.0, 1.0, soft_fg_alpha))

    comp_mask = (comp[..., 3] > 20).astype(np.uint8)
    missing = ((fg_mask == 1) & (comp_mask == 0)).astype(np.uint8)
    missing_clean = cv2.morphologyEx(missing, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))

    min_area = max(900, int(canvas_w * canvas_h * 0.0014))
    num_c, labels, stats, centroids = cv2.connectedComponentsWithStats(missing_clean, connectivity=8)
    recovered: list[dict[str, Any]] = []
    used_names: set[str] = set()

    for cid in range(1, num_c):
        x, y, w, h, area = stats[cid]
        cx, cy = centroids[cid]
        if area < min_area:
            continue
        comp_i = (labels == cid).astype(np.uint8)
        if not has_alpha_bg:
            med_sat = float(np.median(hsv[..., 1][comp_i > 0]))
            med_dist = float(np.median(dist[comp_i > 0]))
            if med_dist < 45.0 and med_sat < 22.0:
                continue

        d_outer = cv2.dilate(comp_i, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)))
        visible_part = (d_outer > 0) & (fg_mask > 0) & (comp_mask == 0)
        # Tuck strictly horizontally toward canvas center (never vertically above/below the ear!)
        vis_ys, _ = np.where(visible_part)
        if len(vis_ys) == 0:
            continue
        y_lo = int(vis_ys.min()) + 4
        y_hi = int(vis_ys.max()) - 4
        horiz_kernel = np.ones((3, 41), dtype=np.uint8)
        d_tuck = cv2.dilate(visible_part.astype(np.uint8), horiz_kernel)
        tuck_region = (d_tuck > 0) & (comp_mask > 0) & (~visible_part)
        if y_lo < y_hi:
            tuck_region[:y_lo, :] = False
            tuck_region[y_hi + 1 :, :] = False
        union = visible_part | tuck_region
        nz_u = cv2.findNonZero(union.astype(np.uint8))
        if nz_u is None:
            continue
        rx, ry, rw, rh = cv2.boundingRect(nz_u)
        roi_vis = visible_part[ry : ry + rh, rx : rx + rw]
        roi_tuck = tuck_region[ry : ry + rh, rx : rx + rw]
        roi_orig = orig_rs[ry : ry + rh, rx : rx + rw, :3].astype(np.float32)
        roi_soft = soft_fg_alpha[ry : ry + rh, rx : rx + rw]

        roi_rgb = roi_orig.copy()
        if not has_alpha_bg:
            edge = roi_vis & (roi_soft > 0.05) & (roi_soft < 0.98)
            roi_rgb[edge] = np.clip(
                (roi_orig[edge] - bg_rgb * (1.0 - roi_soft[edge, None])) / np.maximum(roi_soft[edge, None], 0.15),
                0,
                255,
            )

        core = cv2.erode(roi_vis.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
        if not np.any(core):
            core = roi_vis
        dist_tuck, vor_labels = cv2.distanceTransformWithLabels(
            (~core).astype(np.uint8), cv2.DIST_L2, 5, labelType=cv2.DIST_LABEL_PIXEL
        )
        cy_idx, cx_idx = np.where(core)
        safe_idx = np.clip(vor_labels - 1, 0, len(cy_idx) - 1)
        nearest_rgb = roi_rgb[cy_idx[safe_idx], cx_idx[safe_idx]]

        final_rgb = np.where(roi_vis[..., None], roi_rgb, nearest_rgb)
        tuck_alpha = np.clip(1.0 - np.maximum(0.0, dist_tuck - 10.0) / 14.0, 0.0, 1.0) * roi_tuck
        final_alpha = np.where(roi_vis, roi_soft, tuck_alpha)
        crop = np.dstack([np.clip(final_rgb, 0, 255).astype(np.uint8), np.clip(final_alpha * 255.0, 0, 255).astype(np.uint8)])

        side = "r" if cx < canvas_w / 2 else "l"
        base_tag = f"ears-{side}" if cy < canvas_h * 0.55 else f"extra-{side}"
        tag = base_tag
        suffix = 2
        while tag in used_names:
            tag = f"{base_tag}-{suffix}"
            suffix += 1
        used_names.add(tag)

        rel_file = f"layers/{tag}.png"
        Image.fromarray(crop).save(output_dir / rel_file)
        recovered.append(
            {
                "name": tag,
                "file": rel_file,
                "left": int(rx),
                "top": int(ry),
                "right": int(rx + rw),
                "bottom": int(ry + rh),
                "width": int(rw),
                "height": int(rh),
                "depth_median": 0.85,
                "recovered": True,
            }
        )
        print(f"[run_seethrough] Recovered missing appendage: {tag} ({rw}x{rh})", flush=True)

    if not recovered:
        return layers

    recovered_names = {r["name"] for r in recovered}
    merged = [l for l in layers if l["name"] not in recovered_names] + recovered
    merged.sort(key=lambda l: l["depth_median"], reverse=True)
    return merged


def render_previews(
    output_dir: Path,
    canvas_w: int,
    canvas_h: int,
    layers: list[dict[str, Any]],
) -> None:
    composite = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
    for layer in layers:
        layer_img = Image.open(output_dir / layer["file"]).convert("RGBA")
        lw = max(1, layer["right"] - layer["left"])
        lh = max(1, layer["bottom"] - layer["top"])
        if layer_img.size != (lw, lh):
            layer_img = layer_img.resize((lw, lh), Image.Resampling.LANCZOS)
        composite.alpha_composite(layer_img, (layer["left"], layer["top"]))

    composite.save(output_dir / "composite_rgba.png")

    checker = make_checkerboard(canvas_w, canvas_h, tile=24)
    checker.alpha_composite(composite)
    checker.convert("RGB").save(output_dir / "composite_preview.png")

    # Contact sheet: first cell = composite, followed by all layers in draw order (back -> front)
    cells: list[tuple[str, Image.Image]] = [("00 COMPOSITE", composite)]
    for idx, layer in enumerate(layers, start=1):
        full = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        layer_img = Image.open(output_dir / layer["file"]).convert("RGBA")
        lw = max(1, layer["right"] - layer["left"])
        lh = max(1, layer["bottom"] - layer["top"])
        if layer_img.size != (lw, lh):
            layer_img = layer_img.resize((lw, lh), Image.Resampling.LANCZOS)
        full.alpha_composite(layer_img, (layer["left"], layer["top"]))
        label = f"{idx:02d} {layer['name']} (z={layer['depth_median']:.2f})"
        cells.append((label, full))

    cols = 5
    rows = math.ceil(len(cells) / cols)
    cell_size = 256
    label_h = 26
    pad = 8
    sheet_w = cols * (cell_size + pad) + pad
    sheet_h = rows * (cell_size + label_h + pad) + pad
    sheet = Image.new("RGB", (sheet_w, sheet_h), (28, 31, 38))
    draw = ImageDraw.Draw(sheet)

    tile_bg = make_checkerboard(cell_size, cell_size, tile=16).convert("RGB")
    for idx, (label, img) in enumerate(cells):
        r, c = divmod(idx, cols)
        x0 = pad + c * (cell_size + pad)
        y0 = pad + r * (cell_size + label_h + pad)
        sheet.paste(tile_bg, (x0, y0))
        thumb = img.resize((cell_size, cell_size), Image.Resampling.LANCZOS)
        sheet.paste(thumb, (x0, y0), thumb)
        draw.rectangle([x0, y0 + cell_size, x0 + cell_size, y0 + cell_size + label_h], fill=(20, 23, 29))
        draw.text((x0 + 6, y0 + cell_size + 6), label[:34], fill=(235, 240, 248))

    sheet.save(output_dir / "contact_sheet.png")


def build_prompt(args: argparse.Namespace, uploaded_image: str) -> dict[str, Any]:
    prompt = json.loads(Path(args.workflow).read_text(encoding="utf-8"))
    prompt["1"]["inputs"]["image"] = uploaded_image
    prompt["2"]["inputs"]["quant_mode"] = args.quant
    prompt["2"]["inputs"]["group_offload"] = args.group_offload
    prompt["2"]["inputs"]["auto_download"] = args.auto_download
    prompt["3"]["inputs"]["quant_mode"] = args.quant
    prompt["3"]["inputs"]["group_offload"] = args.group_offload
    prompt["3"]["inputs"]["auto_download"] = args.auto_download
    prompt["4"]["inputs"]["seed"] = args.seed
    prompt["4"]["inputs"]["resolution"] = args.resolution
    prompt["4"]["inputs"]["num_inference_steps"] = args.steps
    prompt["5"]["inputs"]["seed"] = args.seed
    prompt["5"]["inputs"]["resolution_depth"] = args.depth_resolution
    prompt["6"]["inputs"]["tblr_split"] = not args.no_tblr_split
    prompt["6"]["inputs"]["use_lama"] = not args.no_lama
    prompt["7"]["inputs"]["filename_prefix"] = args.prefix
    prompt["8"]["inputs"]["filename_prefix"] = f"{args.prefix}_composite"
    return prompt


def main() -> int:
    parser = argparse.ArgumentParser(description="Run See-through layer splitting via ComfyUI API.")
    parser.add_argument("--input", required=True, help="Path to clean front-facing character PNG/JPG.")
    parser.add_argument("--output", required=True, help="Output directory for normalized layers + previews.")
    parser.add_argument("--prefix", default="avatar", help="Layer filename prefix (default: avatar).")
    parser.add_argument("--comfy-url", default="http://127.0.0.1:8188", help="Running ComfyUI base URL.")
    parser.add_argument("--workflow", default=str(DEFAULT_WORKFLOW), help="Path to API workflow JSON.")
    parser.add_argument("--seed", type=int, default=42, help="Deterministic seed (default: 42).")
    parser.add_argument("--resolution", type=int, default=1024, help="LayerDiff resolution (default: 1024 for 16GB VRAM).")
    parser.add_argument("--depth-resolution", type=int, default=768, help="Marigold depth resolution (default: 768).")
    parser.add_argument("--steps", type=int, default=25, help="Diffusion steps (default: 25).")
    parser.add_argument("--quant", choices=("none", "nf4"), default="none", help="Quantization mode (default: none).")
    parser.add_argument("--group-offload", action="store_true", help="Enable group offload for 10-12GB GPUs.")
    parser.add_argument("--auto-download", action="store_true", help="Allow HuggingFace downloads if missing locally.")
    parser.add_argument("--no-tblr-split", action="store_true", help="Disable L/R splitting for symmetric parts.")
    parser.add_argument("--no-lama", action="store_true", help="Use OpenCV instead of LaMa inpainting.")
    parser.add_argument("--no-recover-missing", action="store_true", help="Disable residual recovery for dropped ears/accessories.")
    parser.add_argument("--include-depth", action="store_true", help="Also download per-layer depth PNGs.")
    parser.add_argument("--prompt-id", default="", help="Attach to an already-queued ComfyUI prompt_id.")
    parser.add_argument("--timeout", type=float, default=1800.0, help="Max wait seconds (default: 1800).")
    args = parser.parse_args()

    input_path = Path(args.input).resolve()
    if not args.prompt_id and not input_path.is_file():
        print(f"Input image not found: {input_path}", file=sys.stderr)
        return 1

    base_url = args.comfy_url.rstrip("/")
    output_dir = Path(args.output).resolve()
    layers_dir = output_dir / "layers"
    layers_dir.mkdir(parents=True, exist_ok=True)
    if args.include_depth:
        (output_dir / "depth").mkdir(parents=True, exist_ok=True)

    t0 = time.time()
    if args.prompt_id:
        prompt_id = args.prompt_id
        print(f"[run_seethrough] Attaching to running prompt {prompt_id} at {base_url}", flush=True)
    else:
        # Verify server reachability and SeeThrough nodes
        try:
            info = _http_json(f"{base_url}/object_info/SeeThrough_GenerateLayers", timeout=15.0)
            if "SeeThrough_GenerateLayers" not in info:
                raise RuntimeError("SeeThrough_GenerateLayers node not registered in ComfyUI.")
        except (urllib.error.URLError, RuntimeError) as exc:
            print(f"[run_seethrough] ComfyUI check failed at {base_url}: {exc}", file=sys.stderr)
            return 1

        print(f"[run_seethrough] Uploading {input_path.name} -> {base_url}", flush=True)
        uploaded_name = upload_image(base_url, input_path, remote_name=f"{args.prefix}_{input_path.name}")

        prompt = build_prompt(args, uploaded_name)
        client_id = f"dsh-pet-{uuid.uuid4().hex[:8]}"
        print(
            f"[run_seethrough] Queuing See-through split (res={args.resolution}, steps={args.steps}, seed={args.seed})...",
            flush=True,
        )
        queued = _http_json(f"{base_url}/prompt", method="POST", payload={"prompt": prompt, "client_id": client_id})
        prompt_id = queued["prompt_id"]
        print(f"[run_seethrough] Prompt queued: {prompt_id}", flush=True)

    wait_for_prompt(base_url, prompt_id, timeout=args.timeout)
    elapsed = time.time() - t0
    print(f"[run_seethrough] Generation finished in {elapsed:.1f}s", flush=True)

    # Fetch the SeeThrough metadata pointer + layer manifest from ComfyUI output
    info_filename = fetch_output_file(base_url, "seethrough_psd_info.log").decode("utf-8").strip()
    raw_manifest = json.loads(fetch_output_file(base_url, info_filename).decode("utf-8"))

    normalized_layers: list[dict[str, Any]] = []
    for raw_layer in raw_manifest.get("layers", []):
        tag = raw_layer["name"]
        safe_tag = tag.replace("/", "_").replace("\\", "_").replace(" ", "_")
        rel_file = f"layers/{safe_tag}.png"
        png_bytes = fetch_output_file(base_url, raw_layer["filename"])
        (output_dir / rel_file).write_bytes(png_bytes)

        entry: dict[str, Any] = {
            "name": tag,
            "file": rel_file,
            "left": int(raw_layer["left"]),
            "top": int(raw_layer["top"]),
            "right": int(raw_layer["right"]),
            "bottom": int(raw_layer["bottom"]),
            "width": int(raw_layer["right"]) - int(raw_layer["left"]),
            "height": int(raw_layer["bottom"]) - int(raw_layer["top"]),
            "depth_median": float(raw_layer.get("depth_median", 1.0)),
        }
        if args.include_depth and raw_layer.get("depth_filename"):
            depth_rel = f"depth/{safe_tag}_depth.png"
            (output_dir / depth_rel).write_bytes(fetch_output_file(base_url, raw_layer["depth_filename"]))
            entry["depth_file"] = depth_rel

        normalized_layers.append(entry)

    if not args.no_recover_missing and input_path.is_file():
        normalized_layers = recover_missing_parts(
            input_path, output_dir, int(raw_manifest["width"]), int(raw_manifest["height"]), normalized_layers
        )

    manifest = {
        "schema": "dsh-pet.seethrough-layers@1",
        "source_image": input_path.name,
        "comfy_manifest": info_filename,
        "width": int(raw_manifest["width"]),
        "height": int(raw_manifest["height"]),
        "seed": args.seed,
        "resolution": args.resolution,
        "steps": args.steps,
        "elapsed_seconds": round(elapsed, 2),
        "layers": normalized_layers,
    }
    (output_dir / "layers.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(f"[run_seethrough] Saved {len(normalized_layers)} layers -> {output_dir}", flush=True)
    render_previews(output_dir, manifest["width"], manifest["height"], normalized_layers)
    print(f"[run_seethrough] Previews ready: {output_dir / 'contact_sheet.png'}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

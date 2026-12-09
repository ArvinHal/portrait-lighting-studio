"""Build the public lighting demo from a fixed list of client-side assets."""
import argparse
import hashlib
import json
import shutil
from pathlib import Path

import fetch_model

ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
ASSETS = (
    "studio.css", "lighting.css", "image-zoom.css", "image-zoom.js",
    "lighting.js", "lighting-worker.js", "lighting-presets.js", "material-estimate.js",
    "vendor/photo/LICENSE", "vendor/photo/renderer.js", "vendor/photo/reflector-emission.js",
    "vendor/photo/shaders/relight.vert", "vendor/photo/shaders/relight.frag",
    "vendor/ort/LICENSE", "vendor/ort/ThirdPartyNotices.txt", "vendor/ort/ort.wasm.min.mjs",
    "vendor/ort/ort-wasm-simd-threaded.mjs", "vendor/ort/ort-wasm-simd-threaded.wasm",
    "vendor/studiolight/LICENSE", "vendor/studiolight/modifiers.json",
    "vendor/studiolight/rembrandt_classic.json", "vendor/studiolight/high_fashion_beauty.json",
    "vendor/studiolight/golden_hour_window.json", "vendor/studiolight/cinematic_film_noir.json",
    "vendor/studiolight/direct_on_camera_flash.json",
    "vendor/depth-anything/LICENSE", "vendor/yunet/LICENSE", "vendor/yunet/yunet.onnx",
)

# Permit model/WASM requests to this site, and object URLs for local photos.
CSP = ("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; "
       "style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob: data:; "
       "worker-src 'self' blob:; base-uri 'none'; form-action 'none'")


def write_model(destination):
    folder = destination / "vendor/depth-anything/parts-v2"
    folder.mkdir(parents=True, exist_ok=True)
    size = fetch_model.TARGET.stat().st_size
    chunk_size = 2 * 1024 * 1024
    # Each part is independently retried and cached under the model digest.
    with fetch_model.TARGET.open("rb") as model:
        for index, part in enumerate(iter(lambda: model.read(chunk_size), b"")):
            (folder / f"depth-{index}.bin").write_bytes(part)
    manifest = {"size": size, "chunkSize": chunk_size, "sha256": fetch_model.DIGEST}
    (folder / "model.json").write_text(json.dumps(manifest), encoding="utf-8")


def build(destination):
    fetch_model.install()
    html = (WEB / "lighting.html").read_text(encoding="utf-8")
    html = html.replace('<html lang="zh-CN">', '<html lang="zh-CN" data-mode="demo">', 1)
    html = html.replace("<title>灯光调试 · 映室</title>", "<title>映室 · 灯光体验</title>", 1)
    # Use matching page and worker code even when a browser has cached an older
    # release whose model follows a different download layout.
    revision = hashlib.sha256()
    for name in ("lighting.js", "lighting-worker.js"):
        revision.update((WEB / name).read_text(encoding="utf-8").encode("utf-8"))
    html = html.replace('src="./lighting.js"', f'src="./lighting.js?v={revision.hexdigest()[:12]}"', 1)
    html = html.replace("</head>", f'<meta http-equiv="Content-Security-Policy" content="{CSP}"></head>', 1)
    if 'data-mode="demo"' not in html or 'Content-Security-Policy' not in html:
        raise RuntimeError("The lighting page template no longer matches the demo build.")
    destination.mkdir(parents=True)
    for name in ASSETS:
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(WEB / name, target)
    write_model(destination)
    (destination / "index.html").write_text(html, encoding="utf-8")
    shutil.copyfile(ROOT / "LICENSE", destination / "LICENSE")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path, help="New directory for static site files")
    build(parser.parse_args().destination)

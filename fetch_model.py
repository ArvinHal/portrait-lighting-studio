"""Install the pinned depth model used by the browser lighting worker."""
import hashlib
import os
import tempfile
from pathlib import Path
from urllib.request import urlopen

TARGET = Path(__file__).resolve().parent / "web/vendor/depth-anything/model.onnx"
URL = "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx"
DIGEST = "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c"


def install():
    if TARGET.exists():
        with TARGET.open("rb") as src:
            digest = hashlib.sha256()
            for block in iter(lambda: src.read(1024 * 1024), b""):
                digest.update(block)
        if digest.hexdigest() == DIGEST:
            return
    print("Downloading Depth Anything V2 Small (99 MB)...", flush=True)
    temp = None
    try:
        with urlopen(URL, timeout=90) as src, tempfile.NamedTemporaryFile(dir=TARGET.parent, delete=False) as dest:
            temp = Path(dest.name)
            digest = hashlib.sha256()
            for block in iter(lambda: src.read(1024 * 1024), b""):
                digest.update(block)
                dest.write(block)
        if digest.hexdigest() != DIGEST:
            raise RuntimeError("Depth model checksum mismatch.")
        os.replace(temp, TARGET)
    finally:
        if temp:
            temp.unlink(missing_ok=True)


if __name__ == "__main__":
    install()

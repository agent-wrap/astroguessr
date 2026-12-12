"""Prepare the independent Roman Mosaic Hunt boards (Pillow 13.0.0, NumPy 2.5.5)."""

import argparse
import hashlib
import io
import json
from pathlib import Path
from urllib.request import urlopen

import numpy as np
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
ASSETS = "https://assets.science.nasa.gov/content/dam/science/missions/rst/releases/2026/12/"
RELEASE = "https://science.nasa.gov/asset/roman/"
LICENSE = "NASA media usage guidelines; resized or re-encoded as WebP"
CREDIT = (
    "Image: NASA, STScI, Caltech/IPAC; Image Processing: Alyssa Pagan (STScI), "
    "Joseph DePasquale (STScI), Robert Hurt (Caltech/IPAC), Dario Fadda (STScI), Maxime Rizzo (NASA-GSFC)"
)
BOARDS = (
    (
        "large-magellanic-cloud", "Large Magellanic Cloud", "01M912A0QA0JKBN3A99GAVHWZQ",
        "31d732ca58662cb8abbef3008147e979a6fee6553591c79c9691fcd490f82b9b", (6000, 3583), 4096,
        CREDIT + ", Rachel Akeson (Caltech/IPAC), Andrea Bellini (STScI)",
    ),
    (
        "galactic-center", "Galactic Center", "01M91239P2E7R443PXVB8R7Y3H",
        "847e7a2973340bcfd7a2f529f114197ba0bf5f347dceac28af16896e9b2a2dd0", (3617, 4000), 3360,
        CREDIT,
    ),
)
MAX_SOURCE_BYTES = 40 * 1024**2
MAX_WEBP_BYTES = 5 * 1024**2


def download(cache, asset, sha):
    filename = f"STScI-{asset}.jpg"
    path = cache / filename
    if path.exists():
        data = path.read_bytes()
    else:
        with urlopen(ASSETS + filename, timeout=60) as response:
            data = response.read(MAX_SOURCE_BYTES + 1)
    if hashlib.sha256(data).hexdigest() != sha:
        raise ValueError(f"Unexpected SHA-256 for {filename}")
    if not path.exists():
        path.write_bytes(data)
    return data


def encode(source, expected_size, edge):
    with Image.open(io.BytesIO(source)) as image:
        rgb = ImageOps.exif_transpose(image).convert("RGB")
    if rgb.size != expected_size:
        raise ValueError(f"Unexpected source dimensions: {rgb.size}")
    rgb.thumbnail((edge, edge), Image.Resampling.LANCZOS)
    for quality in (88, 85, 82, 79):
        output = io.BytesIO()
        rgb.save(output, format="WEBP", quality=quality, method=6)
        if output.tell() <= MAX_WEBP_BYTES:
            return output.getvalue()
    raise ValueError("Unable to encode mosaic within the board size budget")


def candidates(encoded):
    with Image.open(io.BytesIO(encoded)) as image:
        width, height = image.size
        rgb = np.asarray(image)
        luma = np.asarray(image.convert("L"))
    blank = np.max(rgb, axis=2) <= 8
    unit = min(width, height)
    step = round(unit * 0.108)
    crops = []
    # Use one crop per grid cell, with three aspect-matched sizes and staggered rows.
    for row, cy in enumerate(range(step, height - step // 2, step)):
        start = step - row % 2 * (step // 2)
        for col, cx in enumerate(range(start, width - step // 2, step)):
            w = 4 * round(unit * (0.16 + (row * 2 + col) % 3 * 0.02) / 4)
            h = w * 3 // 4
            x, y = cx - w // 2, cy - h // 2
            if x < 0 or y < 0 or x + w > width or y + h > height:
                continue
            mask = blank[y:y + h, x:x + w]
            lum = luma[y:y + h, x:x + w]
            # Dark astronomical dust is valid; a contiguous black detector gap is not.
            sums = np.pad(mask, ((1, 0), (1, 0))).cumsum(0, dtype=np.int32).cumsum(1, dtype=np.int32)
            tile = 8
            dark_pixels = sums[tile:, tile:] - sums[:-tile, tile:] - sums[tile:, :-tile] + sums[:-tile, :-tile]
            if dark_pixels.max() >= 52:
                continue
            p50, p95, p99 = np.percentile(lum, (50, 95, 99))
            if p95 - p50 >= 8 and p99 - p50 >= 16:
                crops.append((x, y, w, h))
    if len(crops) < 45:
        raise ValueError(f"Not enough distinct crop candidates: {len(crops)}")
    return crops


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".cache" / "roman-mosaics")
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "mosaics")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    args.output.mkdir(parents=True, exist_ok=True)
    boards = []
    for slug, title, asset, sha, original_size, edge, credit in BOARDS:
        encoded = encode(download(args.cache, asset, sha), original_size, edge)
        crops = candidates(encoded)
        with Image.open(io.BytesIO(encoded)) as image:
            width, height = image.size
        filename = f"{slug}.webp"
        (args.output / filename).write_bytes(encoded)
        boards.append(dict(
            id=slug, title=title, source=f"{RELEASE}{slug}/", credit=credit, license=LICENSE,
            width=width, height=height, imagePath=f"mosaics/{filename}", crops=crops,
        ))
        print(f"{slug}: {width}×{height}, {len(encoded):,} bytes, {len(crops)} crops")
    manifest = json.dumps(dict(version=1, boards=boards), separators=(",", ":"))
    (args.output / "boards.json").write_text(manifest + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()

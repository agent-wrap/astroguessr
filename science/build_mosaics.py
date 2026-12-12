"""Prepare the independent Roman Mosaic Hunt boards (Pillow 13.0.0, NumPy 2.5.5)."""

import argparse
import hashlib
import json
from pathlib import Path
from urllib.request import urlopen

import numpy as np
from PIL import Image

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
        "25", "c29d6be278b6ae0dedd92597c224c105e5b8cc5fe4011155ad09567001614155", (13051, 7793), 13051,
        CREDIT + ", Rachel Akeson (Caltech/IPAC), Andrea Bellini (STScI)",
    ),
    (
        "galactic-center", "Galactic Center", "01M91239P2E7R443PXVB8R7Y3H",
        "12.5", "4eaf273fefd93e7d798eb796b332ba25fc3d9633683786303304b9ad59cdc52b", (12188, 13478), 10240,
        CREDIT,
    ),
)
MAX_SOURCE_BYTES = 330_000_000
MAX_BOARD_BYTES = 47 * 1024**2
TILE = 512
Image.MAX_IMAGE_PIXELS = 170_000_000


def download(cache, asset, rendition, sha):
    filename = f"STScI-{asset}-{rendition}.jpg"
    path = cache / filename
    if not path.exists():
        url = f"{ASSETS}STScI-{asset}.jpg/jcr:content/renditions/{rendition}-Res.jpg"
        temp = path.with_suffix(".part")
        try:
            with urlopen(url, timeout=90) as remote, temp.open("wb") as dst:
                total = 0
                while chunk := remote.read(1024 * 1024):
                    total += len(chunk)
                    if total > MAX_SOURCE_BYTES:
                        raise ValueError(f"Source exceeds download limit: {filename}")
                    dst.write(chunk)
            verify(temp, sha)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)
    else:
        verify(path, sha)
    return path


def verify(path, sha):
    with path.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != sha:
            raise ValueError(f"Unexpected SHA-256 for {path.name}")


def write_webp(image, path, quality, limit):
    image.save(path, format="WEBP", quality=quality, method=4)
    size = path.stat().st_size
    if size > limit:
        raise ValueError(f"Asset exceeds byte limit: {path.name}: {size}")
    return size


def tile_level(image, path, quality):
    path.mkdir(parents=True, exist_ok=True)
    total, largest = 0, 0
    for y in range(0, image.height, TILE):
        for x in range(0, image.width, TILE):
            tile = image.crop((x, y, min(image.width, x + TILE), min(image.height, y + TILE)))
            size = write_webp(tile, path / f"{x // TILE}-{y // TILE}.webp", quality, 160 * 1024)
            total += size
            largest = max(largest, size)
    return total, largest


def candidates(image):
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
    for slug, title, asset, rendition, sha, original_size, edge, credit in BOARDS:
        with Image.open(download(args.cache, asset, rendition, sha)) as opened:
            if opened.size != original_size or opened.getexif().get(274, 1) != 1 or opened.mode != "RGB":
                raise ValueError(f"Unexpected source dimensions, orientation or mode: {opened.size}")
            if max(opened.size) > edge:
                opened.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            width, height = opened.size
            medium = opened.resize(((width + 1) // 2, (height + 1) // 2), Image.Resampling.LANCZOS)
            overview = opened.copy()
            overview.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
            probe = medium.copy()
            probe.thumbnail((4096, 4096), Image.Resampling.LANCZOS)
            crops = [
                (round(x * width / probe.width), round(y * height / probe.height),
                 4 * int(w * width / probe.width / 4), 3 * int(w * width / probe.width / 4))
                for x, y, w, _ in candidates(probe)
            ]
            detailed_bytes, detailed_max = tile_level(opened, args.output / "tiles" / slug / "2", 71)
        medium_bytes, medium_max = tile_level(medium, args.output / "tiles" / slug / "1", 64)
        filename = f"{slug}.webp"
        overview_bytes = write_webp(overview, args.output / filename, 76, 420 * 1024)
        total = detailed_bytes + medium_bytes + overview_bytes
        if total > MAX_BOARD_BYTES:
            raise ValueError(f"Board exceeds byte limit: {slug}: {total}")
        boards.append(dict(
            id=slug, title=title, source=f"{RELEASE}{slug}/", credit=credit, license=LICENSE,
            width=width, height=height, imagePath=f"mosaics/{filename}", crops=crops,
            sourcePixels=dict(width=original_size[0], height=original_size[1]),
            overview=dict(width=overview.width, height=overview.height),
            levels=[dict(width=medium.width, height=medium.height), dict(width=width, height=height)],
        ))
        print(f"{slug}: {width}×{height}, {total:,} bytes "
              f"(overview {overview_bytes:,}, largest tile {max(detailed_max, medium_max):,}), {len(crops)} windows")
    manifest = json.dumps(dict(version=2, boards=boards), separators=(",", ":"))
    (args.output / "boards.json").write_text(manifest + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()

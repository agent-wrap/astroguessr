"""Build full-field Gallery detail from offline, checksum-verified source rasters."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import file_digest, sha256
import json
from pathlib import Path

from PIL import Image

from sources import sources

ROOT = Path(__file__).resolve().parents[1]
TILE_SIZE = 512
Image.MAX_IMAGE_PIXELS = 170_000_000
IDENTITY = ("id", "source", "image", "imageWidth", "compactWidth", "telescope")
EUCLID = {"euclid-ic342": "IC342-H.fits.gz", "euclid-ngc6744": "NGC6744-H.fits.gz"}


def read(path):
    return json.loads((ROOT / path).read_text())


def checked(path, expected):
    with path.open("rb") as handle:
        if file_digest(handle, "sha256").hexdigest() != expected:
            raise ValueError(f"Source checksum mismatch: {path}")
    return path


def jpeg(cache, source, expected):
    filename = source["asset"].rsplit("/", 1)[-1].split(".")[0]
    choices = [cache / f"{source['key']}.jpg", cache / f"{filename}.jpg"]
    path = next((choice for choice in choices if choice.is_file()), choices[0])
    with Image.open(checked(path, expected)) as image:
        if image.getexif().get(274, 1) != 1:
            raise ValueError(f"Unverified EXIF orientation: {path}")
        return image.convert("RGB")


def euclid(cache, row, proof):
    from astropy.io import fits
    import numpy as np
    from build_supplemental import stretch, wcs_for

    path = checked(cache / EUCLID[row["id"]], next(iter(proof["inputs"].values())))
    x, y, width, height = proof["nativeCrop"]
    with fits.open(path) as hdus:
        wcs_for(hdus[0])
        channel = stretch(hdus[0].data[y:y + height, x:x + width])
    if channel.shape != (height, width):
        raise ValueError(f"Crop is outside source: {path}")
    pixels = np.rint(255 * (channel / 255) ** .62).astype(np.uint8)
    if sha256(pixels.tobytes()).hexdigest()[:12] != Path(row["image"]).stem:
        raise ValueError(f"Native crop does not match the shipped raster: {path}")
    return Image.fromarray(pixels[::-1].copy())


def save(image, path, quality):
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path, quality=quality, method=5)
    return path.stat().st_size


def encode(row, image, destination, quality):
    shipped = Image.open(ROOT / "public" / row["image"])
    if abs(image.width / image.height * shipped.height - shipped.width) > 1 or image.width <= shipped.width:
        raise ValueError(f"Unexpected detail raster geometry: {row['id']}")
    width, height = image.size
    entry = {key: row[key] for key in IDENTITY}
    path = destination / row["id"]
    if max(image.size) <= 3072 and width * height <= 8_000_000:
        size = save(image, path.with_suffix(".webp"), quality)
        entry.update(kind="image", width=width, height=height, bytes=size)
        return entry, size, 1
    sizes = [image.size]
    while max(sizes[-1]) >= 6000:
        sizes.append(tuple((side + 1) // 2 for side in sizes[-1]))
    levels, total_bytes, count = [], 0, 0
    for width, height in reversed(sizes):
        layer = image if image.size == (width, height) else image.resize((width, height), Image.Resampling.LANCZOS)
        levels.append(dict(width=width, height=height))
        for y in range(0, height, TILE_SIZE):
            for x in range(0, width, TILE_SIZE):
                tile = layer.crop((x, y, min(x + TILE_SIZE, width), min(y + TILE_SIZE, height)))
                total_bytes += save(tile, path / str(width) / f"{x // TILE_SIZE}-{y // TILE_SIZE}.webp", quality)
                count += 1
    entry.update(kind="tiles", levels=levels)
    return entry, total_bytes, count


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True, help="Offline sources from science/sources.py and the Euclid ERO proof.")
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "gallery-detail")
    parser.add_argument("--manifest", type=Path, default=ROOT / "src" / "gallery-detail-data.ts")
    parser.add_argument("--quality", type=int, default=96)
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--without-euclid", action="store_true", help="For a JPEG-only pilot; use a scratch output and manifest.")
    args = parser.parse_args()
    if not 1 <= args.workers <= 4 or not 1 <= args.quality <= 100:
        parser.error("Expected 1–4 workers and WebP quality 1–100.")
    images = {sha256(("astra:" + source["key"]).encode()).hexdigest()[:12]: source
              for source in sources if source["key"] not in {"r07", "j1"}}
    catalog_proof = read("science/catalog-proof.json")
    supplemental_proof = read("science/supplemental-proof.json")
    rows = [row for row in read("public/rounds.json") if row["id"] in images]
    if not args.without_euclid:
        rows += [row for row in read("public/supplemental-rounds.json") if row["id"] in EUCLID]

    def build(row):
        ident = row["id"]
        if ident in EUCLID:
            image = euclid(args.cache, row, supplemental_proof[ident])
        else:
            image = jpeg(args.cache, images[ident], catalog_proof[ident]["assetSha256"])
        entry, encoded, count = encode(row, image, args.output, args.quality)
        print(f"{ident} {image.width}x{image.height} {entry['kind']} {encoded} bytes {count} files", flush=True)
        return entry

    with ThreadPoolExecutor(args.workers) as pool:
        entries = list(pool.map(build, rows))
    manifest = json.dumps(entries, ensure_ascii=False, indent=2)
    args.manifest.write_text(
        '// Generated by science/build_gallery_detail.py.\n'
        'import type { GalleryDetailAsset } from "./gallery-detail.js"\n\n'
        f"export const galleryDetailAssets = {manifest} satisfies readonly GalleryDetailAsset[]\n"
    )


if __name__ == "__main__":
    main()

"""Verify Roman release astrometry and regenerate independent browser/Node fixtures."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from astropy.table import Table, unique, vstack
from PIL import Image
from pyavm import AVM

from register import raster_seed, register_on_gaia

RELEASES = (
    (
        "large-magellanic-cloud", "r02", "STScI-01M912A0QA0JKBN3A99GAVHWZQ-25.jpg",
        "c29d6be278b6ae0dedd92597c224c105e5b8cc5fe4011155ad09567001614155", (13051, 7793), (13051, 7793),
    ),
    (
        "galactic-center", "r05", "STScI-01M91239P2E7R443PXVB8R7Y3H-12.5.jpg",
        "4eaf273fefd93e7d798eb796b332ba25fc3d9633683786303304b9ad59cdc52b", (12188, 13478), (9260, 10240),
    ),
)
Image.MAX_IMAGE_PIXELS = 170_000_000


def fixture(wcs, raster, relative):
    width, height = raster
    x, y = round(relative[0] * width), round(relative[1] * height)
    w = 4 * round(min(width, height) * relative[2] / 4)
    h = 3 * (w // 4)
    # Astropy's origin=0 is the center of the first pixel; the crop starts at its edge.
    left, right, top, bottom = x - .5, x + w - .5, y - .5, y + h - .5
    mx, my = (left + right) / 2, (top + bottom) / 2
    points = wcs.pixel_to_world(
        [mx, left, right, right, left, left, right, mx, mx],
        [my, top, top, bottom, bottom, my, my, top, bottom],
    ).icrs
    sky = lambda point: [round(point.ra.deg, 12), round(point.dec.deg, 12)]
    fov = [points[5].separation(points[6]).deg, points[7].separation(points[8]).deg]
    up = points[0].position_angle(points[7]).deg
    left_pa = points[0].position_angle(points[5]).deg
    if np.sin(np.deg2rad(left_pa - up)) <= 0:
        raise ValueError("Unexpected mirrored release raster")
    return dict(rect=[x, y, w, h], center=sky(points[0]), footprint=[sky(p) for p in points[1:5]], fov=fov,
                imageUpPositionAngleDeg=round(up, 8) % 360)


def check_stars(image, avm, key, gaia_cache):
    image.thumbnail((4096, 4096), Image.Resampling.LANCZOS)
    published = raster_seed(avm, image.size)
    gaia = unique(vstack([Table.read(gaia_cache / f"{key}-sample-{i}.fits") for i in range(9)]), keys=["ra", "dec"])
    gaia.sort("mag")
    fitted, count, residuals, projected, peaks = register_on_gaia(image, gaia, published)
    reference = fitted.pixel_to_world(*projected.T)
    sky_peaks = published.pixel_to_world(*peaks.T)
    median, p90 = np.percentile(reference.separation(sky_peaks).arcsec, [50, 90])
    width, height = image.size
    x, y = np.meshgrid(np.linspace(0, width - 1, 21), np.linspace(0, height - 1, 21))
    drift = published.pixel_to_world(x, y).separation(fitted.pixel_to_world(x, y)).arcsec.max()
    # The fit-vs-release grid also includes black borders without reference stars.
    if median > 4 or p90 > 9:
        raise ValueError(f"{key} published WCS did not agree with Gaia: {median:.2f}/{p90:.2f} arcsec")
    print(f"{key}: {count - len(residuals)} fit, {len(residuals)} holdout; published holdout median/p90 "
          f"{median:.2f}/{p90:.2f} arcsec; maximum published-vs-fit difference {drift:.2f} arcsec")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True, help="Task 18 official release JPEG cache")
    parser.add_argument("--gaia-cache", type=Path, required=True, help="Task 1 cached Gaia cone FITS tables")
    parser.add_argument("--fixtures", type=Path)
    args = parser.parse_args()
    records = []
    for slug, key, filename, sha, size, runtime in RELEASES:
        path = args.cache / filename
        with path.open("rb") as inp:
            if hashlib.file_digest(inp, "sha256").hexdigest() != sha:
                raise ValueError(f"Unexpected release checksum: {filename}")
        with Image.open(path) as image:
            if image.size != size or image.getexif().get(274, 1) != 1:
                raise ValueError(f"Unexpected release raster: {filename}")
            avm = AVM.from_xml(image.info["xmp"])
            if avm.Spatial.CoordinateFrame != "ICRS" or avm.Spatial.CoordsystemProjection != "TAN":
                raise ValueError(f"Unexpected spatial projection: {filename}")
            # Use WCSLIB at each resize, not the runtime's JS inverse TAN.
            wcs = raster_seed(avm, runtime)
            rects = [fixture(wcs, runtime, relative) for relative in
                     ((.12, .18, .13), (.48, .45, .18), (.73, .69, .15), (.24, .72, .12))]
            records.append(dict(id=slug, raster=runtime, crops=rects))
            check_stars(image, avm, key, args.gaia_cache)
    if args.fixtures:
        args.fixtures.write_text(json.dumps(records, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()

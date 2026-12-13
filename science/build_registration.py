"""Generate Reveal registration from the checked source rasters, never from footprints."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from astropy.coordinates import SkyCoord
from astropy.io import fits
from astropy.table import Table
from astropy.wcs import WCS
from astropy.wcs.utils import wcs_to_celestial_frame
from PIL import Image
from pyavm import AVM

import build
from build_supplemental import wcs_for
from register import raster_seed
from sources import sources
from verify_mosaic_sky import RELEASES

ROOT = Path(__file__).resolve().parents[1]
Image.MAX_IMAGE_PIXELS = 170_000_000
ORIGINALS = ("r01", "r02", "r03", "r04", "r05", "r06", "j1", "j2", "j3", "j4", "h2", "h3", "h4")
SUPPLEMENTAL = {
    "spitzer-m81": "ngc3031-1.fits",
    "spitzer-m51": "ngc5194-1.fits",
    "euclid-ic342": "IC342-H.fits.gz",
    "euclid-ngc6744": "NGC6744-H.fits.gz",
}
SAMPLES = ((0, 0), (1, 0), (1, 1), (0, 1), (.5, .5), (.25, .2), (.8, .3), (.6, .8), (.1, .65))


def read(path):
    return json.loads((ROOT / path).read_text())


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked(path, expected):
    if digest(path) != expected:
        raise ValueError(f"Source checksum mismatch: {path}")
    return path


def cached(path, *_args, **_kwargs):
    if not path.is_file():
        raise FileNotFoundError(path)
    return path


def grid(wcs, origin, span):
    kinds = [name.removesuffix("-SIP") for name in wcs.wcs.ctype]
    if kinds != ["RA---TAN", "DEC--TAN"] or wcs.wcs.radesys not in ("FK5", "ICRS") or wcs.has_distortion and not wcs.sip:
        raise ValueError(f"Unsupported registration WCS: {wcs.wcs.ctype}, {wcs.wcs.radesys}")
    if any(item is not None for item in (wcs.cpdis1, wcs.cpdis2, wcs.det2im1, wcs.det2im2)):
        raise ValueError("Detector or lookup-table distortion is not transferable to the raster.")
    sx, sy = span
    cd = wcs.pixel_scale_matrix @ np.diag(span)
    ref = (wcs.wcs.crpix - 1 - origin) / span
    ra, dec = np.deg2rad(wcs.wcs.crval)
    axes = np.array([
        [np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)],
        [-np.sin(ra), np.cos(ra), 0.],
        [-np.sin(dec) * np.cos(ra), -np.sin(dec) * np.sin(ra), np.cos(dec)],
    ])
    basis = SkyCoord(*axes.T, representation_type="cartesian",
                     frame=wcs_to_celestial_frame(wcs)).icrs.cartesian.xyz.value.T
    if not np.all(np.isfinite(cd)) or np.linalg.det(cd) == 0 or not np.all(np.isfinite(ref)):
        raise ValueError("Invalid registration scale or reference point.")
    if not np.allclose(basis @ basis.T, np.eye(3), atol=1e-12, rtol=0) or np.linalg.det(basis) <= 0:
        raise ValueError("Invalid ICRS registration basis.")
    model = dict(kind="tan", basisIcrs=basis.tolist(), referenceUV=ref.tolist(), cdDegPerUV=cd.tolist())
    if wcs.sip:
        if not np.array_equal(wcs.sip.crpix, wcs.wcs.crpix):
            raise ValueError("SIP and TAN must use the same reference pixel.")

        def terms(matrix, divisor):
            if not np.all(np.isfinite(matrix)) or max(matrix.shape) > 10:
                raise ValueError("Unsupported SIP coefficients.")
            return [[int(i), int(j), float(matrix[i, j] * sx**i * sy**j / divisor)]
                    for i, j in np.argwhere(matrix)]

        model.update(kind="tan-sip", sipUV=[terms(wcs.sip.a, sx), terms(wcs.sip.b, sy)])
    return model


def reference_samples(wcs, origin, span):
    sky = wcs.pixel_to_world(*(np.asarray(origin) + np.asarray(SAMPLES) * span).T).icrs
    return [[u, v, float(point.ra.deg), float(point.dec.deg)] for (u, v), point in zip(SAMPLES, sky)]


def image_entry(row, wcs, origin, span):
    name = row["image"]
    images = [ROOT / "public" / name, ROOT / "public" / name.replace(".webp", "-960.webp")]
    widths = [row["imageWidth"], row["compactWidth"]]
    for path, width in zip(images, widths):
        with Image.open(path) as image:
            if image.width != width:
                raise ValueError(f"Unexpected responsive raster width: {path}")
    return dict(id=row["id"], source=row["source"], telescope=row["telescope"], image=name,
                widths=widths, hashes=[digest(path) for path in images], transform=grid(wcs, origin, span))


def original_entries(cache):
    rows = {row["id"]: row for row in read("public/rounds.json")}
    proof = read("science/catalog-proof.json")
    build.cache = cached
    build.gaia = lambda path, *_args, **_kwargs: Table.read(cached(path))
    for item in sources:
        key = item["key"]
        if key not in ORIGINALS:
            continue
        ident = hashlib.sha256(("astra:" + key).encode()).hexdigest()[:12]
        asset_id = item["asset"].rsplit("/", 1)[-1].split(".")[0]
        source = cache / f"{asset_id}.jpg"
        if not source.is_file():
            source = cache / f"{key}.jpg"
        checked(source, proof[ident]["assetSha256"])
        with Image.open(source) as image:
            width, height = image.size
            if image.getexif().get(274, 1) != 1:
                raise ValueError(f"Unverified EXIF orientation: {source}")
            if item.get("mast"):
                wcs = AVM.from_image(source).to_wcs()
                origin, span = [-.5, height - .5], [width, -height]
            else:
                origin, span = [-.5, -.5], [width, height]
                if item.get("mosaic"):
                    wcs, _, _, _ = build.mosaic_wcs(item, cache, image)
                else:
                    wcs = WCS(fits.getheader(cache / f"{key}-solve" / f"{key}.wcs"), naxis=2)
        yield image_entry(rows[ident], wcs, origin, span), reference_samples(wcs, origin, span)


def supplemental_entries(cache):
    proof = read("science/supplemental-proof.json")
    for row in read("public/supplemental-rounds.json"):
        ident = row["id"]
        if ident not in SUPPLEMENTAL:
            continue
        band = SUPPLEMENTAL[ident]
        checksums = proof[ident]["inputs"].values()
        path = cache / band
        if digest(path) not in checksums:
            raise ValueError(f"Supplemental FITS checksum mismatch: {path}")
        with fits.open(path, memmap=True) as hdus:
            wcs = wcs_for(hdus[0])
        x, y, width, height = proof[ident]["nativeCrop"]
        origin, span = [x - .5, y + height - .5], [width, -height]
        yield image_entry(row, wcs, origin, span), reference_samples(wcs, origin, span)


def mosaic_entries(cache):
    boards = {board["id"]: board for board in read("public/mosaics/boards.json")["boards"]}
    for ident, _, filename, checksum, released_size, runtime in RELEASES:
        board = boards[ident]
        if (board["width"], board["height"]) != runtime or tuple(board["sourcePixels"][k] for k in ("width", "height")) != released_size:
            raise ValueError(f"Unverified runtime mosaic dimensions: {ident}")
        with Image.open(checked(cache / filename, checksum)) as image:
            if image.size != released_size or image.getexif().get(274, 1) != 1:
                raise ValueError(f"Unverified Roman release raster: {ident}")
            avm = AVM.from_xml(image.info["xmp"])
        if avm.Spatial.CoordinateFrame != "ICRS" or avm.Spatial.CoordsystemProjection != "TAN":
            raise ValueError(f"Unverified Roman release projection: {ident}")
        wcs = raster_seed(avm, runtime)
        wcs.wcs.radesys = "ICRS"
        x, y, width, height = board["crops"][0]
        samples = reference_samples(wcs, [x - .5, y - .5], [width, height])
        yield dict(id=ident, source=board["source"], image=board["imagePath"], size=runtime,
                   sourcePixels=released_size, transform=grid(wcs, [-.5, -.5], runtime)), dict(crop=[x, y, width, height], samples=samples)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("originals", "supplemental", "roman"):
        parser.add_argument("--" + name, required=True, type=Path)
    args = parser.parse_args()
    images = [*original_entries(args.originals), *supplemental_entries(args.supplemental)]
    mosaics = list(mosaic_entries(args.roman))
    if len(images) != len(ORIGINALS) + len(SUPPLEMENTAL) or len(mosaics) != len(RELEASES):
        raise ValueError("The verified source list is incomplete.")
    out = ["// Generated by science/build_registration.py. Do not edit.",
           'import type { ImageRegistrationSource, MosaicRegistrationSource } from "./observation-registration.js"', ""]
    for name, rows, type_name in (("imageRegistrations", images, "ImageRegistrationSource"),
                                  ("mosaicRegistrations", mosaics, "MosaicRegistrationSource")):
        out.append(f"export const {name}: readonly {type_name}[] = [")
        out.extend("  " + json.dumps(entry, allow_nan=False, separators=(",", ":")) + "," for entry, _ in rows)
        out.extend(("]", ""))
    (ROOT / "src/observation-registration-data.ts").write_text("\n".join(out))
    fixtures = dict(images={entry["id"]: samples for entry, samples in images},
                    mosaics={entry["id"]: fixture for entry, fixture in mosaics})
    (ROOT / "test/fixtures/observation-registration.json").write_text(json.dumps(fixtures, allow_nan=False, indent=2) + "\n")


if __name__ == "__main__":
    main()

"""Generate the small, pinned APOD collection from original release JPEGs."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from astropy.coordinates import SkyCoord
from PIL import Image
from pyavm import AVM
from scipy.ndimage import gaussian_filter, maximum_filter
from scipy.spatial import cKDTree

from build import cache, catalog_position, field_geometry, gaia, pair
from build_registration import ROOT, digest, image_entry, reference_samples
from image_orientation import image_axes

RELEASES = [
    dict(asset="heic0515a", sha="9b9162b9a679c04fe9224dd3338691fa1eb56599e111ebd750f6eafe9d028bdc",
         host="esahubble", target="M 1", name="Crab Nebula · M 1", date="2023-01-15",
         page="2023-january-15-m1-the-crab-nebula-from-hubble",
         credit="NASA, ESA and Allison Loll/Jeff Hester (Arizona State University). Acknowledgement: Davide De Martin (ESA/Hubble)",
         apod_credit="NASA, ESA, Hubble, J. Hester, A. Loll (ASU)",
         telescope="Hubble", instrument="WFPC2", distance=6500, uncertainty=1600,
         filters=["Visible light composite"], colors=["Color maps visible-light filters"],
         hint="Look for supernova filaments near the southern horn of Taurus.",
         explanation="The filaments are debris from the supernova recorded in 1054. Its central pulsar powers the diffuse glow."),
    dict(asset="weic2330a", sha="5176a8a850fc828ce5871a207fd95f9d6e74272848ff24bd2a372e4d016e9e32",
         host="esawebb", target="Cas A", name="Cassiopeia A", date="2023-12-14",
         page="2023-december-14-supernova-remnant-cassiopeia-a",
         credit="NASA, ESA, CSA, STScI, D. Milisavljevic (Purdue University), T. Temim (Princeton University), I. De Looze (University of Gent)",
         apod_credit="NASA, ESA, CSA, STScI; D. Milisavljevic (Purdue University), T. Temim (Princeton University), I. De Looze (University of Gent)",
         telescope="Webb", instrument="NIRCam", distance=11090, uncertainty=1200,
         filters=["Near-infrared composite"], colors=["Color maps near-infrared filters"],
         hint="Look for a broken shell of supernova debris in Cassiopeia.",
         explanation="Webb resolves knots of material inside the expanding shell of this young supernova remnant."),
]


def verify_peaks(image, wcs, table):
    stars = SkyCoord(table["ra"], table["dec"], unit="deg")
    x, y = wcs.world_to_pixel(stars)
    y = image.height - 1 - y
    active = (x > 32) & (x < image.width - 33) & (y > 32) & (y < image.height - 33)
    xy = np.column_stack((x[active], y[active]))
    gray = np.asarray(image.convert("L"), dtype=float)
    sharp = gaussian_filter(gray, .55) - gaussian_filter(gray, 2.6)
    peaks = np.argwhere((maximum_filter(sharp, size=5) == sharp) & (sharp > 4))
    tree = cKDTree(peaks[:, ::-1])
    residual = tree.query(xy)[0]
    matched = residual[residual < 2.6]
    controls = [np.count_nonzero(tree.query(xy + [dx, dy])[0] < 2.6)
                for dx in (-24, -16, -8, 0, 8, 16, 24) for dy in (-24, -16, -8, 0, 8, 16, 24)
                if dx or dy]
    if len(matched) < 10 or len(matched) < 1.5 * max(controls):
        raise ValueError(f"Gaia association does not beat shifted controls: {len(matched)} vs {max(controls)}")
    return dict(gaiaMatches=len(matched), gaiaShiftedMax=int(max(controls)),
                gaiaMedianPixels=round(float(np.median(matched)), 3))


def build(item, folder):
    asset, host = item["asset"], item["host"]
    asset_url = f"https://cdn.{host}.org/archives/images/screen/{asset}.jpg"
    official = f"https://{host}.org/images/{asset}/"
    apod = f"https://science.nasa.gov/image-article/apod-{item['page']}/"
    local = cache(folder / f"{asset}.jpg", asset_url)
    if digest(local) != item["sha"]:
        raise ValueError(f"Release JPEG changed: {asset}")
    with Image.open(local) as jpg:
        if jpg.getexif().get(274, 1) != 1:
            raise ValueError("Unverified EXIF orientation")
        image = jpg.convert("RGB")
    avm = AVM.from_image(str(local))
    native = avm.to_wcs()
    wcs = native.deepcopy()
    # Preserve pixel edges and scale both axes of an explicit AVM CD matrix.
    scale = np.asarray(image.size) / np.asarray(avm.Spatial.ReferenceDimension)
    cd = wcs.pixel_scale_matrix @ np.diag(1 / scale)
    wcs.wcs.crpix = (wcs.wcs.crpix - .5) * scale + .5
    wcs.wcs.cd = cd
    wcs.wcs.set()
    screen = np.asarray([[-.5, -.5], [image.width-.5, -.5], [image.width-.5, image.height-.5],
                         [-.5, image.height-.5], [(image.width-1)/2, (image.height-1)/2]])
    discrepancy = wcs.pixel_to_world(*screen.T).separation(
        native.pixel_to_world(*((screen + .5) / scale - .5).T)).arcsec
    if np.max(discrepancy) > 1e-6:
        raise ValueError(f"Screen WCS diverges from native AVM: {asset}")
    center, corners, fov = field_geometry(wcs, image.size)
    point, _, simbad = catalog_position(local.with_suffix(".simbad"), item["target"])
    x, y = wcs.world_to_pixel(point)
    if not (0 <= x < image.width and 0 <= y < image.height):
        raise ValueError(f"SIMBAD position is outside the frame: {asset}")
    evidence = verify_peaks(image, wcs, gaia(local.with_suffix(".ecsv"), center, max(fov)*60, 20.5, small=True))
    ident = hashlib.sha256(f"astra:apod:{asset}".encode()).hexdigest()[:12]
    frame = f"frames/{ident}.webp"
    for width, suffix, quality in ((image.width, "", 90), (960, "-960", 90)):
        resized = image.resize((width, round(width*image.height/image.width)), Image.Resampling.LANCZOS)
        resized.save(ROOT / "public" / frame.replace(".webp", f"{suffix}.webp"), quality=quality, method=4)
    with Image.open(ROOT / "public" / frame) as thumbnail:
        thumbnail.thumbnail((112, 112), Image.Resampling.LANCZOS)
        thumbnail.save(ROOT / "public" / frame.replace(".webp", "-gallery.webp"), quality=72)
    up, parity = image_axes(wcs, (image.width-1)/2, (image.height-1)/2, 1, 20)
    if up is None or parity != "east-left":
        raise ValueError(f"Unsupported image orientation: {asset}")
    row = dict(id=ident, image=frame, imageWidth=image.width, compactWidth=960,
               name=item["name"], telescope=item["telescope"], instrument=item["instrument"],
               center=pair(center), footprint=[pair(p) for p in corners[[3, 2, 1, 0]]], fovDeg=fov,
               imageUpPositionAngleDeg=up, distanceLy=item["distance"], uncertaintyLy=item["uncertainty"],
               distanceSource=official,
               distanceCitation="Published approximate distance; the game uses a conservative scoring tolerance.",
               difficultyDeg=12, filters=item["filters"], colors=item["colors"], credit=item["credit"],
               license="CC BY 4.0; resized", source=official, hint=item["hint"], explanation=item["explanation"],
               constellation=center.get_constellation(), astrometry="Release AVM; checked against Gaia DR3 image peaks and SIMBAD.",
               apod=dict(url=apod, date=item["date"], credit=item["apod_credit"]))
    proof = dict(url=simbad, target=item["target"], point=pair(point), asset=asset_url, assetSha256=item["sha"],
                 rights=f"https://{host}.org/copyright/", maxAvmRescaleErrorArcsec=float(np.max(discrepancy)), **evidence)
    origin, span = [-.5, image.height-.5], [image.width, -image.height]
    return row, proof, image_entry(row, wcs, origin, span), reference_samples(wcs, origin, span)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    folder = parser.parse_args().cache
    folder.mkdir(parents=True, exist_ok=True)
    rows = [build(item, folder) for item in RELEASES]
    for name, data in [
        ("public/apod-rounds.json", [row for row, _, _, _ in rows]),
        ("science/apod-proof.json", {row["id"]: proof for row, proof, _, _ in rows}),
        ("test/fixtures/apod-registration.json", {row["id"]: samples for row, _, _, samples in rows}),
    ]:
        (ROOT / name).write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")
    registrations = "\n".join("  " + json.dumps(reg, separators=(",", ":")) + "," for _, _, reg, _ in rows)
    (ROOT / "src/apod-registration-data.ts").write_text(
        '// Generated by science/build_apod.py. Do not edit.\n'
        'import type { ImageRegistrationSource } from "./observation-registration.js"\n\n'
        f'export const apodRegistrations: readonly ImageRegistrationSource[] = [\n{registrations}\n]\n')


if __name__ == "__main__":
    main()

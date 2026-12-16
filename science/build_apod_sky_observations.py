"""Generate Gallery-only APOD observations from verified release masters."""

import argparse
from hashlib import sha256
import json
from pathlib import Path

import numpy as np
from astropy.table import Table
from PIL import Image
from pyavm import AVM

from audit_apod_sky_images import compare, raster
from build import catalog_position, field_geometry, pair
from build_apod import build, verify_peaks
from build_registration import ROOT, checked, image_entry, read, reference_samples
from register import raster_seed, register_on_gaia
from image_orientation import image_axes


RELEASES = [
    dict(asset="heic0506a", sha="626f7d6ba30d186a87b834c089b449e3b77c8defce4fe85ab7edf2078e3633e2",
         host="esahubble", target="M 51", name="Whirlpool Galaxy · Hubble",
         date="2005-04-28", page="2005-april-28-m51-cosmic-whirlpool",
         credit="NASA, ESA, S. Beckwith (STScI), and The Hubble Heritage Team (STScI/AURA)",
         apod_credit="S. Beckwith (STScI), Hubble Heritage Team (STScI/AURA), ESA, NASA",
         telescope="Hubble", instrument="ACS", distance=31_000_000, uncertainty=6_000_000,
         filters=["F435W", "F555W", "F658N", "F814W"],
         colors=["Visible-light color composite"],
         hint="", explanation="Hubble shows the spiral arms of M51 and its companion NGC 5195."),
    dict(asset="weic2326a", sha="7d7a244454b17e5b11b0c49f2561a8729b43ced7afc6cfc44d479072dd340a09",
         host="esawebb", target="M 1", name="Crab Nebula · Webb",
         date="2023-11-09", page="2023-november-9-m1-the-crab-nebula",
         credit="NASA, ESA, CSA, STScI, T. Temim (Princeton University)",
         apod_credit="NASA, ESA, CSA, STScI; Tea Temim (Princeton University)",
         telescope="Webb", instrument="NIRCam / MIRI", distance=6500, uncertainty=1600,
         filters=["Near- and mid-infrared composite"], colors=["Colors map infrared filters"],
         hint="", explanation="Webb shows the shell of ejecta and the diffuse glow of the pulsar wind nebula."),
]

def fit_release(image, release):
    img = image.resize((768, round(image.height * 768 / image.width)), Image.Resampling.LANCZOS)
    seed = raster_seed(AVM.from_image(str(release)), img.size)
    table = Table.read(release.with_suffix(".ecsv"))
    holdout = np.arange(len(table)) % 4 == 0
    wcs, fitted_matches, _, _, _ = register_on_gaia(img, table[~holdout], seed)
    flipped = wcs.deepcopy()
    flipped.wcs.cd = wcs.pixel_scale_matrix @ np.diag([1, -1])
    flipped.wcs.crpix[1] = img.height + 1 - wcs.wcs.crpix[1]
    flipped.wcs.set()
    evidence = verify_peaks(img, flipped, table[holdout])
    return img, wcs, dict(method="TAN fit with independent Gaia DR3 holdout",
                          asset=f"https://cdn.esahubble.org/archives/images/screen/{release.name}",
                          fittedMatches=fitted_matches, fitSize=img.size, **evidence)


def fit_pillars(folder):
    row = next(row for row in read("public/rounds.json") if row["id"] == "f2e6bb924a13")
    checksum = "285e1f921b1fc258f48532e83dcfd30a7f9bcc704e1af9b0fa2c6468e31bc39d"
    release = checked(folder / "heic1501a.jpg", checksum)
    image = raster(ROOT / "public" / row["image"])
    reference = raster(release)
    for frame in (image, raster(ROOT / "public" / row["image"].replace(".webp", "-960.webp"))):
        if not compare(reference, frame)[0]:
            raise ValueError("The Hubble Pillars frame no longer matches the release")
    img, wcs, proof = fit_release(image, release)
    point, _, position_url = catalog_position(release.with_suffix(".simbad"), "HH 216")
    x, y = wcs.world_to_pixel(point)
    if not (0 <= x < img.width and 0 <= y < img.height):
        raise ValueError("Pillars fit places HH 216 outside the raster")
    origin, span = [-.5, -.5], list(img.size)
    proof.update(target="HH 216", url=position_url, assetSha256=checksum)
    return row, proof, image_entry(row, wcs, origin, span), reference_samples(wcs, origin, span)


def fit_eagle_spire(folder):
    asset = "heic0506b"
    checksum = "ee18837092c6fc26cebc54b8afa9bf49fb674fa2b6d5f040ad437459d6cbf927"
    release = checked(folder / f"{asset}.jpg", checksum)
    image = raster(release)
    img, wcs, proof = fit_release(image, release)
    center, corners, fov = field_geometry(wcs, img.size)
    angle, parity = image_axes(wcs, (img.width - 1) / 2, (img.height - 1) / 2, -1, 20)
    if angle is None or parity != "east-left":
        raise ValueError("Unsupported orientation for the Eagle spire")
    ident = sha256(f"astra:apod:{asset}".encode()).hexdigest()[:12]
    frame = f"frames/{ident}.webp"
    for width, suffix in ((image.width, ""), (960, "-960")):
        resized = image.resize((width, round(image.height * width / image.width)), Image.Resampling.LANCZOS)
        resized.save(ROOT / "public" / frame.replace(".webp", f"{suffix}.webp"), quality=90, method=4)
    thumb = image.copy()
    thumb.thumbnail((112, 112), Image.Resampling.LANCZOS)
    thumb.save(ROOT / "public" / frame.replace(".webp", "-gallery.webp"), quality=72)
    source = f"https://esahubble.org/images/{asset}/"
    credit = "NASA, ESA, and The Hubble Heritage Team (STScI/AURA)"
    row = dict(id=ident, image=frame, imageWidth=image.width, compactWidth=960,
               name="Stellar spire in the Eagle Nebula", telescope="Hubble", instrument="ACS",
               center=pair(center), footprint=[pair(point) for point in corners], fovDeg=fov,
               imageUpPositionAngleDeg=angle, distanceLy=7000, uncertaintyLy=1500,
               distanceSource=source, distanceCitation="Approximate release distance for the Eagle Nebula.",
               difficultyDeg=12, filters=["Visible-light composite"], colors=["Blue: oxygen; red: hydrogen"],
               credit=credit, license="CC BY 4.0; resized", source=source, hint="",
               explanation="Ultraviolet light from young stars illuminates and erodes this tower of dust and gas.",
               constellation=center.get_constellation(), astrometry="Release AVM seed; fit and holdout on Gaia DR3.",
               apod=dict(url="https://science.nasa.gov/image-article/apod-2005-april-25-the-fairy-of-eagle-nebula/",
                         date="2005-04-25", credit=credit))
    proof.update(assetSha256=checksum, rights="https://esahubble.org/copyright/",
                 note="The M16 catalog center is outside this off-center release. Gaia stars verify the whole field.")
    origin, span = [-.5, -.5], list(img.size)
    return row, proof, image_entry(row, wcs, origin, span), reference_samples(wcs, origin, span)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    folder = parser.parse_args().cache
    folder.mkdir(parents=True, exist_ok=True)
    rows = [*[build(item, folder) for item in RELEASES], fit_eagle_spire(folder)]
    overlays = [*rows, fit_pillars(folder)]
    for path, data in [
        ("src/apod-sky-observations.json", [row for row, _, _, _ in rows]),
        ("science/apod-sky-observation-proof.json", {row["id"]: proof for row, proof, _, _ in overlays}),
        ("test/fixtures/apod-sky-registration.json", {row["id"]: samples for row, _, _, samples in overlays}),
    ]:
        (ROOT / path).write_text(json.dumps(data, indent=2, allow_nan=False) + "\n")
    registrations = "\n".join("  " + json.dumps(reg, separators=(",", ":")) + "," for _, _, reg, _ in overlays)
    (ROOT / "src/apod-sky-registration-data.ts").write_text(
        '// Generated by science/build_apod_sky_observations.py. Do not edit.\n'
        'import type { ImageRegistrationSource } from "./observation-registration.js"\n\n'
        f'export const apodSkyRegistrations: readonly ImageRegistrationSource[] = [\n{registrations}\n]\n')


if __name__ == "__main__":
    main()

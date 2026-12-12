"""Generate supplemental fields from public SINGS and Euclid ERO science FITS."""
import argparse
import hashlib
import json
from pathlib import Path

from astropy.coordinates import SkyCoord
from astropy.io import fits
from astropy.wcs import WCS
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates, maximum_filter
from scipy.spatial import cKDTree

from build import cache, catalog_position, gaia, pair
from image_orientation import image_axes

ROOT = Path(__file__).resolve().parents[1]
SINGS = "https://irsa.ipac.caltech.edu/data/SPITZER/SINGS/galaxies/"
ERO = "https://irsa.ipac.caltech.edu/data/Euclid/ERO/images/"
# ESA's public releases describe the observations without relying on XML/XSLT.
EUCLID_IMAGE_PAGES = {
    "IC342": "https://www.esa.int/media/euclid-s-view-of-spiral-galaxy-ic-342-en-378047",
    "NGC6744": "https://www.esa.int/media/euclid-s-new-image-of-spiral-galaxy-ngc-6744-en-378167",
}
PC = 3.261563777

TARGETS = (
    ("spitzer-m81", "ngc3031", "M 81", "Bode’s Galaxy", "Ursa Major", 790, 3.63, .34,
     "https://ui.adsabs.harvard.edu/abs/1994ApJ...427..628F/abstract", "HST Cepheids (Freedman et al. 1994)",
     "Look for a grand-design spiral near the northern bear. The dusty arms glow strongly in this infrared composite.",
     "Spitzer’s longer IRAC band emphasizes dust in the spiral arms; the shorter bands show more starlight."),
    ("spitzer-m51", "ngc5194", "M 51", "Whirlpool Galaxy", "Canes Venatici", 500, 8.58, .30,
     "https://doi.org/10.3847/0004-637X/826/1/21", "Tip of the red giant branch (McQuinn et al. 2016); statistical and systematic errors combined",
     "Look for an interacting pair just south of the Big Dipper’s handle. One spiral arm points toward the companion.",
     "This IRAC composite highlights stellar light and warm dust in the Whirlpool and its companion."),
    ("euclid-ic342", "IC342", "IC 342", "Hidden Galaxy", "Camelopardalis", 2200, 3.45, .13,
     "https://arxiv.org/abs/1404.2987", "Infrared tip of the red giant branch (Wu et al. 2014)",
     "Look low in the Galactic plane for a face-on spiral behind a dense foreground of Milky Way stars.",
     "Euclid’s H-band imaging reveals the galaxy through foreground dust. The bright foreground stars are much closer."),
    ("euclid-ngc6744", "NGC6744", "NGC 6744", "Pavo Galaxy", "Pavo", 2200, 9.39, .43,
     "https://academic.oup.com/mnras/article/501/3/3621/6006291", "PHANGS-HST tip of the red giant branch",
     "Look far south for an inclined spiral with a compact center and broadly spread spiral arms.",
     "This Euclid H-band frame shows the stellar structure of a nearby Milky Way-like spiral."),
)
HASHES = {
    "IC342-H.fits.gz": "40e75a2b79e9274999584757959918e553cc7cc381e272145f8137ed7ee75c47",
    "NGC6744-H.fits.gz": "a877ffca2c90056b131fc55805087112e2a004123aa564ef3cc1a79be788979d",
    "ngc3031-1.fits": "9b74e6c6df20f4083c5374120487c5385cd8e1529a4d2fdb2df53f32b7d65991",
    "ngc3031-2.fits": "be45e70d5bce2ec597298bd8707b5b21fad00c49c86c35cfe145eca8c2fccc74",
    "ngc3031-4.fits": "fbd65d4eb48880c06ec99ea068c9b18dfede22fa39dd5fc6bf62efac66dba85d",
    "ngc5194-1.fits": "b6364775a952c2f847e4bc193327d94f731ca7bfc68747d84bfbac05fd1c0e41",
    "ngc5194-2.fits": "f607255a9092020c608eac10b654e13d9c1f5967690ff4b76be6c6d86faca2a5",
    "ngc5194-4.fits": "ee5df8c19ce925083c576cf79c7291222d29a924eb51a7b98f22823da1db5f7b",
}


def verified(directory, name, url):
    path = cache(directory / name, url)
    with path.open("rb") as handle:
        if hashlib.file_digest(handle, "sha256").hexdigest() != HASHES[name]:
            raise ValueError(f"Unexpected source checksum: {name}")
    return path


def wcs_for(hdu):
    header = hdu.header
    wcs = WCS(header, relax=False).celestial
    # SINGS products are resampled TAN mosaics. Use the published TAN output grid,
    # not legacy SIP coefficients from the detector header; check against Gaia.
    if header.get("CTYPE1") == "RA---TAN" and wcs.sip is not None:
        wcs.sip = None
    if list(wcs.wcs.ctype) != ["RA---TAN", "DEC--TAN"] or wcs.wcs.radesys != "ICRS":
        raise ValueError("Unexpected output-grid projection")
    return wcs


def stretch(data):
    finite = np.isfinite(data)
    if finite.mean() < .97:
        raise ValueError(f"Too many blank pixels: {finite.mean():.3f} coverage")
    lo, hi = np.percentile(data[finite], (5, 99.85))
    z = np.clip((np.where(finite, data, lo) - lo) / (hi - lo), 0, 1)
    return np.rint(255 * np.arcsinh(z * 12) / np.arcsinh(12)).astype(np.uint8)


def star_check(channel, wcs, x0, y0, stars):
    x, y = wcs.world_to_pixel(SkyCoord(stars["ra"], stars["dec"], unit="deg"))
    h, w = channel.shape
    x, y = x - x0, y - y0
    good = (x > 8) & (x < w - 9) & (y > 8) & (y < h - 9)
    points = np.column_stack((x[good], y[good]))
    values = channel.astype(np.float32)
    contrast = gaussian_filter(values, 1) - gaussian_filter(values, 4)
    peaks = np.argwhere((maximum_filter(contrast, size=5) == contrast) & (contrast > 9))[:, ::-1]
    tree = cKDTree(peaks)
    scale = np.sqrt(abs(np.linalg.det(wcs.pixel_scale_matrix))) * 3600
    # Peak positions are quantized to native pixels, not a fixed angular radius.
    tolerance = 1.5
    distance, indices = tree.query(points)
    close = distance < tolerance
    distinct, members = np.unique(indices[close], return_index=True)
    counts = [int(np.count_nonzero(tree.query(points + shift)[0] < tolerance))
              for shift in ([19, 17], [-19, 17], [19, -17], [-19, -17])]
    if len(distinct) < 8 or len(distinct) < 3 * max(counts):
        raise ValueError(f"Insufficient distinct Gaia agreement: {len(distinct)} vs controls {counts}")
    return dict(gaiaMatches=len(distinct), gaiaShiftedControls=counts,
                gaiaMedianArcsec=round(float(np.median(distance[close][members]) * scale), 3))


def create(target, directory, frames):
    ident, key, name, title, constellation, half, mpc, error, reference, cite, hint, explanation = target
    spitzer = ident.startswith("spitzer")
    if spitzer:
        source = f"{SINGS}{key}.html"
        bands = [f"{key}-{band}.fits" for band in (1, 2, 4)]
        urls = [f"{SINGS}{key}/IRAC/{key}_v7.phot.{band}.fits" for band in (1, 2, 4)]
    else:
        source = EUCLID_IMAGE_PAGES[key]
        bands = [f"{key}-H.fits.gz"]
        urls = [f"{ERO}{key}/ERO-{key}/Euclid-NISP-H-ERO-{key}-Flattened.DR3.fits.gz"]
    position, _, simbad_url = catalog_position(directory / f"{key}-simbad.txt", name)
    stars = gaia(directory / f"{key}-gaia.fits", position, .24, 17)
    paths = [verified(directory, band, url) for band, url in zip(bands, urls)]
    with fits.open(paths[0]) as base:
        wcs = wcs_for(base[0])
        cx, cy = map(float, wcs.world_to_pixel(position))
        x0, y0 = round(cx) - half, round(cy) - half
        n = 2 * half
        channel = stretch(base[0].data[y0:y0 + n, x0:x0 + n])
        if channel.shape != (n, n):
            raise ValueError(f"Target crop outside its raster: {ident}")
    evidence = star_check(channel, wcs, x0, y0, stars)
    channels = [channel]
    for path in paths[1:]:
        with fits.open(path) as hdus:
            extra_wcs = wcs_for(hdus[0])
            ys, xs = np.mgrid[y0:y0 + n, x0:x0 + n]
            xx, yy = extra_wcs.world_to_pixel(wcs.pixel_to_world(xs, ys))
            channels.append(stretch(map_coordinates(hdus[0].data, [yy, xx], order=1, cval=np.nan)))
    pixels = np.stack(channels[::-1], axis=-1) if spitzer else np.rint(255 * (channel / 255) ** .62).astype(np.uint8)
    image = Image.fromarray(pixels[::-1].copy())
    slug = hashlib.sha256(pixels.tobytes()).hexdigest()[:12]
    image.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    image.save(frames / f"{slug}.webp", quality=86, method=6)
    compact = image.copy()
    compact.thumbnail((960, 960), Image.Resampling.LANCZOS)
    compact.save(frames / f"{slug}-960.webp", quality=78, method=6)
    l, r, b, t = x0 - .5, x0 + n - .5, y0 - .5, y0 + n - .5
    x, y = (l + r) / 2, (b + t) / 2
    center = wcs.pixel_to_world(x, y)
    footprint = [pair(wcs.pixel_to_world(a, d)) for a, d in ((l, t), (r, t), (r, b), (l, b))]
    fov = [wcs.pixel_to_world(l, y).separation(wcs.pixel_to_world(r, y)).deg,
           wcs.pixel_to_world(x, b).separation(wcs.pixel_to_world(x, t)).deg]
    row = dict(id=ident, name=f"{title} · {name}", image=f"frames/{slug}.webp", imageWidth=image.width,
               compactWidth=compact.width, telescope="Spitzer" if spitzer else "Euclid",
               instrument="IRAC" if spitzer else "NISP", center=pair(center), footprint=footprint, fovDeg=fov,
               distanceLy=round(mpc * PC * 1e6), uncertaintyLy=round(error * PC * 1e6),
               distanceSource=reference, distanceCitation=f"Parent galaxy: {mpc} ± {error} Mpc. {cite}.",
               difficultyDeg=16, filters=["IRAC 1", "IRAC 2", "IRAC 4"] if spitzer else ["NISP H"],
               colors=["Blue: 3.6 μm", "Green: 4.5 μm", "Red: 8.0 μm"] if spitzer else ["Grayscale: H band (~1.7 μm)"],
               credit=("NASA/JPL-Caltech, Spitzer SINGS team, NASA/IPAC IRSA. RGB stretch from science FITS."
                       if spitzer else "Data from ESA/Euclid/Euclid Consortium/NASA/ERO2024."),
               license=("NASA media usage guidelines; SINGS science FITS, rendered and cropped."
                        if spitzer else "Euclid ERO data: free to use with attribution; rendered and cropped."),
               source=source, hint=hint, constellation=constellation, explanation=explanation,
               astrometry="Published science-mosaic FITS ICRS TAN WCS; exact crop geometry cross-checked against Gaia DR3.")
    angle, _ = image_axes(wcs, x, y, 1, n / 4)
    if angle is not None:
        row["imageUpPositionAngleDeg"] = angle
    return row, dict(url=simbad_url, target=name, point=pair(position), inputs=dict(zip(urls, [HASHES[b] for b in bands])),
                     nativeCrop=[x0, y0, n, n], **evidence)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    rows, proof = [], {}
    for target in TARGETS:
        row, evidence = create(target, args.cache, ROOT / "public" / "frames")
        rows.append(row)
        proof[row["id"]] = evidence
        print(row["id"], evidence, flush=True)
    (ROOT / "public" / "supplemental-rounds.json").write_text(json.dumps(rows, indent=2) + "\n")
    (ROOT / "science" / "supplemental-proof.json").write_text(json.dumps(proof, indent=2) + "\n")


if __name__ == "__main__":
    main()

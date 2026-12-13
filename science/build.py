"""Rebuild survey frames, the audited catalog, and the astrometry contact sheet."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import re
import subprocess

import numpy as np
from astropy import units as u
from astropy.coordinates import SkyCoord
from astropy.io import fits
from astropy.table import Table, unique, vstack
from astropy.time import Time
from astropy.wcs import WCS
from astropy.cosmology import Planck18
from PIL import Image, ImageDraw, ImageFont
from pyavm import AVM
import requests
from scipy.ndimage import gaussian_filter, maximum_filter
from scipy.spatial import cKDTree

from sources import sources, simbad
from register import raster_seed, register_on_gaia
from image_orientation import image_axes

ROOT = Path(__file__).resolve().parents[1]
FRAMES = ROOT / "public" / "frames"
DSS = "https://alasky.cds.unistra.fr/hips-image-services/hips2fits"
MAST = "https://mast.stsci.edu/api/v0.1/Download/file"
VIZIER = "https://vizier.cfa.harvard.edu/viz-bin/asu-tsv"

Image.MAX_IMAGE_PIXELS = 200_000_000


def cache(path, url, params=None, prefix=None):
    if not path.exists():
        headers = {"Range": f"bytes=0-{prefix-1}"} if prefix else {}
        with requests.get(url, params=params, timeout=(8, 80), headers=headers, stream=True) as response:
            response.raise_for_status()
            content = next(response.iter_content(prefix)) if prefix else response.content
        path.write_bytes(content)
    return path


def pair(point):
    return [float(point.icrs.ra.deg), float(point.icrs.dec.deg)]


def catalog_position(path, target):
    url = simbad(target)
    body = cache(path, url).read_text()
    position = re.search(r"^Coordinates\(ICRS,ep=J2000,eq=2000\):\s+([\d. ]+)\s+([+-][\d. ]+)", body, re.M)
    if not position:
        raise ValueError(f"SIMBAD did not return an ICRS position for {target}")
    return SkyCoord(position[1].strip(), position[2].strip(), unit=(u.hourangle, u.deg)), body, url


def gaia(path, point, radius, mag, small=False):
    if path.exists():
        return Table.read(path)
    ra, dec = pair(point)
    params = {
        "-source": "I/355/gaiadr3", "-c": f"{ra:.5f} {dec:.5f}",
        "-out": "RA_ICRS,DE_ICRS,Gmag", "Gmag": f"<{mag:g}", "-out.max": 2000 if small else 30000,
    }
    params["-c.rm" if small else "-c.rd"] = radius
    response = requests.get(VIZIER, params=params, timeout=(7, 60))
    response.raise_for_status()
    lines = [line for line in response.text.splitlines() if line.strip() and not line.startswith("#")]
    rows = [tuple(map(float, l.split())) for l in lines[3:] if len(l.split()) == 3]
    if not rows:
        raise ValueError(f"No Gaia DR3 stars returned for {point}")
    table = Table(rows=rows, names=["ra", "dec", "mag"])
    table.sort("mag")
    table.write(path)
    return table


def mosaic_wcs(item, directory, image):
    key = item["key"]
    raw = cache(directory / f"{key}-avm.jpg", item["mosaic"], prefix=576000).read_bytes()
    start = raw.index(b"<x:xmpmeta")
    end = raw.index(b"</x:xmpmeta>", start) + len(b"</x:xmpmeta>")
    seed = raster_seed(AVM.from_xml(raw[start:end]), image.size)
    if "sample_grid" in item:
        ra, dec = item["sample_grid"]
        patches = [SkyCoord(a, d, unit="deg") for a in ra for d in dec]
    else:
        x, y = item["sample_pixels"]
        patches = [seed.pixel_to_world(a, d) for a in x for d in y]
    tables = [gaia(directory / f"{key}-sample-{i}.fits", p, 3, 17, small=True) for i, p in enumerate(patches)]
    table = unique(vstack(tables), keys=["ra", "dec"])
    table.sort("mag")
    wcs, matches, residuals, projected, peaks = register_on_gaia(image, table, seed)
    arcsec_per_px = np.prod(np.linalg.svd(wcs.pixel_scale_matrix, compute_uv=False))**.5 * 3600
    evidence = {"gaiaFitStars": matches - len(residuals), "gaiaHoldoutStars": len(residuals),
                "gaiaHoldoutMedianArcsec": float(np.median(residuals)) * arcsec_per_px,
                "gaiaHoldoutP90Arcsec": float(np.percentile(residuals, 90)) * arcsec_per_px}
    crops = [(p, mosaic_crop(image, seed.world_to_pixel(p), 180 / arcsec_per_px, projected, peaks)) for p in patches]
    return wcs, table, evidence, crops


def mosaic_crop(image, center, radius, projected, peaks):
    x, y = map(float, center)
    left, top, right, bottom = (int(n) for n in (x-radius, y-radius, x+radius, y+radius))
    crop = image.crop((left, top, right, bottom)).convert("RGB").resize((220, 220), Image.Resampling.LANCZOS)
    scale = 220 / (right-left), 220 / (bottom-top)
    draw = ImageDraw.Draw(crop)
    count = 0
    for (a, b), (c, d) in zip(projected, peaks):
        if left < a < right and top < b < bottom:
            count += 1
            px, py = (a-left)*scale[0], (b-top)*scale[1]
            qx, qy = (c-left)*scale[0], (d-top)*scale[1]
            draw.ellipse((px-4, py-4, px+4, py+4), outline="#62f9ea")
            draw.point((qx, qy), fill="#ffa16e")
    return crop, count


def solve_roman(path, image, table, low, high, scales, verify=None):
    solution = path / f"{image.stem}.wcs"
    if not solution.exists():
        (path / "solver.cfg").write_text(f"add_path {path.resolve()}\nautoindex\n")
        table.write(path / "index-input.fits", overwrite=True)
        with (path / "astrometry.log").open("w") as log:
            for scale in scales:
                subprocess.run(["build-astrometry-index", "-i", path / "index-input.fits",
                                "-o", path / f"index-{scale}.fits", "-P", str(scale), "-A", "ra",
                                "-D", "dec", "-S", "mag", "-I", str(scale)],
                               stdout=log, stderr=log, check=True, timeout=90)
            args = ["solve-field", "--dir", path, "--backend-config", path / "solver.cfg", "--no-plots",
                    "--new-fits", "none", "--scale-units", "degwidth", "--scale-low", str(low), "--scale-high",
                    str(high), "--downsample", "2", "--cpulimit", "45", "--overwrite"]
            if verify:
                args += ["--verify", verify]
            subprocess.run([*args, image.resolve()], stdout=log, stderr=log, check=True, timeout=100)
    if not solution.exists():
        raise ValueError(f"Astrometry.net could not solve {image.stem}; see {path / 'astrometry.log'}")
    return WCS(fits.getheader(solution), naxis=2)


def mast_crosscheck(item, cache_dir, asset, shape):
    header = cache(cache_dir / f"{item['key']}.headbytes", MAST, {"uri": item["mast"]}, prefix=576000)
    with header.open("rb") as f:
        fits.Header.fromfile(f)
        science = fits.Header.fromfile(f)
    mast = WCS(science, naxis=2).celestial
    release = AVM.from_image(asset).to_wcs()
    w, h = shape
    px, py = np.meshgrid(np.linspace(0, w-1, 21), np.linspace(0, h-1, 21))
    sky = release.pixel_to_world(px.ravel(), py.ravel())
    x, y = mast.world_to_pixel(sky)
    overlap = (0 <= x) & (x < science["NAXIS1"]) & (0 <= y) & (y < science["NAXIS2"])
    if overlap.sum() < 12:
        raise ValueError(f"{item['key']}: release AVM has insufficient overlap with the MAST FITS field")
    return release, f"Release AVM geometry checked against MAST {item['mast'].split('/')[-1]} and Gaia DR3"


def field_geometry(wcs, shape):
    w, h = shape
    center = wcs.pixel_to_world((w - 1) / 2, (h - 1) / 2)
    fx, fy = [-.5, w - .5, w - .5, -.5], [-.5, -.5, h - .5, h - .5]
    corners = wcs.pixel_to_world(fx, fy)
    width = wcs.pixel_to_world(-.5, (h - 1) / 2).separation(wcs.pixel_to_world(w - .5, (h - 1) / 2)).deg
    height = wcs.pixel_to_world((w - 1) / 2, -.5).separation(wcs.pixel_to_world((w - 1) / 2, h - .5)).deg
    return center, corners, [float(width), float(height)]


def host_star(item, point, body):
    proper = re.search(r"^Proper motions:\s+([-\d.]+)\s+([-\d.]+)", body, re.M)
    plx = re.search(r"^Parallax:\s+([0-9.]+)\s+\[([0-9.]+)\]", body, re.M)
    if not (proper and plx):
        raise ValueError("Missing Hipparcos motion or parallax")
    center = SkyCoord(ra=point.ra, dec=point.dec, pm_ra_cosdec=float(proper[1]) * u.mas/u.yr,
                      pm_dec=float(proper[2]) * u.mas/u.yr, distance=1000/float(plx[1]) * u.pc,
                      obstime=Time("J2000")).apply_space_motion(new_obstime=Time(item["epoch"])).icrs
    radius = item["field_radius_arcsec"] * u.arcsec
    outline = center.directional_offset_by(np.arange(0, 360, 15) * u.deg, radius)
    width = 2 * radius.to_value(u.deg)
    return center, outline, [width, width], 1000/float(plx[1]) * u.pc.to(u.lyr), 1000*float(plx[2])/float(plx[1])**2 * u.pc.to(u.lyr)


def emissive_points(im, wcs, table, original, top_down):
    """Only label actual Gaia projections near compact, observed peaks."""
    points = SkyCoord(table["ra"], table["dec"], unit="deg")
    x0, y0 = wcs.world_to_pixel(points)
    sx, sy = np.array(im.size) / original
    # solve-field's JPEG extractor keeps the raster's top-down Y convention;
    # release AVM follows the usual FITS bottom-up convention.
    y0 = y0 if top_down else original[1] - 1 - y0
    x, y = (x0 + .5) * sx - .5, (y0 + .5) * sy - .5
    valid = np.isfinite(x) & np.isfinite(y) & (x > 4) & (x < im.width - 5) & (y > 4) & (y < im.height - 5)
    pix = np.column_stack((x[valid], y[valid]))
    img = np.asarray(im.convert("L"), dtype=float)
    sharp = gaussian_filter(img, .55) - gaussian_filter(img, 2.6)
    peaks = np.argwhere((maximum_filter(sharp, size=5) == sharp) & (sharp > 4))
    if len(peaks) == 0 or len(pix) == 0:
        return [], 0
    err, _ = cKDTree(peaks[:, ::-1]).query(pix)
    matches = pix[err < 2.6]
    return matches[:140], int(len(matches))


def dss_panel(location, center, footprint, fov, size):
    width = max(fov) * 1.6
    body = cache(location, DSS, {"hips": "CDS/P/DSS2/color", "width": size, "height": size,
                               "projection": "TAN", "ra": center[0], "dec": center[1], "fov": width,
                               "format": "jpg", "coordsys": "icrs"})
    panel = Image.open(body).convert("RGB")
    wcs = WCS(naxis=2)
    scale = np.tan(np.deg2rad(width/2)) * 360 / (np.pi*size)
    wcs.wcs.crpix = [(size+1)/2, (size+1)/2]
    wcs.wcs.cdelt = [-scale, scale]
    wcs.wcs.crval = center
    wcs.wcs.ctype = ["RA---TAN", "DEC--TAN"]
    x, y = wcs.world_to_pixel(SkyCoord(*np.array(footprint).T, unit="deg"))
    ring = [(a, size - b - 1) for a, b in zip(x, y)]
    draw = ImageDraw.Draw(panel)
    draw.line([*ring, ring[0]], fill="#75fff2", width=2)
    return panel


def process(item, directory):
    key = item["key"]
    asset_id = item["asset"].split("/")[-1].split(".")[0]
    fallback = directory / f"{asset_id}.jpg"
    ext = ".gif" if item.get("cgi") else ".jpg"
    asset = fallback if fallback.exists() else cache(directory / (key + ext), item["asset"])
    catalog_key = hashlib.sha256(item["target"].encode()).hexdigest()[:10]
    cat, body, url = catalog_position(directory / f"{key}-{catalog_key}-simbad.txt", item["target"])
    image = Image.open(asset)
    shape = np.array(image.size)
    proof = {"target": item["target"], "url": url, "point": pair(cat)}
    crops = []
    distance, uncertainty = item["distanceLy"], item["uncertaintyLy"]
    if item.get("redshift"):
        red = re.search(r"^Redshift:\s+([\d.]+)\s+\[([\d.]+)\]", body, re.M)
        z, dz = map(float, red.groups())
        distance = Planck18.comoving_distance(z).to_value(u.lyr)
        uncertainty = max(uncertainty, (Planck18.comoving_distance(z+dz)-Planck18.comoving_distance(z)).to_value(u.lyr))
    if item.get("cgi"):
        center, corners, fov, distance, uncertainty = host_star(item, cat, body)
        proof.update(point=pair(center), catalogJ2000=pair(cat), epoch=item["epoch"], instrumentFov=item["cgi"])
        method = "host-star pointing (coronagraph)"
        table = wcs = None
        image.seek(max(0, image.n_frames // 3))
    elif item.get("mast"):
        wcs, method = mast_crosscheck(item, directory, asset, shape)
        center, corners, fov = field_geometry(wcs, shape)
        table = gaia(directory / f"{key}-gaia.fits", center, max(fov) * .79, 20)
    elif item.get("mosaic"):
        wcs, table, evidence, crops = mosaic_wcs(item, directory, image)
        center, corners, fov = field_geometry(wcs, shape)
        proof.update(evidence)
        method = f"Gaia DR3 mosaic registration; held-out median {evidence['gaiaHoldoutMedianArcsec']:.2f}″"
    else:
        radius, low, high, mag = item["solve"]
        work = directory / f"{key}-solve"
        work.mkdir(exist_ok=True)
        table = gaia(work / "gaia.fits", cat, radius, mag)
        if "phot_g_mean_mag" in table.colnames:
            table.rename_column("phot_g_mean_mag", "mag")
        wcs = solve_roman(work, asset, table, low, high, item.get("scales", [3, 5, 7]))
        center, corners, fov = field_geometry(wcs, shape)
        method = "Astrometry.net solution against Gaia DR3"
    if not item.get("cgi"):
        cx, cy = wcs.world_to_pixel(cat)
        if not (-.5 <= cx <= shape[0] - .5 and -.5 <= cy <= shape[1] - .5):
            raise ValueError(f"{key}: catalog target {item['target']} outside image: {(float(cx), float(cy))} vs {shape.tolist()}")
    proof.update(rawProduct=item.get("mast"), assetSha256=hashlib.sha256(asset.read_bytes()).hexdigest())
    center_deg, footprint = pair(center), [pair(p) for p in corners]
    image = image.convert("RGB")
    webp = image.copy()
    webp.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
    # Keep the published IDs stable for saved journal attempts and flight checkpoints.
    opaque = hashlib.sha256(("astra:" + key).encode()).hexdigest()[:12]
    output = FRAMES / (opaque + ".webp")
    webp.save(output, quality=88, method=5)
    subprocess.run(["exiftool", "-q", "-all=", "-overwrite_original", output], check=True, timeout=20)
    compact = image.copy()
    compact.thumbnail((960, 960), Image.Resampling.LANCZOS)
    compact_output = FRAMES / (opaque + "-960.webp")
    compact.save(compact_output, quality=83, method=5)
    subprocess.run(["exiftool", "-q", "-all=", "-overwrite_original", compact_output], check=True, timeout=20)
    image.thumbnail((850, 850), Image.Resampling.LANCZOS)
    if wcs is None:
        label = "No Gaia overlay: the coronagraph suppresses the host star."
    else:
        matches, count = emissive_points(image, wcs, table, shape, top_down=not item.get("mast"))
        if count < 3:
            raise ValueError(f"{key}: fewer than three Gaia projections match compact image peaks")
        draw = ImageDraw.Draw(image)
        for x, y in matches:
            draw.ellipse((x-4, y-4, x+4, y+4), outline="#62f9ea", width=1)
        label = f"Gaia DR3: showing {len(matches)} of {count} projected stars with nearby peaks"
        proof["gaiaMatches"] = count
    dss = dss_panel(directory / f"{key}-dss.jpg", center_deg, footprint, fov, 520)
    omit = {"target", "asset", "solve", "cgi", "epoch", "field_radius_arcsec", "scales", "mast", "redshift", "ned",
            "key", "mosaic", "sample_pixels", "sample_grid"}
    data = {k: v for k, v in item.items() if k not in omit}
    if item.get("ned"):
        data["distanceSource"] = f"https://ned.ipac.caltech.edu/cgi-bin/nDistance?name={item['target'].replace(' ', '+')}"
    data.update(id=opaque, image=f"frames/{opaque}.webp", center=center_deg, footprint=footprint,
                imageWidth=webp.width, compactWidth=compact.width,
                fovDeg=fov, distanceLy=distance, uncertaintyLy=uncertainty, astrometry=method, constellation=center.get_constellation())
    if wcs is not None:
        # AVM uses FITS bottom-up Y; the solver and registered Roman rasters use top-down Y.
        up_sign = 1 if item.get("mast") else -1
        if Image.open(asset).getexif().get(274, 1) == 1:
            angle, _ = image_axes(wcs, (shape[0] - 1) / 2, (shape[1] - 1) / 2, up_sign, min(shape) / 4)
            if angle is not None:
                data["imageUpPositionAngleDeg"] = angle
    print(f"{key}: {method}; {label}", flush=True)
    return data, proof, image, dss, label, crops


def contact_sheet(results, path):
    font = ImageFont.truetype("DejaVuSans.ttf", 20)
    small = ImageFont.truetype("DejaVuSans.ttf", 14)
    pages = []
    for start in range(0, len(results), 4):
        page = Image.new("RGB", (1120, 1440), "#0d1520")
        labeler = ImageDraw.Draw(page)
        labeler.text((22, 16), "ASTROGUESSR  /  ASTROMETRY CONTACT SHEET", fill="#9cece6", font=font)
        labeler.text((22, 46), "Left: released image and projected Gaia DR3 stars   •   Right: DSS2 color and footprint", fill="#a9c1ce", font=small)
        for i, (r, _, image, dss, label, _) in enumerate(results[start:start + 4]):
            y = 78 + i * 335
            labeler.text((22, y), f"{start+i+1:02}  {r['name']}   /   {r['telescope']} • {r['instrument']}", fill="#f0fafb", font=font)
            p, q = image.copy(), dss.copy()
            p.thumbnail((710, 262), Image.Resampling.LANCZOS)
            q.thumbnail((262, 262), Image.Resampling.LANCZOS)
            page.paste(p, (22 + (710 - p.width)//2, y+28+(262-p.height)//2))
            page.paste(q, (800, y+28))
            labeler.text((22, y+296), label, fill="#9cece6", font=small)
            labeler.text((800, y+296), f"DSS2 / {max(r['fovDeg'])*60:.4f}′ frame width (long edge)", fill="#9cece6", font=small)
        pages.append(page)
    mosaic_results = [(r, e, crops) for r, e, *_, crops in results if crops]
    if mosaic_results:
        page = Image.new("RGB", (1120, 1220), "#0d1520")
        labeler = ImageDraw.Draw(page)
        labeler.text((22, 16), "ROMAN MOSAICS  /  GAIA DR3 REGISTRATION CLOSE-UPS", fill="#9cece6", font=font)
        labeler.text((22, 46), "Cyan rings: projected holdout stars   •   Orange points: matched image peaks   •   6′ cutouts", fill="#a9c1ce", font=small)
        for i, (r, e, crops) in enumerate(mosaic_results):
            y = 80 + i * 365
            stats = f"{e['gaiaHoldoutStars']} holdout stars; median {e['gaiaHoldoutMedianArcsec']:.2f}″, P90 {e['gaiaHoldoutP90Arcsec']:.2f}″"
            labeler.text((22, y), f"{r['name']}  /  {stats}", fill="#f0fafb", font=font)
            eligible = [index for index, (_, (_, count)) in enumerate(crops) if count >= 3]
            shown = np.linspace(0, len(eligible)-1, min(4, len(eligible)), dtype=int)
            for j, index in enumerate(eligible[k] for k in shown):
                p, (crop, count) = crops[index]
                x = 22 + j * 273
                page.paste(crop, (x, y + 44))
                labeler.text((x, y + 272), f"Cone {index+1} · RA {p.ra.deg:.3f}° / Dec {p.dec.deg:+.3f}°", fill="#a9c1ce", font=small)
                labeler.text((x, y + 294), f"{count} matched holdout stars", fill="#9cece6", font=small)
        pages.append(page)
    if path.suffix == ".png":
        sheet = Image.new("RGB", (pages[0].width, sum(page.height for page in pages)))
        top = 0
        for page in pages:
            sheet.paste(page, (0, top))
            top += page.height
        sheet.save(path, optimize=True)
    else:
        pages[0].save(path, resolution=105, save_all=True, append_images=pages[1:])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=ROOT / ".cache")
    parser.add_argument("--contact", type=Path, default=ROOT / ".cache" / "contact-sheet.png")
    parser.add_argument("--only", nargs="+", help="Generate test output for selected source IDs.")
    args = parser.parse_args()
    args.cache.mkdir(parents=True, exist_ok=True)
    args.contact.parent.mkdir(parents=True, exist_ok=True)
    FRAMES.mkdir(parents=True, exist_ok=True)
    chosen = [s for s in sources if not args.only or s["key"] in args.only]
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(lambda item: process(item, args.cache), chosen))
    rounds = [r for r, *_ in results]
    proof = {r["id"]: e for r, e, *_ in results}
    (ROOT / "public" / "rounds.json").write_text(json.dumps(rounds, indent=2) + "\n")
    (ROOT / "science" / "catalog-proof.json").write_text(json.dumps(proof, indent=2) + "\n")
    contact_sheet(results, args.contact)


if __name__ == "__main__":
    main()

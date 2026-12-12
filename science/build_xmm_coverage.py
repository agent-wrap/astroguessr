"""Compile a conservative lower bound to the published XMM EPIC RGB footprint."""
import argparse
import gzip
import hashlib
from pathlib import Path

from astropy import units as u
from astropy_healpix import HEALPix
from mocpy import MOC
import numpy as np
from scipy.spatial import cKDTree

SHA256 = "5909c06d511f1fcd239cea0e0100efe1a0af5e3fcb1c7fb7821ccd422ee1ff59"


def build(source):
    raw = source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != SHA256:
        raise ValueError("Unexpected ESA XMM EPIC RGB MOC revision")
    moc = MOC.from_fits(source)
    pixels = moc.flatten()
    native = HEALPix(nside=2 ** moc.max_order, order="nested")
    occupied = np.zeros(native.npix, dtype=bool)
    occupied[pixels] = True
    fine = HEALPix(nside=1024, order="nested")
    children_per_pixel = (fine.nside // native.nside) ** 2
    children = (pixels[:, None] * children_per_pixel + np.arange(children_per_pixel, dtype=np.uint64)).ravel()
    tree = cKDTree(np.stack(fine.healpix_to_xyz(children.astype(np.int64)), axis=1))
    lon, lat = np.meshgrid(np.arange(0, 360, .5), np.arange(-90, 90.1, .5))
    a, d = np.deg2rad([lon, lat])
    points = np.stack([np.cos(d) * np.cos(a), np.cos(d) * np.sin(a), np.sin(d)], axis=-1)
    chord, _ = tree.query(points, workers=3)
    estimate = np.rad2deg(2 * np.arcsin(chord / 2) - 2 / fine.nside)
    radii = np.minimum(128, np.maximum(0, np.floor(estimate * 16))).astype(np.uint8)
    # Check each candidate with a cone search that includes partially
    # overlapping HEALPix pixels. The KD tree is not the safety decision.
    for y, x in zip(*np.nonzero(radii)):
        radius = float(radii[y, x]) / 16
        overlaps = native.cone_search_lonlat(lon[y, x] * u.deg, lat[y, x] * u.deg, (radius + .00001) * u.deg)
        if occupied[overlaps].any():
            radii[y, x] = 0
    return gzip.compress(radii.tobytes(), mtime=0)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("moc", type=Path, help="ESA EPIC-RGB/Moc.fits")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_bytes(build(args.moc))

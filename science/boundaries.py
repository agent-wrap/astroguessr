"""Export Astropy's Roman 1987 IAU boundary table and ICRS-to-B1875 rotation."""
import json
from pathlib import Path

import numpy as np
from astropy.coordinates import SkyCoord, PrecessedGeocentric
from astropy.utils.data import get_pkg_data_filename
from astropy.table import Table

axes = SkyCoord(x=[1, 0, 0], y=[0, 1, 0], z=[0, 0, 1], unit="pc", representation_type="cartesian")
# Subtract the transformed origin to remove the frame's translation.
far = SkyCoord(x=[1e8, 0, 0], y=[0, 1e8, 0], z=[0, 0, 1e8], unit="pc", representation_type="cartesian")
frame = PrecessedGeocentric(equinox="B1875")
near_xyz = axes.transform_to(frame).cartesian.xyz.value
far_xyz = far.transform_to(frame).cartesian.xyz.value
matrix = (far_xyz - near_xyz) / (1e8 - 1)
rows = Table.read(get_pkg_data_filename("data/constellation_data_roman87.dat", package="astropy.coordinates"), format="ascii")
name_path = get_pkg_data_filename("data/constellation_names.dat", package="astropy.coordinates")
names = dict(line.strip().split(maxsplit=1) for line in Path(name_path).read_text().splitlines() if line.strip() and not line.startswith("#"))
out = Path(__file__).resolve().parents[1] / "src" / "constellation-boundaries.json"
out.parent.mkdir(exist_ok=True)
out.write_text(json.dumps({"matrix": np.round(matrix, 13).tolist(), "rows": [list(row) for row in rows], "names": names}, separators=(",", ":")) + "\n")

"""Compare the shipped JavaScript function against Astropy, including antipodes."""
import json
import subprocess

import numpy as np
from astropy.coordinates import SkyCoord

rng = np.random.default_rng(27031)
ra = rng.uniform(0, 360, (10000, 2))
dec = np.degrees(np.arcsin(rng.uniform(-1, 1, (10000, 2))))
pairs = np.stack([ra, dec], axis=-1).tolist()
pairs += [
    [[0, 90], [180, 90]], [[0, -90], [270, -90]], [[0, 90], [0, -90]],
    [[359.999, 0], [0.001, 0]], [[0.001, 89.999], [359.999, 89.999]],
    [[90, 45], [270.000001, -45]], [[90, -89.999], [180, 89.999]],
    [[315, 42], [315, 42]],
]
points = np.asarray(pairs)
left = SkyCoord(points[:, 0, 0], points[:, 0, 1], unit="deg")
right = SkyCoord(points[:, 1, 0], points[:, 1, 1], unit="deg")
js = """
import { separation } from './src/astro.js'
import { readFileSync } from 'node:fs'
console.log(JSON.stringify(JSON.parse(readFileSync(0, 'utf8')).map(([a,b]) => separation(a,b))))
"""
result = subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e", js], input=json.dumps(pairs),
                        text=True, check=True, capture_output=True)
error = float(np.max(np.abs(np.array(json.loads(result.stdout)) - left.separation(right).deg)) * 3600)
assert error < 1, f"separation error exceeded 1 arcsec: {error}"
print(f"{len(pairs):,} Astropy pairs passed, maximum error {error:.7f} arcsec.")

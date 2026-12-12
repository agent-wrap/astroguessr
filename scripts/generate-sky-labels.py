"""Rebuild the bundled sky labels from pinned upstream astronomy data (Python 3)."""

import csv
import io
import json
import math
from pathlib import Path
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
RAW = "https://raw.githubusercontent.com"
HYG = f"{RAW}/astronexus/HYG-Database/c7f7f883fe678cc7680169a50ccd7dcc49b060ce/hyg/CURRENT/hygdata_v41.csv"
MODERN = f"{RAW}/stellarium/stellarium/v25.4/skycultures/modern/index.json"
OPENNGC = f"{RAW}/mattiaverga/OpenNGC/be3cd6c5498806a2fbb2f7e0452ef802dbb02be0/database_files"
MESSIER = "https://science.nasa.gov/mission/hubble/science/explore-the-night-sky/hubble-messier-catalog"

# Published distance summaries in light-years. Values absent from this list
# stay unknown; OpenNGC redshift is not a distance estimate for this sample.
GALAXY_DISTANCES = {
    "NGC0224": (2_500_000, f"{MESSIER}/messier-31/"),
    "NGC0292": (210_000, "https://science.nasa.gov/image-article/apod-2005-january-18-ngc-346-in-the-small-magellanic-cloud/"),
    "NGC0598": (3_000_000, f"{MESSIER}/messier-33/"),
    "NGC3031": (11_600_000, f"{MESSIER}/messier-81/"),
    "NGC4594": (28_000_000, f"{MESSIER}/messier-104/"),
    "NGC5194": (31_000_000, f"{MESSIER}/messier-51/"),
    "ESO056-115": (160_000, "https://science.nasa.gov/image-article/apod-2008-december-19-the-large-cloud-of-magellan/"),
}


def download(url):
    with urlopen(url, timeout=60) as response:
        return response.read().decode("utf-8-sig")


def read_csv(url, delimiter=","):
    return csv.DictReader(io.StringIO(download(url)), delimiter=delimiter)


def coord(ra, dec):
    return {"ra": round(ra % 360, 6) % 360, "dec": round(dec, 6)}


def unit(point):
    ra, dec = map(math.radians, (point["ra"], point["dec"]))
    return math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec)


def angular_radius(center, vertices):
    axis = unit(center)
    return max(
        math.degrees(math.acos(max(-1, min(1, sum(a * b for a, b in zip(axis, unit(point)))))))
        for point in vertices
    )


def stars_and_positions():
    positions = {}
    stars = {}
    rows = read_csv(HYG)
    for row in rows:
        point = coord(float(row["ra"]) * 15, float(row["dec"]))
        if row["hip"]:
            positions[int(row["hip"])] = point
        name = row["proper"].strip()
        if not name or not row["mag"] or not row["hip"]:
            continue
        mag = float(row["mag"])
        if mag > 6 or name.endswith((" A", " B", " C")):
            continue
        dist = float(row["dist"])
        # HYG does not include uncertainty columns. Use its nearby-star
        # estimates only and coarsely round them, never use its sentinel.
        ly = float(f"{dist * 3.26156:.2g}") if 0 < dist < 100 else None
        old = stars.get(name)
        if old is None or old["mag"] > mag:
            stars[name] = {"id": f"HIP {row['hip']}", "name": name, **point, "mag": mag, "ly": ly}
    return sorted(stars.values(), key=lambda row: (row["mag"], row["id"])), positions


def figures(positions):
    modern = json.loads(download(MODERN))
    constellations = []
    for figure in modern["constellations"]:
        code = figure["id"].rsplit(" ", 1)[1]
        unique = sorted({hip for chain in figure["lines"] for hip in chain})
        vertices = [positions[hip] for hip in unique]
        x, y, z = map(sum, zip(*(unit(p) for p in vertices)))
        center = coord(math.degrees(math.atan2(y, x)), math.degrees(math.atan2(z, math.hypot(x, y))))
        index = {hip: i for i, hip in enumerate(unique)}
        edges = {
            tuple(sorted((index[hip1], index[hip2])))
            for chain in figure["lines"] for hip1, hip2 in zip(chain, chain[1:])
        }
        constellations.append({
            "id": code, "name": figure["common_name"]["native"], **center,
            "radius": round(angular_radius(center, vertices), 1),
            "vertices": vertices, "edges": sorted(edges),
        })
    if len(constellations) != 88:
        raise ValueError("The Stellarium Modern subset must contain 88 constellations")
    return sorted(constellations, key=lambda row: (-row["radius"], row["id"]))


def sexagesimal(value):
    degrees, minutes, seconds = map(float, value.lstrip("+-").split(":"))
    return math.copysign(degrees + minutes / 60 + seconds / 3600, float(value.split(":")[0]))


def galaxies():
    result = []
    for file in ("NGC.csv", "addendum.csv"):
        for row in read_csv(f"{OPENNGC}/{file}", ";"):
            key = row["Name"]
            if row["Type"] != "G":
                continue
            mag = float(row["V-Mag"]) if row["V-Mag"] else None
            messier = f"M{int(row['M'])}" if row["M"] else ""
            if not (key in GALAXY_DISTANCES or messier or (mag is not None and mag <= 10.5)):
                continue
            names = row["Common names"].split(",")
            name = names[0].strip() or messier or key
            if not names[0].strip() and not messier and key[3:].isdigit():
                name = f"{key[:3]} {int(key[3:])}"
            distance, _ = GALAXY_DISTANCES.get(key, (None, None))
            result.append({
                "id": messier or key, "name": name,
                **coord(sexagesimal(row["RA"]) * 15, sexagesimal(row["Dec"])),
                "mag": mag, "ly": distance,
            })
    return sorted(result, key=lambda row: (row["mag"] if row["mag"] is not None else 12, row["id"]))


def main():
    stars, positions = stars_and_positions()
    galaxy_rows = galaxies()
    if sum(row["ly"] is not None for row in galaxy_rows) != len(GALAXY_DISTANCES):
        raise ValueError("At least one galaxy distance no longer matches its catalog entry")
    datasets = {
        "stars": ([HYG], stars),
        "constellations": ([MODERN, HYG], figures(positions)),
        "galaxies": ([f"{OPENNGC}/NGC.csv", f"{OPENNGC}/addendum.csv",
                      *(url for _, url in GALAXY_DISTANCES.values())], galaxy_rows),
    }
    out = ROOT / "src" / "sky-label-data"
    out.mkdir(exist_ok=True)
    for name, (sources, rows) in datasets.items():
        with (out / f"{name}.json").open("w", encoding="utf-8", newline="\n") as file:
            file.write('{\n"license":"CC-BY-SA-4.0",\n"credits":"sky-credits.txt",\n')
            file.write(f'"sources":{json.dumps(sources, separators=(",", ":"))},\n"rows":[\n')
            file.write(",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows))
            file.write("\n]\n}\n")


if __name__ == "__main__":
    main()

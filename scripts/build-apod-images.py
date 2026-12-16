#!/usr/bin/env python3
"""Audit every APOD date and generate the approved image manifest offline."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import runpy
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
APOD = runpy.run_path(str(ROOT / "scripts/cache-apod-media.py"))
SOURCE = APOD["SOURCE"]
NASA_TERMS = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
NASA_APOD = "https://science.nasa.gov/apod/apod-about/"
NASA_ASSET = re.compile(r"/content/dam/science/cds/apod/apod/.+\.(?:jpe?g|png|webp)", re.I)
ESA_TERMS = {
    "esahubble.org": "https://esahubble.org/copyright/",
    "esawebb.org": "https://esawebb.org/copyright/",
    "www.eso.org": "https://www.eso.org/public/copyright/",
}


def permitted_nasa_credit(entry, record):
    if not (APOD["nasa_candidate"](entry) or APOD["mission_candidate"](entry)):
        return False
    credit = SOURCE["text"](record.get("credit"))
    copyright = SOURCE["text"](record.get("copyright"))
    if SOURCE["COPYRIGHT"].search(f"{credit} {copyright}"):
        return False
    if copyright and (copyright != credit or not SOURCE["NOTICE"].match(copyright)):
        return False
    return SOURCE["NOTICE"].sub("", credit) == entry.get("credit")


def nasa_asset(value):
    parsed = urlsplit(value)
    if (parsed.scheme, parsed.netloc) != ("https", "assets.science.nasa.gov") or parsed.fragment:
        return None
    path = parsed.path
    if path.startswith("/dynamicimage/assets/"):
        path = "/content/dam/" + path.removeprefix("/dynamicimage/assets/")
    if not NASA_ASSET.fullmatch(path):
        return None
    return "https://assets.science.nasa.gov/dynamicimage/assets/" + path.removeprefix("/content/dam/") + "?w=2048&h=2048&fit=clip"


def check_release(candidate, record):
    release = urlsplit(candidate["release"])
    return (release.scheme == "https" and release.netloc in ESA_TERMS
            and urlsplit(record.get("hdurl", "")).path.rsplit("/", 1)[-1] == candidate["asset"]
            and bool(candidate["match"].strip()))


def generate(entries, cache, releases):
    images = {}
    proof = {}
    counts = Counter()
    unresolved_credits = Counter()
    for entry in entries:
        day = entry["date"]
        path = cache / f"{day}.json"
        if not path.exists():
            counts["metadata-not-fetched"] += 1
            continue
        raw = json.loads(path.read_bytes())
        if raw.get("date") != day or raw.get("permalink") != entry["url"]:
            counts["different-article"] += 1
            continue
        if raw.get("media_type") != "image":
            counts["not-still-image"] += 1
            continue
        asset = raw.get("hdurl") or ""
        candidate = releases.get(day)
        if candidate and check_release(candidate, raw):
            release = candidate["release"]
            image = {"imageUrl": candidate["image"], "releaseUrl": release, "license": "CC BY 4.0",
                     "licenseUrl": ESA_TERMS[urlsplit(release).netloc], "credit": candidate["credit"]}
            method = "verified-provider-release"
        elif permitted_nasa_credit(entry, raw):
            source = nasa_asset(asset)
            if not source:
                counts["unsupported-asset"] += 1
                continue
            image = {"imageUrl": source, "releaseUrl": entry["url"], "license": "NASA media usage",
                     "licenseUrl": NASA_TERMS, "credit": entry["credit"]}
            method = "NASA-mission-credit" if APOD["mission_candidate"](entry) else "NASA-credit"
        else:
            counts["no-confirmed-rights-or-release"] += 1
            if entry.get("credit"):
                unresolved_credits[entry["credit"]] += 1
            continue
        images[day] = {"apodUrl": entry["url"], **image}
        proof[day] = {"sourceId": raw["post_id"], "apodAsset": asset, "method": method,
                      **({"releaseMatch": candidate["match"]} if method == "verified-provider-release" else {})}
        counts[method] += 1
    return images, {"archiveDates": len(entries), "viewableDates": len(images),
                    "uniqueImageUrls": len({row["imageUrl"] for row in images.values()}),
                    "counts": dict(sorted(counts.items())), "nasaApodPolicy": NASA_APOD,
                    "topUnresolvedCredits": dict(unresolved_credits.most_common(15)), "proof": proof}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=APOD["CACHE"])
    args = parser.parse_args()
    entries = json.loads(APOD["ARCHIVE"].read_bytes())["entries"]
    releases = json.loads((ROOT / "science/apod-image-releases.json").read_bytes())
    images, report = generate(entries, args.cache, releases)
    for path, value in [("public/apod-images.json", images), ("science/apod-image-coverage.json", report)]:
        SOURCE["write"](ROOT / path, (json.dumps(value, indent=2, ensure_ascii=False) + "\n").encode())
    print({key: value for key, value in report.items() if key != "proof"})


if __name__ == "__main__":
    main()

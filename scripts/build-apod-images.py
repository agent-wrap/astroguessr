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
JPL_TERMS = "https://www.jpl.nasa.gov/jpl-image-use-policy/"
NASA_ATTRIBUTION = [
    "https://www.nasa.gov/kennedy/",
    "https://www.nasa.gov/the-apollo-program/",
    "https://science.nasa.gov/mission/voyager/",
    "https://science.nasa.gov/mission/lunar-rangers-and-surveyors/",
    "https://science.nasa.gov/mission/mariner-10/",
    "https://www.nasa.gov/space-shuttle/",
    "https://www.nasa.gov/mission/artemis-i/",
    "https://www.nasa.gov/people/neil-a-armstrong/",
    "https://science.nasa.gov/mission/viking/",
    "https://science.nasa.gov/mission/galileo/",
    "https://science.nasa.gov/mission/stereo/",
    "https://science.nasa.gov/mission/trace/",
]
NASA_ASSET = re.compile(r"/content/dam/science/cds/apod/apod/.+\.(?:jpe?g|png|webp)", re.I)
ESA_TERMS = {
    "esahubble.org": "https://esahubble.org/copyright/",
    "esawebb.org": "https://esawebb.org/copyright/",
    "www.eso.org": "https://www.eso.org/public/copyright/",
}


def identity(entry, asset):
    return tuple(re.sub(r"[\W_]+", "", value.casefold()) for value in (entry["title"], entry.get("credit", ""))) + (asset,)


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


def rights_notice(entry, record):
    rights = SOURCE["text"](record.get("copyright"))
    credit = SOURCE["text"](record.get("credit"))
    if SOURCE["COPYRIGHT"].search(f"{credit} {rights}"):
        return "explicit-copyright-notice"
    if entry["rights"] == "copyright-notice" or rights and not (rights == credit and SOURCE["NOTICE"].match(rights)):
        return "separate-rights-claim"
    return None


def provider_image(candidate, record):
    release = urlsplit(candidate["release"])
    asset = urlsplit(record.get("hdurl") or "").path.rsplit("/", 1)[-1]
    if release.scheme != "https" or asset != candidate["asset"] or not candidate["match"].strip():
        return None
    if release.netloc in ESA_TERMS:
        return candidate["image"], "CC BY 4.0", ESA_TERMS[release.netloc]
    pia = candidate.get("pia", "")
    notice = " ".join(SOURCE["text"](record.get(key)) for key in ("credit", "copyright"))
    if (release.netloc != "science.nasa.gov" or not re.fullmatch(r"/photojournal/[^/]+/", release.path)
            or not re.fullmatch(r"PIA\d{5}", pia) or pia not in asset.upper()
            or SOURCE["COPYRIGHT"].search(notice)):
        return None
    path = f"/dynamicimage/assets/science/psd/photojournal/pia/{pia[:5].lower()}/{pia.lower()}/{pia}.jpg"
    return f"https://assets.science.nasa.gov{path}?w=2048&h=2048&fit=clip", "NASA media usage", NASA_TERMS


def generate(entries, cache, releases):
    images = {}
    proof = {}
    counts = Counter()
    unresolved_credits = Counter()
    reviewed = {}
    for entry in entries:
        day = entry["date"]
        candidate = releases.get(day)
        path = cache / f"{day}.json"
        if candidate and path.exists():
            raw = json.loads(path.read_bytes())
            if raw.get("date") == day and raw.get("permalink") == entry["url"] and raw.get("media_type") == "image" \
                    and provider_image(candidate, raw):
                reviewed[identity(entry, candidate["asset"])] = day, candidate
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
        repeat_date = None
        if candidate is None and reviewed:
            repeat = reviewed.get(identity(entry, urlsplit(asset).path.rsplit("/", 1)[-1]))
            if repeat:
                repeat_date, candidate = repeat
        provider = provider_image(candidate, raw) if candidate else None
        notice = rights_notice(entry, raw)
        if provider:
            release = candidate["release"]
            image_url, license_name, terms = provider
            image = {"imageUrl": image_url, "releaseUrl": release, "license": license_name,
                     "licenseUrl": terms, "credit": candidate["credit"]}
            method = "verified-Photojournal-release" if candidate.get("pia") else "verified-provider-release"
        elif notice:
            counts[notice] += 1
            continue
        elif not asset or urlsplit(asset).path.endswith("/news-thumbnail.png"):
            counts["missing-or-placeholder-asset"] += 1
            continue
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
                      **({"releaseMatch": candidate["match"]} if provider else {}),
                      **({"repeatOfReviewedDate": repeat_date} if provider and repeat_date else {}),
                      **({"accession": candidate["pia"], "priorProviderPolicy": JPL_TERMS}
                         if method == "verified-Photojournal-release" else {})}
        counts[method] += 1
    return images, {"archiveDates": len(entries), "mediaMetadataDates": len(entries) - counts["metadata-not-fetched"],
                    "viewableDates": len(images),
                    "uniqueImageUrls": len({row["imageUrl"] for row in images.values()}),
                    "counts": dict(sorted(counts.items())), "nasaApodPolicy": NASA_APOD,
                    "nasaAttributionSources": NASA_ATTRIBUTION,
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

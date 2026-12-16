"""Build the APOD-to-Gallery map from an explicit review of image identity."""

import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def read(path):
    return json.loads((ROOT / path).read_text())


def gallery_releases():
    releases = {}
    for path in ("public/rounds.json", "public/supplemental-rounds.json",
                 "public/apod-rounds.json", "src/apod-sky-observations.json"):
        for row in read(path):
            releases[f"catalog:{row['id']}"] = {
                "releaseUrl": row["source"], "credit": row["credit"], "license": row["license"],
            }
    for row in read("public/mosaics/boards.json")["boards"]:
        releases[f"roman:{row['id']}"] = {
            "releaseUrl": row["source"], "credit": row["credit"], "license": row["license"],
        }
    return releases


def article_key(url):
    parsed = urlsplit(url)
    if (parsed.scheme, parsed.netloc) != ("https", "science.nasa.gov") or parsed.query or parsed.fragment:
        raise ValueError(f"Not a canonical NASA article: {url}")
    return parsed.path.rstrip("/")


def matches(archive, releases, reviewed):
    entries = {row["date"]: article_key(row["url"]) for row in archive["entries"]}
    result = {}
    for row in sorted(reviewed["matches"], key=lambda row: row["date"]):
        day, gallery_id = row["date"], row["galleryId"]
        if day in result:
            raise ValueError(f"Duplicate confirmed match: {day}")
        if entries.get(day) != article_key(row["article"]):
            raise ValueError(f"Match does not identify the indexed NASA article: {day}")
        release = releases.get(gallery_id)
        if not release or not all(release.values()):
            raise ValueError(f"No credited, licensed Gallery release for {gallery_id}")
        evidence = row["evidence"]
        if (row["release"] != release["releaseUrl"] or evidence["aspectError"] > .003
                or evidence["rgbCorrelation"] < .98 or evidence["minimumDetailCorrelation"] < .95):
            raise ValueError(f"No review evidence for this exact release: {day}")
        result[day] = {"galleryId": gallery_id, **release}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    options = parser.parse_args()
    value = matches(read("public/apod-archive.json"), gallery_releases(), read("science/apod-sky-match-proof.json"))
    output = ROOT / "public/apod-sky-matches.json"
    body = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    if options.check:
        if output.read_text() != body:
            parser.error("public/apod-sky-matches.json must match the reviewed inputs")
    else:
        output.write_text(body)
    print(f"Verified Sky match map: {len(value)} APOD dates")


if __name__ == "__main__":
    main()

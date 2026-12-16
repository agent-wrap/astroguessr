"""Triage APOD days against cached provider AVM feeds without reading images."""

import argparse
from ast import literal_eval
from collections import Counter, defaultdict
from html import unescape
import json
import math
from pathlib import Path
import re
from urllib.parse import unquote, urlsplit

from build_apod_sky_matches import read

PROVIDERS = ("esahubble", "esawebb", "eso")
NAMES = re.compile(r"\b(ngc|ic|messier|m|abell|arp|barnard)\s*[- ]?\s*(\d{1,5})([a-z]?)\b")
IDS = re.compile(r"(?:heic|weic|opo|potw|eso)\d{4}[a-z]", re.I)
TAGS = re.compile(r"<[^>]+>")
STOP = set("image view telescope hubble webb nebula galaxy galaxies portrait composite official eso the of in a and by with from".split())


def words(value):
    body = str(value or "")
    if body.startswith(("b'", 'b"')):
        try:
            body = literal_eval(body).decode("utf-8", errors="replace")
        except (ValueError, SyntaxError, AttributeError):
            pass
    return " ".join(re.findall(r"[a-z0-9]+", unescape(TAGS.sub("", body)).casefold()))


def object_ids(value):
    return {("m" if head == "messier" else head, int(number), suffix)
            for head, number, suffix in NAMES.findall(words(value))}


def numeric_pair(value):
    if not isinstance(value, list) or len(value) != 2:
        return False
    try:
        return all(math.isfinite(float(x)) for x in value)
    except (TypeError, ValueError):
        return False


def sky_candidate(row):
    return (row.get("Type") == "Observation" and row.get("Spatial.Quality") == "Full" and
            row.get("Spatial.CoordsystemProjection") == "TAN" and
            all(numeric_pair(row.get("Spatial." + field))
                for field in ("ReferenceValue", "ReferenceDimension", "ReferencePixel", "Scale")))


def load_providers(folder):
    records = {}
    counts = {}
    for provider in PROVIDERS:
        unique = {}
        pages = sorted(folder.glob(f"{provider}*.json"))
        for path in pages:
            for row in json.loads(path.read_text()):
                ident = row.get("ID") or row.get("ResourceID")
                if ident:
                    unique[ident.casefold()] = row
        counts[provider] = {"slices": len(pages), "distinct": len(unique),
                            "observations": sum(row.get("Type") == "Observation" for row in unique.values()),
                            "fullTan": sum(sky_candidate(row) for row in unique.values()),
                            "statedCcBy4": sum("attribution 4.0" in str(row.get("Rights")).casefold()
                                               for row in unique.values())}
        records.update({(provider, ident): row for ident, row in unique.items()})
    return counts, records


def scan(folder, media):
    counts, records = load_providers(folder)
    by_id, by_object = defaultdict(set), defaultdict(set)
    headings, objects = {}, {}
    for key, row in records.items():
        by_id[key[1]].add(key)
        title, names = row.get("Title"), row.get("Subject.Name")
        headings[key] = words(title)
        objects[key] = object_ids(f"{title} {names}")
        for ident in objects[key]:
            by_object[ident].add(key)

    by_heading = defaultdict(set)
    for key, title in headings.items():
        if len(set(title.split()) - STOP) >= 2:
            by_heading[title].add(key)

    archive = read("public/apod-archive.json")
    candidates, missing = [], []
    seen_media = Counter()
    for entry in archive["entries"]:
        day = entry["date"]
        title = words(entry["title"])
        credit = words(entry.get("credit"))
        cache = media / f"{day}.json"
        record = json.loads(cache.read_text()) if cache.exists() else {}
        seen_media[record.get("media_type", "uncached")] += 1
        if record and record.get("media_type") != "image":
            continue
        media_url = record.get("hdurl", "")
        filename = unquote(urlsplit(media_url).path).rsplit("/", 1)[-1]
        embedded = {m.casefold() for m in IDS.findall(filename)}
        hit = defaultdict(set)
        for ident in embedded:
            if not by_id[ident]:
                missing.append({"date": day, "releaseId": ident, "filename": filename, "title": entry["title"]})
            for key in by_id[ident]:
                hit[key].add("release-id")
        for key in by_heading[title]:
            hit[key].add("exact-title")
        for ident in object_ids(title):
            for key in by_object[ident]:
                row = records[key]
                source_credit = words(row.get("Credit"))
                if any(term in credit and term in source_credit
                       for term in ("hubble heritage", "eso", "st sci", "stsci", "webb ero", "legus")):
                    hit[key].add("object-and-credit")
        for (provider, ident), signals in sorted(hit.items()):
            row = records[(provider, ident)]
            candidates.append({"date": day, "title": entry["title"], "provider": provider,
                               "releaseId": ident, "releaseTitle": row["Title"], "reasons": sorted(signals),
                               "media": media_url, "providerType": row.get("Type"),
                               "source": row.get("ReferenceURL"), "rights": row.get("Rights"),
                               "credit": row.get("Credit"), "fullTan": sky_candidate(row)})
    return {"providers": counts, "indexedDates": len(archive["entries"]), "media": dict(seen_media),
            "candidatePairs": len(candidates), "candidateDates": len({x["date"] for x in candidates}),
            "fullTanPairs": sum(x["fullTan"] for x in candidates),
            "signals": dict(Counter(signal for row in candidates for signal in row["reasons"])),
            "candidates": candidates, "releaseIdsOutsideCache": missing}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("providers", type=Path)
    parser.add_argument("media", type=Path)
    args = parser.parse_args()
    print(json.dumps(scan(args.providers, args.media), indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()

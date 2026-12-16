#!/usr/bin/env python3
"""Cache APOD API metadata only. Never request an image URL."""

import argparse
from datetime import date, timedelta
import json
from pathlib import Path
import re
import runpy
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "public/apod-archive.json"
CACHE = ROOT / ".cache/apod-media"
COVERAGE = ROOT / "science/apod-archive-coverage.json"
SOURCE = runpy.run_path(str(ROOT / "scripts/import-apod-archive.py"))
FIELDS = ("date", "post_id", "title", "permalink", "credit", "copyright", "media_type", "url", "hdurl")
NASA_CENTER = (r"GSFC|JSC|ARC|KSC|GRC|MSFC|Goddard Space Flight Center|Johnson Space Center|"
               r"Ames Research Center|Kennedy Space Center|Glenn Research Center|Marshall Space Flight Center")
NASA_CREDIT = re.compile(rf"NASA(?:\s*[/,–-]\s*(?:NASA\s+)?(?:{NASA_CENTER}))?|(?:{NASA_CENTER})\s*,\s*NASA", re.I)
NASA_MISSION = re.compile(
    r"(?:Apollo (?:[7-9]|1[0-7])(?: Crew)?|Voyager (?:1|2|Project)|"
    r"(?:The )?(?:Surveyor|Viking|Galileo) Project|Mariner 10|"
    r"STS-[1-9]\d{0,2}[A-D]?(?: Crew)?|STEREO Project|TRACE Project|"
    r"Neil Armstrong\s*,\s*Apollo 11)\s*,\s*NASA|NASA\s*,\s*Artemis (?:1|I)", re.I,
)
PROVIDER_LEAD = re.compile(r"ESA/(?:Hubble|Webb)|\bESO\b|Creative Commons|\bCC BY\b", re.I)


def nasa_candidate(entry):
    return entry["rights"] == "unverified" and bool(NASA_CREDIT.fullmatch(entry.get("credit", "")))


def mission_candidate(entry):
    return entry["rights"] == "unverified" and bool(NASA_MISSION.fullmatch(entry.get("credit", "")))


def candidate_windows(dates, source_duplicates=()):
    days = sorted(set(dates))
    while days:
        first = days[0]
        stop = first + timedelta(days=23)
        if any(first <= day <= stop for day in source_duplicates):
            stop -= timedelta(days=1)
        window = [day for day in days if day <= stop]
        yield first, window[-1], window
        days = days[len(window):]


def cache_windows(entries, cache, max_requests, nasa, source_duplicates):
    days = [date.fromisoformat(entry["date"]) for entry in entries
            if not (cache / f'{entry["date"]}.json').exists()]
    for i, (start, end, expected) in enumerate(candidate_windows(days, source_duplicates)):
        if i >= max_requests:
            print(f"Paused at the {max_requests}-request limit. Cached records remain in {cache}.")
            return
        query = urlencode({
            "date_from": start.strftime("%y%m%d"), "date_to": end.strftime("%y%m%d"),
            "per_page": 25, "_fields": ",".join(FIELDS),
        })
        payload = nasa.request(f'{SOURCE["API"]}?{query}', 25, 1)
        if not isinstance(payload, list) or len(payload) >= 25:
            raise ValueError(f"Ambiguous or truncated window: {start} to {end}")
        seen = set()
        records = []
        for row in payload:
            day = date.fromisoformat(row["date"])
            match = source_duplicates.get(day)
            if match and row.get("post_id") in match["alternateIds"]:
                continue
            if match and row.get("post_id") != match["canonicalId"]:
                raise ValueError(f"NASA changed the audited candidate for {day}")
            if not start <= day <= end or day in seen:
                raise ValueError(f"Unexpected or duplicate date {day} in {start} to {end}")
            seen.add(day)
            records.append(row)
        missing = set(expected) - seen
        if missing:
            raise ValueError(f"NASA did not return requested dates: {sorted(missing)}")
        for row in records:
            path = cache / f'{row["date"]}.json'
            record = {key: row[key] for key in FIELDS if key in row}
            if path.exists():
                if json.loads(path.read_bytes()) != record:
                    raise ValueError(f"NASA changed the cached record for {row['date']}")
                continue
            SOURCE["write"](path, SOURCE["compact"](record))
        if i == 0 or (i + 1) % 10 == 0:
            print(f"Cached through {end} ({i + 1} requests)", flush=True)
    print(f"Cached the selected date set in {cache}.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--max-requests", type=int, default=60)
    parser.add_argument("--nasa-only", action="store_true", help="include strict NASA-only candidates")
    parser.add_argument("--nasa-missions", action="store_true", help="include the approved exact NASA mission credits")
    parser.add_argument("--all", action="store_true", help="include the full archive date set")
    parser.add_argument("--date", action="append", default=[], help="include this specific date; repeat as needed")
    parser.add_argument("--plan", action="store_true", help="show audit and request counts without network access")
    args = parser.parse_args()
    if not 1 <= args.max_requests <= 500:
        parser.error("--max-requests must be between 1 and 500")
    entries = json.loads(ARCHIVE.read_bytes())["entries"]
    source_duplicates = {date.fromisoformat(row["date"]): {
        "canonicalId": row["selected"]["sourceId"],
        "alternateIds": {variant["sourceId"] for variant in row["alternates"]},
    } for row in json.loads(COVERAGE.read_bytes())["sourceDuplicateDates"]}
    requested = set(args.date)
    if requested - {entry["date"] for entry in entries}:
        parser.error("each requested date must exist in the archive")
    selected = [row for row in entries if args.all or row["date"] in requested or args.nasa_only and nasa_candidate(row)
                or args.nasa_missions and mission_candidate(row)]
    if args.plan:
        uncached = [date.fromisoformat(row["date"]) for row in selected if not (args.cache / f'{row["date"]}.json').exists()]
        print(json.dumps({"archiveDates": len(entries), "nasaLeadDates": sum(map(nasa_candidate, entries)),
                          "missionLeadDates": sum(map(mission_candidate, entries)),
                          "providerLeadDates": sum(bool(PROVIDER_LEAD.search(row.get("credit", ""))) for row in entries),
                          "selectedDates": len(selected),
                          "requestWindows": len(list(candidate_windows(uncached, source_duplicates)))}, indent=2))
        return
    try:
        cache_windows(selected, args.cache, args.max_requests, SOURCE["NASA"](), source_duplicates)
    except (ValueError, KeyError, OSError) as error:
        parser.exit(1, f"Stopped APOD metadata retrieval: {error}\n")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
"""Import the public NASA APOD metadata. Do not download APOD media."""

import argparse
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from hashlib import sha256
from html import unescape
import json
from pathlib import Path
import re
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

API = "https://science.nasa.gov/wp-json/wp/v2/apod-basic"
FIRST = date(1995, 6, 16)
WINDOW = 25  # NASA returns at most 25 posts per request.
VERSION = 1
ROOT = Path(__file__).resolve().parents[1]
FIELDS = "date,post_id,title,permalink,credit,copyright"
ONE_DAY = timedelta(days=1)
TELESCOPES = {
    "Hubble": r"Hubble Space Telescope|Hubble(?:'s)?(?=\s+(?:images?|views?|captures?|observes?|sees?|photographs?|deep field))|HST|Hubble",
    "Webb": r"James Webb Space Telescope|JWST|Webb",
    "Spitzer": r"Spitzer Space Telescope|Spitzer",
    "Chandra": r"Chandra X-ray Observatory|Chandra",
    "Roman": r"(?:Nancy Grace )?Roman Space Telescope",
    "Euclid": r"(?:ESA(?:'s)? )?Euclid",
    "ALMA": r"Atacama Large Millimeter(?:/Submillimeter)? Array|ALMA",
    "Very Large Telescope": r"Very Large Telescope|VLT",
    "Keck": r"W\.? M\.? Keck Observatory|Keck Observatory|Keck Telescope",
    "Subaru": r"Subaru Telescope",
    "Gaia": r"Gaia",
    "SOHO": r"Solar and Heliospheric Observatory|SOHO",
    "SDO": r"Solar Dynamics Observatory|SDO",
    "TESS": r"Transiting Exoplanet Survey Satellite|TESS",
    "Swift": r"(?:Neil Gehrels )?Swift Observatory|Swift Telescope",
    "Event Horizon Telescope": r"Event Horizon Telescope|EHT",
    "Rubin": r"(?:Vera C\. )?Rubin Observatory",
    "Herschel": r"Herschel Space Observatory|Herschel Space Telescope",
    "MeerKAT": r"MeerKAT",
}
OBJECT_TYPES = {
    "Galaxy": r"galax(?:y|ies)",
    "Nebula": r"nebul(?:a|ae|as)",
    "Star cluster": r"(?:star|globular|open) clusters?|globulars?",
    "Star": r"stars?",
    "Supernova": r"supernov(?:a|ae|as)",
    "Black hole": r"black holes?",
    "Planet": r"planets?|Mercury|Venus|Mars|Jupiter|Saturn|Uranus|Neptune|Earth",
    "Exoplanet": r"exoplanets?",
    "Moon": r"moons?|lunar",
    "Sun": r"sun|solar(?! system)",
    "Comet": r"comets?",
    "Asteroid": r"asteroids?",
    "Meteor": r"meteors?|meteorites?",
    "Aurora": r"aurora(?:e|s)?",
    "Eclipse": r"eclipses?",
}
TAG = re.compile(r"</?[a-zA-Z][^>]*>")
PHOTO = re.compile(
    r"(?:^|[;|])\s*(?:photograph(?:er|y)?\s*:|(?:photographed|photo|photograph)\s+by\b)\s*([^;|]+)",
    re.IGNORECASE,
)
NOTICE = re.compile(
    r"^\s*(?:(?:image|photo|video)\s+)?(?:credit(?:\s*&\s*copyright)?|copyright)\s*:\s*",
    re.IGNORECASE,
)
COPYRIGHT = re.compile(r"\bcopyright\b|©|\ball rights reserved\b", re.IGNORECASE)


def text(value):
    if not isinstance(value, str):
        return ""
    return " ".join(TAG.sub("", unescape(value)).split())


def matches(value, choices):
    return [label for label, words in choices.items()
            if re.search(rf"(?<!\w)(?:{words})(?!\w)", value, re.IGNORECASE)]


def photographer_name(value):
    return re.split(r"\s+(?:copyright\s*:|[-–—]\s*courtesy of\b)", value,
                    maxsplit=1, flags=re.IGNORECASE)[0].strip()


def permalink(value):
    url = urlsplit(value)
    return (url.scheme == "https" and url.netloc == "science.nasa.gov"
            and url.path.startswith("/image-article/") and not url.query and not url.fragment)


def normalize(row):
    day = date.fromisoformat(row["date"])
    title = text(row["title"])
    url = row["permalink"]
    if not title or not permalink(url):
        raise ValueError(f"APOD {day} lacks a title or a canonical NASA article link")
    raw_credit = text(row.get("credit"))
    raw_copyright = text(row.get("copyright"))
    credit = NOTICE.sub("", raw_credit)
    copyright_name = NOTICE.sub("", raw_copyright)
    # Some NASA responses repeat Image Credit verbatim in the copyright field.
    notice = COPYRIGHT.search(f"{raw_credit} {raw_copyright}")
    if not notice and copyright_name:
        notice = not (raw_copyright == raw_credit and NOTICE.match(raw_copyright))
    photographer = PHOTO.search(credit)
    telescopes = matches(f"{title} {credit}", TELESCOPES)
    # Edwin Hubble and the Hubble Constant do not identify a telescope.
    if "Hubble" in telescopes and not matches(credit, {"Hubble": TELESCOPES["Hubble"]}) and (
        re.search(r"\b(?:Edwin Hubble|Hubble (?:Constant|Law|Parameter|Tension))\b", title, re.IGNORECASE)
    ):
        telescopes.remove("Hubble")
    object_types = matches(title, OBJECT_TYPES)
    if "Star cluster" in object_types and "Star" in object_types:
        object_types.remove("Star")
    return {
        "date": day.isoformat(), "title": title, "url": url,
        **({"sourceId": row["post_id"]} if isinstance(row.get("post_id"), int) else {}),
        "rights": "copyright-notice" if notice else "unverified",
        **({"credit": credit} if credit else {}),
        **({"photographer": photographer_name(photographer[1])} if photographer else {}),
        **({"telescopes": telescopes} if telescopes else {}),
        **({"objectTypes": object_types} if object_types else {}),
    }


def windows(through):
    start = FIRST
    while start <= through:
        end = min(start + timedelta(days=WINDOW - 1), through)
        yield start, end
        start = end + ONE_DAY


def dates(start, end):
    return ((start + timedelta(days=i)).isoformat() for i in range((end - start).days + 1))


def compact(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def write(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + ".tmp")
    temp.write_bytes(content)
    temp.replace(path)


class DuplicateDates(ValueError):
    def __init__(self, counts, rows):
        self.counts = counts
        self.rows = rows
        super().__init__("NASA returned duplicate dates: " + ", ".join(
            f"{day} ({count})" for day, count in sorted(counts.items())
        ))


def validate(rows, start, end, *, allow_duplicates=False):
    if not isinstance(rows, list) or len(rows) > WINDOW:
        raise ValueError(f"Unexpected result count for {start} to {end}")
    seen = Counter()
    for row in rows:
        if not start.isoformat() <= row["date"] <= end.isoformat():
            raise ValueError(f"NASA returned {row['date']} outside {start} to {end}")
        seen[row["date"]] += 1
    duplicates = {day: count for day, count in seen.items() if count > 1}
    if duplicates and not allow_duplicates:
        raise DuplicateDates(duplicates, rows)
    return rows


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class NASA:
    def __init__(self):
        self.opener = build_opener(NoRedirects())
        self.last_start = time.monotonic()

    def get(self, start, end, *, timeout=20, attempts=2, allow_duplicates=False):
        query = urlencode({"date_from": start.strftime("%y%m%d"), "date_to": end.strftime("%y%m%d"),
                           "per_page": WINDOW, "_fields": FIELDS})
        payload = self.request(f"{API}?{query}", timeout, attempts)
        if not isinstance(payload, list):
            raise ValueError("NASA response is not a list")
        rows = validate([normalize(row) for row in payload], start, end, allow_duplicates=allow_duplicates)
        if allow_duplicates and len(rows) == WINDOW:
            raise ValueError(f"NASA split response for {start} to {end} may be truncated")
        return rows

    def single(self, day):
        url = f"{API}/{day.strftime('%y%m%d')}?{urlencode({'_fields': FIELDS})}"
        payload = self.request(url, 20, 1)
        if isinstance(payload, list) and len(payload) == 1:
            payload = payload[0]
        if not isinstance(payload, dict):
            raise ValueError(f"NASA single-date response for {day} is ambiguous")
        return validate([normalize(payload)], day, day)[0]

    def request(self, url, timeout, attempts):
        request = Request(url, headers={
            "Accept": "application/json", "User-Agent": "AstroGuessr APOD metadata importer",
        })
        for attempt in range(attempts):
            time.sleep(max(0, self.last_start + 1 - time.monotonic()))
            self.last_start = time.monotonic()
            try:
                with self.opener.open(request, timeout=timeout) as reply:
                    body = reply.read(256 * 1024 + 1)
                if len(body) > 256 * 1024:
                    raise ValueError("NASA response exceeds the metadata size limit")
                return json.loads(body)
            except HTTPError as error:
                if error.code == 429:
                    delay = error.headers.get("Retry-After", "not provided")
                    raise ValueError(f"NASA rate limit (HTTP 429); Retry-After: {delay}") from error
                if attempt + 1 == attempts or error.code not in (500, 502, 503, 504):
                    raise
                delay = error.headers.get("Retry-After")
                if delay:
                    try:
                        wait = float(delay)
                    except ValueError:
                        wait = (parsedate_to_datetime(delay) - datetime.now(timezone.utc)).total_seconds()
                    if wait > 60:
                        raise ValueError(f"NASA requests a {wait:.0f}s delay. Stop and resume later.") from error
                    time.sleep(max(2, wait))
                else:
                    time.sleep(5)
            except (URLError, TimeoutError):
                if attempt + 1 == attempts:
                    raise
                time.sleep(5)
        raise RuntimeError("NASA request did not finish")


def identity(row):
    return {"sourceId": row.get("sourceId"), "title": row["title"], "url": row["url"]}


def recover_duplicate(nasa, start, end, original, permit_lookup, anomaly):
    if len(original.counts) != 1 or start == end:
        raise ValueError("Cannot resolve this duplicate pattern in three requests")
    day = next(iter(original.counts))
    midpoint = start + (end - start) // 2
    rows = []
    for lower, upper in ((start, midpoint), (midpoint + ONE_DAY, end)):
        permit_lookup()
        rows.extend(nasa.get(lower, upper, attempts=1, allow_duplicates=True))
    counts = Counter(row["date"] for row in rows)
    anomaly["splitCandidates"] = [identity(row) | {"date": row["date"]}
                                   for row in rows if counts[row["date"]] > 1]
    original_dates = {row["date"] for row in original.rows}
    if {key for key, count in counts.items() if count > 1} != {day} or not original_dates <= counts.keys():
        raise ValueError("NASA's split results conflict with the original window")
    candidates = [identity(row) for row in rows if row["date"] == day]
    original_candidates = [identity(row) for row in original.rows if row["date"] == day]
    if any(candidate["sourceId"] is None for candidate in candidates + original_candidates):
        raise ValueError("NASA's split results lack a source record ID")
    if Counter(map(compact, candidates)) != Counter(map(compact, original_candidates)):
        raise ValueError("NASA's split results do not contain the original duplicate candidates")
    permit_lookup()
    canonical = nasa.single(date.fromisoformat(day))
    selected = identity(canonical)
    anomaly["singleDate"] = selected
    if candidates.count(selected) != 1:
        raise ValueError(f"NASA's single-date response does not identify one source record for {day}")
    alternates = [row for row in candidates if row != selected]
    resolved = [row for row in rows if row["date"] != day] + [canonical]
    return validate(resolved, start, end), {"date": day, "selected": selected, "alternates": alternates}


def run(args, nasa):
    archive = []
    duplicates = []
    requests = 0
    planned = list(windows(args.through))
    budget = args.cache_dir / "duplicate-lookup-budget"

    def permit_lookup():
        attempts = int(budget.read_text()) if budget.exists() else 0
        if attempts >= 30:
            raise ValueError("Duplicate recovery reached the 30-lookup limit")
        write(budget, f"{attempts + 1}\n".encode())

    for start, end in planned:
        cache = args.cache_dir / f"{start}_{end}.json"
        if cache.exists() and not (args.refresh_tail and end == args.through):
            checkpoint = json.loads(cache.read_bytes())
            if checkpoint["version"] != VERSION:
                raise ValueError(f"{cache} has an old importer format; use a fresh cache")
            rows = validate(checkpoint["rows"], start, end)
            if checkpoint.get("sourceDuplicate"):
                duplicates.append(checkpoint["sourceDuplicate"])
        else:
            if args.max_requests is not None and requests >= args.max_requests:
                print(f"Paused after {requests} new requests. Resume with the same --through and cache.")
                return
            audit = None
            try:
                try:
                    rows = nasa.get(start, end)
                except DuplicateDates as duplicate:
                    anomaly = {"start": start.isoformat(), "end": end.isoformat(),
                               "rangeCandidates": [identity(row) | {"date": row["date"]}
                                                   for row in duplicate.rows if row["date"] in duplicate.counts]}
                    try:
                        rows, audit = recover_duplicate(nasa, start, end, duplicate, permit_lookup, anomaly)
                    except (ValueError, KeyError, OSError) as error:
                        write(args.cache_dir / "anomalies" / cache.name, compact(anomaly | {"error": str(error)}))
                        raise
            except (ValueError, KeyError, OSError) as error:
                raise ValueError(f"NASA window {start} through {end}: {error}") from error
            checkpoint = {"version": VERSION, "rows": rows}
            if audit:
                checkpoint["sourceDuplicate"] = audit
                duplicates.append(audit)
                print(f"Resolved duplicate APOD date {audit['date']} using NASA's single-date record", flush=True)
            write(cache, compact(checkpoint))
            requests += 1
            if requests == 1 or requests % 25 == 0:
                print(f"Fetched through {end} ({requests} new windows)", flush=True)
        for row in rows:
            entry = {key: value for key, value in row.items() if key != "sourceId"}
            if "photographer" in entry:
                entry["photographer"] = photographer_name(entry["photographer"])
            archive.append(entry)
    archive.sort(key=lambda row: row["date"], reverse=True)
    indexed = {row["date"] for row in archive}
    urls = Counter(row["url"] for row in archive)
    missing = [day for day in dates(FIRST, args.through) if day not in indexed]
    content = compact({"version": VERSION, "through": args.through.isoformat(), "entries": archive})
    report = {
        "source": API, "firstRequested": FIRST.isoformat(), "through": args.through.isoformat(),
        "validatedWindows": len(planned), "unresolvedRequestWindows": 0,
        "calendarDays": len(indexed) + len(missing), "entries": len(archive),
        "firstIndexed": archive[-1]["date"] if archive else None,
        "lastIndexed": archive[0]["date"] if archive else None,
        "missingDates": missing, "duplicateDates": len(archive) - len(indexed),
        "sourceDuplicateDates": duplicates,
        "duplicatePermalinks": {url: count for url, count in urls.items() if count > 1},
        "metadataCoverage": {key: sum(key in row for row in archive)
                             for key in ("credit", "photographer", "telescopes", "objectTypes")},
        "rights": dict(Counter(row["rights"] for row in archive)),
        "bytes": len(content), "sha256": sha256(content).hexdigest(),
    }
    write(args.output, content)
    write(args.report, (json.dumps(report, ensure_ascii=False, indent=2) + "\n").encode())
    print(f"Indexed {len(archive)} entries; {len(missing)} missing dates; {len(content)} bytes.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--through", required=True, type=date.fromisoformat)
    parser.add_argument("--cache-dir", type=Path, default=ROOT / ".cache/apod-archive-v1")
    parser.add_argument("--output", type=Path, default=ROOT / "public/apod-archive.json")
    parser.add_argument("--report", type=Path, default=ROOT / "science/apod-archive-coverage.json")
    parser.add_argument("--max-requests", type=int)
    parser.add_argument("--refresh-tail", action="store_true", help="replace only the window at --through")
    args = parser.parse_args()
    if not FIRST <= args.through <= datetime.now(timezone.utc).date():
        parser.error("--through must be within the published APOD date range")
    if args.max_requests is not None and args.max_requests < 1:
        parser.error("--max-requests must be positive")
    try:
        run(args, NASA())
    except (ValueError, KeyError, OSError) as error:
        parser.exit(1, f"Import stopped: {error}. Valid checkpoints remain in {args.cache_dir}.\n")


if __name__ == "__main__":
    main()

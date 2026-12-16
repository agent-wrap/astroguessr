import argparse
from datetime import date
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

path = Path(__file__).resolve().parents[1] / "scripts/import-apod-archive.py"
spec = importlib.util.spec_from_file_location("archive", path)
archive = importlib.util.module_from_spec(spec)
spec.loader.exec_module(archive)

NASA = "https://science.nasa.gov/image-article/"


def example(day, **extra):
    return {
        "date": day.isoformat(), "title": "Webb &amp; the Southern Ring Nebula",
        "permalink": f"{NASA}sample-{day}/", "media_type": "image",
        "hdurl": "https://example.com/not-redistributed.jpg", "explanation": "Not redistributed.",
        **extra,
    }


class Source:
    def __init__(self):
        self.requested = []

    def get(self, start, end):
        self.requested.append((start, end))
        return archive.validate([archive.normalize(example(start))], start, end)


class ApodTest(unittest.TestCase):
    def test_metadata_and_rights(self):
        day = date(2022, 7, 14)
        row = archive.normalize(example(day, credit="<b>Photography:</b> A. Observer; Processing: B. Person",
                                        copyright="© A. Observer"))
        self.assertEqual(row, {
            "date": "2022-07-14", "title": "Webb & the Southern Ring Nebula", "url": f"{NASA}sample-2022-07-14/",
            "credit": "Photography: A. Observer; Processing: B. Person", "photographer": "A. Observer",
            "rights": "copyright-notice", "telescopes": ["Webb"], "objectTypes": ["Nebula"],
        })
        agency = archive.normalize(example(day, title="Edwin Hubble and the Hubble Constant",
                                           credit="Image Credit: NASA", copyright="Image Credit: NASA"))
        self.assertEqual(agency["rights"], "unverified")
        self.assertNotIn("telescopes", agency)
        self.assertNotIn("photographer", agency)
        mixed = archive.normalize(example(day, credit="Photographed by A. Observer Copyright: B. Observatory"))
        self.assertEqual(mixed["photographer"], "A. Observer")
        self.assertEqual(mixed["rights"], "copyright-notice")
        with self.assertRaisesRegex(ValueError, "canonical NASA"):
            archive.normalize(example(day, permalink="https://example.com/elsewhere"))

    def test_rejects_pagination_drift_and_duplicates(self):
        day = date(2022, 7, 14)
        row = archive.normalize(example(day))
        with self.assertRaisesRegex(ValueError, "outside"):
            archive.validate([row], date(2022, 7, 15), date(2022, 7, 16))
        with self.assertRaisesRegex(ValueError, "duplicate dates"):
            archive.validate([row, row], day, date(2022, 7, 15))

    def test_split_recovers_last_day_hidden_by_page_limit(self):
        start, end, duplicate = date(2007, 7, 3), date(2007, 7, 27), date(2007, 7, 16)
        original_rows = [archive.normalize(example(date.fromisoformat(day), post_id=i))
                         for i, day in enumerate(archive.dates(start, end), start=1)]
        selected = next(row for row in original_rows if row["date"] == duplicate.isoformat())
        other = archive.normalize(example(duplicate, post_id=99, title="Alternate",
                                          permalink=f"{NASA}alternate/"))
        rows = original_rows[:-1] + [other]
        with self.assertRaises(archive.DuplicateDates) as context:
            archive.validate(rows, start, end)

        class SplitSource:
            def get(self, lower, upper, *, attempts, allow_duplicates):
                self.seen.append((lower, upper, attempts, allow_duplicates))
                return [row for row in original_rows + [other]
                        if lower.isoformat() <= row["date"] <= upper.isoformat()]

            def single(self, day):
                self.seen.append(day)
                return selected

        source = SplitSource()
        source.seen = []
        lookups = []
        result, audit = archive.recover_duplicate(source, start, end, context.exception, lambda: lookups.append(1), {})
        self.assertEqual(len(lookups), 3)
        self.assertEqual(source.seen, [
            (start, date(2007, 7, 15), 1, True), (duplicate, end, 1, True), duplicate,
        ])
        self.assertEqual(sorted(row["date"] for row in result), list(archive.dates(start, end)))
        self.assertEqual(audit["selected"], archive.identity(selected))
        self.assertEqual(audit["alternates"], [archive.identity(other)])

    def test_resume_and_coverage(self):
        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            args = argparse.Namespace(through=date(1995, 7, 13), cache_dir=root / "cache",
                                      output=root / "archive.json", report=root / "report.json",
                                      refresh_tail=False, max_requests=1)
            source = Source()
            archive.run(args, source)
            self.assertFalse(args.output.exists())
            archive.run(args, source)
            self.assertEqual(source.requested, [
                (date(1995, 6, 16), date(1995, 7, 10)), (date(1995, 7, 11), date(1995, 7, 13)),
            ])
            report = json.loads(args.report.read_bytes())
            self.assertEqual(report["entries"], 2)
            self.assertEqual(report["calendarDays"], 28)
            self.assertEqual(len(report["missingDates"]), 26)
            self.assertEqual(report["duplicateDates"], 0)
            before = args.output.read_bytes()
            archive.run(args, source)
            self.assertEqual(len(source.requested), 2)
            self.assertEqual(args.output.read_bytes(), before)

    def test_failed_request_does_not_become_a_missing_date(self):
        class TimeoutSource:
            def get(self, start, end):
                raise TimeoutError("The read operation timed out")

        with tempfile.TemporaryDirectory() as scratch:
            root = Path(scratch)
            args = argparse.Namespace(through=date(1995, 6, 16), cache_dir=root / "cache",
                                      output=root / "archive.json", report=root / "report.json",
                                      refresh_tail=False, max_requests=None)
            with self.assertRaisesRegex(ValueError, "1995-06-16 through 1995-06-16: The read operation timed out"):
                archive.run(args, TimeoutSource())
            self.assertFalse(args.report.exists())
            self.assertFalse(args.output.exists())


if __name__ == "__main__":
    unittest.main()

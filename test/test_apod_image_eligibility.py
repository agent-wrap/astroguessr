import json
from pathlib import Path
import runpy
import tempfile
import unittest

root = Path(__file__).resolve().parents[1]
tools = runpy.run_path(str(root / "scripts/build-apod-images.py"))
generate = tools["generate"]
nasa_asset = tools["nasa_asset"]
permitted = tools["permitted_nasa_credit"]
provider_image = tools["provider_image"]
official = "https://science.nasa.gov/image-article/apod-test/"
asset = "https://assets.science.nasa.gov/content/dam/science/cds/apod/apod/1998/june/example.jpg"


class GalleryImageTests(unittest.TestCase):
    def test_requires_affirmative_credit(self):
        for credit in ["NASA", "NASA / GSFC", "Apollo 17 Crew, NASA", "Voyager Project , NASA",
                       "NASA , Artemis 1", "STS-35 Crew, NASA", "The Viking Project, NASA"]:
            with self.subTest(credit=credit):
                entry = {"credit": credit, "rights": "unverified"}
                record = {"credit": f"<b>Image Credit:</b> {credit}", "copyright": f"Image Credit: {credit}"}
                self.assertTrue(permitted(entry, record))
                self.assertFalse(permitted(entry, {**record, "copyright": f"Copyright: {credit}"}))
        for credit in ["", "Photographer, NASA", "Mars Mission, NASA/JPL/University", "Apollo 17, NASA (processed by Jane)"]:
            self.assertFalse(permitted({"credit": credit, "rights": "unverified"}, {"credit": credit}))

    def test_rejects_placeholders_and_bounds_approved_urls(self):
        self.assertEqual(nasa_asset(asset), "https://assets.science.nasa.gov/dynamicimage/assets/science/cds/apod/apod/1998/june/example.jpg?w=2048&h=2048&fit=clip")
        for value in [asset.replace("https:", "http:"), asset.replace("nasa.gov", "nasa.gov.example"),
                      asset.replace("cds/apod/apod/1998/june/example.jpg", "astro/news-thumbnail.png"),
                      asset.replace(".jpg", ".tif")]:
            self.assertIsNone(nasa_asset(value))

    def test_audits_every_row_and_keeps_evidence(self):
        row = {"date": "1998-06-01", "url": official, "credit": "NASA", "rights": "unverified"}
        entries = [row, {**row, "date": "1998-06-02"}]
        with tempfile.TemporaryDirectory() as scratch:
            cache = Path(scratch)
            (cache / "1998-06-01.json").write_text(json.dumps({
                "date": row["date"], "post_id": 1, "permalink": official, "media_type": "image",
                "credit": "Image Credit: NASA", "hdurl": asset,
            }))
            images, report = generate(entries, cache, {})
            self.assertEqual(set(images), {row["date"]})
            self.assertEqual(report["counts"], {"NASA-credit": 1, "metadata-not-fetched": 1})
            self.assertEqual(report["proof"][row["date"]]["apodAsset"], asset)

    def test_photojournal_matches_pinned_asset_and_keeps_release_credit(self):
        candidate = {"release": "https://science.nasa.gov/photojournal/titan-in-false-color/",
                     "pia": "PIA06139", "asset": "titan_cassini_PIA06139.jpg", "credit": "NASA/JPL/Space Science Institute",
                     "match": "APOD links to this accession for the same composite."}
        raw = {"hdurl": asset.replace("example.jpg", candidate["asset"]), "copyright": "Image Credit: NASA"}
        image_url, label, policy = provider_image(candidate, raw)
        self.assertIn("/pia06/pia06139/PIA06139.jpg?", image_url)
        self.assertEqual(label, "NASA media usage")
        self.assertEqual(policy, tools["NASA_TERMS"])
        self.assertIsNone(provider_image(candidate, {**raw, "copyright": "Copyright: an outside owner"}))
        self.assertIsNone(provider_image(candidate, {**raw, "hdurl": asset}))
        self.assertIsNone(provider_image({**candidate, "pia": "PIA00131"}, raw))

    def test_repeats_require_matching_reviewed_media_title_and_credit(self):
        candidate = {"release": "https://science.nasa.gov/photojournal/titan-in-false-color/",
                     "pia": "PIA06139", "asset": "PIA06139.jpg", "credit": "NASA/JPL/Space Science Institute",
                     "match": "APOD links to this accession for the same composite."}
        rows = [
            ("Titan mosaic", "NASA/JPL", candidate["asset"]),
            ("Titan mosaic", "NASA / JPL", candidate["asset"]),
            ("Another title", "NASA/JPL", candidate["asset"]),
            ("Titan mosaic", "Another owner", candidate["asset"]),
            ("Titan mosaic", "NASA/JPL", "Other.jpg"),
        ]
        with tempfile.TemporaryDirectory() as scratch:
            cache = Path(scratch)
            entries = []
            for i, (title, credit, name) in enumerate(rows, 1):
                day = f"1998-06-0{i}"
                entries.append({"date": day, "url": official, "credit": credit, "rights": "unverified", "title": title})
                (cache / f"{day}.json").write_text(json.dumps({
                    "date": day, "post_id": i, "permalink": official, "media_type": "image", "credit": credit,
                    "hdurl": asset.replace("example.jpg", name),
                }))
            images, report = generate(entries, cache, {"1998-06-01": candidate})
            self.assertEqual(set(images), {"1998-06-01", "1998-06-02"})
            self.assertEqual(report["proof"]["1998-06-02"]["repeatOfReviewedDate"], "1998-06-01")

    def test_reports_why_external_only_dates_stay_external(self):
        inputs = [
            ("copyright-notice", "Copyright: Example", asset, "image", "explicit-copyright-notice"),
            ("copyright-notice", "Unclear claimant", asset, "image", "separate-rights-claim"),
            ("unverified", "Image Credit: Example", asset, "image", "no-confirmed-rights-or-release"),
            ("unverified", "Image Credit: NASA", asset.replace("example.jpg", "news-thumbnail.png"), "image",
             "missing-or-placeholder-asset"),
            ("unverified", "Image Credit: NASA", asset, "video", "not-still-image"),
        ]
        with tempfile.TemporaryDirectory() as scratch:
            cache = Path(scratch)
            entries = []
            for i, (rights, credit, media, kind, _) in enumerate(inputs, 1):
                day = f"1998-06-0{i}"
                entries.append({"date": day, "url": official, "credit": credit.split(": ")[-1], "rights": rights})
                (cache / f"{day}.json").write_text(json.dumps({
                    "date": day, "post_id": i, "permalink": official, "media_type": kind, "credit": credit, "hdurl": media,
                }))
            images, report = generate(entries, cache, {})
            self.assertEqual(images, {})
            self.assertEqual(report["mediaMetadataDates"], len(inputs))
            self.assertEqual(report["counts"], {reason: 1 for *_, reason in inputs})


if __name__ == "__main__":
    unittest.main()

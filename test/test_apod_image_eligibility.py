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
official = "https://science.nasa.gov/image-article/apod-test/"
asset = "https://assets.science.nasa.gov/content/dam/science/cds/apod/apod/1998/june/example.jpg"


class GalleryImageTests(unittest.TestCase):
    def test_requires_affirmative_credit(self):
        for credit in ["NASA", "NASA / GSFC", "Apollo 17 Crew, NASA", "Voyager Project , NASA"]:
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


if __name__ == "__main__":
    unittest.main()

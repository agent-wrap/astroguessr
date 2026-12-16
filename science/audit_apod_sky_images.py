"""Compare cached APOD previews with official release previews, without network access."""

import argparse
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from urllib.parse import urlsplit

import numpy as np
from PIL import Image, ImageFilter

from build_apod_sky_matches import ROOT, gallery_releases, read


# Candidates come from the full title/credit index and the named release IDs.
CANDIDATES = {
    "heic0515a": ("b1b810dfa3d1", "2005-12-02 2008-02-17 2009-10-25 2011-12-25 2015-08-16 2018-09-09 2020-09-06 2023-01-15"),
    "weic2330a": ("d0f4c5b788ef", "2023-12-14 2025-01-17 2026-02-06"),
    "heic0506a": ("feff3d9ab322", "2005-04-28 2006-11-11 2008-01-05"),
    "heic1501a": ("f2e6bb924a13", "2015-01-07"),
    "heic1509a": ("60889484d1ae", "2015-04-25"),
    "heic1608a": ("703095ee9c26", "2016-04-22"),
    "weic2207b": ("5738dca561d4", "2022-07-14"),
    "weic2212a": ("79b8e5f5f4c6", "2022-09-07"),
    "weic2216a": ("087d11dda9a8", "2022-10-20"),
    "heic0817a": ("5588ea1403ba", "2008-08-22 2023-01-26"),
    "weic2205a": ("4c3c6aa26233", "2022-09-05"),
    "weic2326a": ("9ed9d03ccd61", "2023-11-09"),
    "64405c0691d6": ("64405c0691d6", "2026-12-08"),
    "heic0506b": ("e4ac689daa0d", "2005-04-25 2007-12-09 2011-08-21 2013-09-29 2018-12-02 2022-09-25"),
    "galactic-center": ("roman:galactic-center", "2026-12-10"),
}
JPEG_512 = {"2005-04-25", "2007-12-09", "2008-08-22", "2011-08-21", "2011-12-25",
            "2013-09-29", "2018-12-02", "2022-09-05", "2022-09-25", "2023-11-09",
            "2026-12-08", "2026-12-10"}


def preview_url(hd, day):
    query = ("w=384&fit=clip&fmt=jpeg" if day == "2022-10-20" else
             "w=512&fit=clip&fmt=jpeg" if day in JPEG_512 else "w=640&fit=clip")
    return f"https://{hd.hostname}/dynamicimage/assets{hd.path.removeprefix('/content/dam')}?{query}"


def correlation(a, b):
    return float(np.corrcoef(a.ravel(), b.ravel())[0, 1])


def raster(path):
    with Image.open(path) as image:
        if image.getexif().get(274, 1) != 1:
            raise ValueError(f"Orientation must be reviewed separately: {path.name}")
        return image.convert("RGB")


def compare(release, apod):
    aspect_error = abs((apod.width * release.height) / (apod.height * release.width) - 1)
    a, b = [image.resize((256, 256), Image.Resampling.LANCZOS) for image in (release, apod)]
    aa, bb = np.asarray(a, dtype=float), np.asarray(b, dtype=float)
    rgb = correlation(aa, bb)

    def detail(image):
        gray = image.convert("L")
        return np.asarray(gray, dtype=float) - np.asarray(gray.filter(ImageFilter.GaussianBlur(2)), dtype=float)

    da, db = detail(a), detail(b)
    blocks = [correlation(da[y:y + 128, x:x + 128], db[y:y + 128, x:x + 128])
              for y in (0, 128) for x in (0, 128)]
    minimum = min(blocks) if all(np.isfinite(blocks)) else 0
    # Accept only the full frame at the same orientation, apart from resize rounding.
    accepted = aspect_error <= .003 and rgb >= .98 and minimum >= .95
    return accepted, {
        "aspectError": round(aspect_error, 6),
        "rgbCorrelation": round(rgb, 6) if np.isfinite(rgb) else None,
        "minimumDetailCorrelation": round(minimum, 6),
    }


def audit(metadata, preview_paths):
    releases = gallery_releases()
    result = {"matches": [], "excluded": []}
    for asset, (ident, dates) in CANDIDATES.items():
        if ident.startswith("roman:"):
            gallery_id = ident
            release_path = ROOT / f"public/mosaics/{asset}-gallery.webp"
        else:
            gallery_id = f"catalog:{ident}"
            release_path = next((path / f"{asset}.jpg" for path in preview_paths if (path / f"{asset}.jpg").is_file()),
                                ROOT / f"public/frames/{asset}.webp")
        release = raster(release_path)
        for day in dates.split():
            row = json.loads((metadata / f"{day}.json").read_text())
            hd = urlsplit(row["hdurl"])
            if row["date"] != day or row["media_type"] != "image" or hd.hostname != "assets.science.nasa.gov":
                raise ValueError(f"Invalid cached NASA image metadata for {day}")
            preview_path = next(path / f"{day}.jpg" for path in preview_paths if (path / f"{day}.jpg").is_file())
            preview = raster(preview_path)
            accepted, measurements = compare(release, preview)
            release_url = releases[gallery_id]["releaseUrl"]
            source_host = urlsplit(release_url).hostname
            release_preview = (f"https://cdn.{source_host}/archives/images/screen/{asset}.jpg"
                               if source_host in ("esawebb.org", "esahubble.org") else
                               str(release_path.relative_to(ROOT)))
            rights = (f"https://{source_host}/copyright/"
                      if source_host in ("esawebb.org", "esahubble.org") else
                      "https://www.nasa.gov/nasa-brand-center/images-and-media/")
            out = {
                "date": day, "galleryId": gallery_id, "article": row["permalink"],
                "release": release_url, "apodMediaUrl": row["hdurl"],
                "apodPreviewUrl": preview_url(hd, day),
                "releasePreview": release_preview, "releaseRights": rights,
                "releasePreviewSha256": sha256(release_path.read_bytes()).hexdigest(),
                "apodPreviewSha256": sha256(preview_path.read_bytes()).hexdigest(),
                "releaseSize": release.size, "apodPreviewSize": preview.size,
                "evidence": measurements,
            }
            if not accepted:
                out["excludedBecause"] = "The full-frame identity check did not pass."
            result["excluded" if "excludedBecause" in out else "matches"].append(out)
    for rows in result.values():
        rows.sort(key=lambda row: row["date"])
    archive = read("public/apod-archive.json")
    titles = Counter(" ".join(row["title"].casefold().split()) for row in archive["entries"])
    result["indexedDates"] = len(archive["entries"])
    result["repeatedTitleGroups"] = sum(count > 1 for count in titles.values())
    result["datesInRepeatedTitleGroups"] = sum(count for count in titles.values() if count > 1)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("metadata", type=Path)
    parser.add_argument("previews", nargs="+", type=Path)
    args = parser.parse_args()
    result = audit(args.metadata, args.previews)
    (ROOT / "science/apod-sky-match-proof.json").write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(f"Compared {len(result['matches']) + len(result['excluded'])} candidate dates; "
          f"{len(result['matches'])} passed identity and have verified overlays.")


if __name__ == "__main__":
    main()

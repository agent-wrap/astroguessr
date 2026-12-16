# NASA APOD archive in Gallery

Open **Gallery**, then select **NASA APOD** in Browse. Browse downloads the local
metadata index once, on demand. Search by title and APOD date, or open **More filters**
to search by telescope, object type, photographer or credit. Date accepts
`YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Results show the newest entries first.

Each row links to its [official NASA Science](https://science.nasa.gov/apod/archive/)
entry. **View image** opens an approved release. **View on sky** opens a
verified Gallery observation, not a flight. An external-only row has only the
NASA link. **View image only** and **View on sky only** filter the same list.
The buttons show totals for the full archive. They count dates, not distinct images.

The image viewer requests the image only after you open it. Use the zoom
buttons, the scroll wheel, or pinch to zoom. Drag or press the arrow keys to
pan. Select **Fit** to reset the view. Select **Back to results** or press
Escape to return to the same results. These actions leave the Gallery address
and browser history unchanged.

Only the verified sky match index can add a sky action. If the sky index is
unavailable, independently approved flat images and NASA links remain available.
The APOD credit does not replace the credit or license for the image release.

## Refresh the local index

Run from the repository root with Python 3:

```sh
python3 scripts/import-apod-archive.py --through YYYY-MM-DD
```

Choose an inclusive publication date. The importer starts at June 16, 1995.
It uses the public [NASA APOD API](https://science.nasa.gov/wp-json/wp/v2/apod-basic),
listed in the [NASA Science REST index](https://science.nasa.gov/wp-json/wp/v2/).
The old [archive index](https://apod.nasa.gov/apod/archivepix.html) redirects to
NASA Science. The importer does not need credentials or any of the media URLs.

NASA currently limits results to 25 per response. The importer requests at most
25 calendar dates per window and starts at most one request per second. It checks
each window for duplicate dates and dates that fall outside the window. It uses an
atomic checkpoint in `.cache/apod-archive-v1/` after each valid window.

- If the import stops, run the same command again. The importer reuses each valid checkpoint.
- Use `--max-requests N` to stop after a fixed number of new windows.
- Use `--refresh-tail` to replace the last window if NASA publishes or corrects
  an entry after the first fetch. Use a new cache directory to refresh all windows.
- If NASA denies access, returns a rate limit, or a request fails twice, the importer stops. It does
  not turn the failed window into an empty window or replace the shipped index.
- If NASA returns a duplicate date, the importer checks two shorter ranges
  and uses the single-date endpoint to identify one record. It records the
  alternate records in the report. A conflict stops the import and writes an
  anomaly to the cache. The importer permits up to 30 extra duplicate lookups
  per cache, across runs. Review the causes before you start a new cache.

The importer writes `public/apod-archive.json` and
`science/apod-archive-coverage.json` only after it validates all windows. The
report includes the date range, gaps in NASA's response, duplicate permalinks,
metadata coverage, and file size and hash. A gap is a calendar date with no
returned entry, not a failed request or a claim that NASA never published it.

## Metadata limits

- The API provides the APOD publication date, title, article URL and credit. The
  index does not retain explanations, media URLs or thumbnails.
- The API does not supply structured telescope or object type fields. The index
  tags known telescope names in the title or credit, and object terms in the
  title. These are search aids, not a complete classification or verification
  that the telescope captured the image. A verified observation can also
  match its catalog telescope.
- The photographer field requires an explicit photography attribution in the
  credit. The photographer or credit filter can also find names in the original
  APOD credit without presenting them as photographers.
- Missing copyright does not grant permission. The image manifest requires
  affirmative evidence: a strict NASA agency or mission attribution without
  a separate claimant, or a match to an official release with reuse terms.

## Refresh the image eligibility report

```sh
python3 scripts/cache-apod-media.py --all --max-requests 500 --plan
python3 scripts/cache-apod-media.py --all --max-requests 500
python3 scripts/build-apod-images.py
```

The metadata cache contains no images. It compares dates with the indexed APOD
dates and uses the archive audit to resolve the known source duplicate. It
stops on a rate limit, failed request, or unexpected date. The image build
works offline and records its decision counts and evidence in
`science/apod-image-coverage.json`.

The [APOD permission policy](https://science.nasa.gov/apod/apod-about/) explains
what its image credits mean. The strict NASA rule checks the actual credit
and rights fields, not the NASA host or an empty copyright line. It excludes
unattributed images, agency names beside a separate contributor, unsupported
media, and generic placeholder assets. Matched ESA releases use the exact
screen JPEG and credit from their official release pages. Verified Photojournal
matches use the original release and its full credit. The official release can
show the full frame when APOD published a crop. An accession number alone does
not grant permission. Check the release and exclude separate copyright claims.
The build can reuse a reviewed release for an APOD repeat when the asset name,
title, and credit all match.
The image viewer keeps the source and license visible. It sends no referrer on
remote requests.

## Focused checks

```sh
python3 test/test_apod_archive_import.py
python3 test/test_apod_image_eligibility.py
node_modules/.bin/tsx --test test/apod-archive.test.ts test/apod-sky-matches.test.ts
```

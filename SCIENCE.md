# AstroGuessr science and build notes

See the [README](README.md) for setup and preview under `/astroguessr/`.

## Credits

Thank you to the scientists, engineers, and archive teams who calibrate
observations, publish the data and metadata, and maintain the tools that
make them usable. Both the clues and the sky you search depend on that work.

- **Observations.** [Hubble](https://science.nasa.gov/mission/hubble/) (NASA/ESA),
  [James Webb](https://science.nasa.gov/mission/webb/) (NASA/ESA/CSA),
  [Nancy Grace Roman](https://science.nasa.gov/mission/roman-space-telescope/)
  (NASA), [Spitzer](https://science.nasa.gov/mission/spitzer/) (NASA/JPL-Caltech,
  including the [SINGS team](https://irsa.ipac.caltech.edu/data/SPITZER/SINGS/galaxies/)),
  and [Euclid](https://www.cosmos.esa.int/web/euclid) (ESA and the Euclid
  Consortium). Thanks to [STScI's MAST](https://archive.stsci.edu/) and
  [NASA/IPAC's Infrared Science Archive](https://irsa.ipac.caltech.edu/)
  for access to calibrated and survey products. Each reveal has its own
  image, credit, and distance sources.
- **Sky atlas.** [CDS Strasbourg](https://cds.unistra.fr/) develops
  [Aladin Lite](https://aladin.cds.unistra.fr/AladinLite/), serves
  [HiPS survey layers](https://alasky.cds.unistra.fr/), and maintains
  [SIMBAD](https://simbad.cfa.harvard.edu/simbad/). The default optical layer
  is [DSS2 from STScI/NASA](https://archive.stsci.edu/dss/), with color HiPS
  by CDS. All ten layers are credited below; each provider's terms apply.
- **Catalogs and astrometry.** [ESA's Gaia team and DPAC](https://www.cosmos.esa.int/web/gaia/dr3),
  [Astrometry.net](https://astrometry.net/), and [Astropy](https://www.astropy.org/)
  make position checks possible. Sky labels use David Nash's
  [HYG Stellar Database](https://www.astronexus.com/projects/hyg), the
  [Stellarium Modern sky culture](https://github.com/stellarium/stellarium/blob/v25.4/skycultures/modern/description.md),
  and Mattia Verga and contributors' [OpenNGC](https://github.com/mattiaverga/OpenNGC).
  See the [CC BY-SA 4.0 data notice](public/sky-credits.txt) for versions,
  modifications, and distance references.
- **Interface.** [Effect UI contributors](https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a),
  [EVA-UI Modern](https://www.ff.bio/ui/evangelion?theme=modern), and
  [Geist and Geist Mono via Fontsource](https://fontsource.org/fonts/geist).
  Vendored licenses: [Effect UI](vendor/effect-ui/LICENSE) and
  [EVA-UI Modern](vendor/eva-modern/LICENSE).
- **Launch artwork.** Webb's [Cosmic Cliffs](https://esawebb.org/images/weic2205a/),
  NASA, ESA, CSA, and STScI. [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/);
  resized, cropped, and shaded.
- **Music.** [“Hymn To The Dawn” by Scott Buckley](https://www.scottbuckley.com.au/library/hymn-to-the-dawn/),
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); excerpted,
  crossfaded, and reduced in volume. See the [full music notice](public/music-credits.txt).

AstroGuessr is independent and is not endorsed by the credited agencies.

## Sky survey credits and terms

| Atlas layer | Data and tile credits |
| --- | --- |
| DSS2 color | [STScI/NASA Digitized Sky Survey](https://archive.stsci.edu/dss/); color HiPS by CDS. See [MAST's DSS data-use policy and plate copyright holders](https://archive.stsci.edu/publishing/data-use#section-95dab389-f4b4-4a52-8985-dcbfb908d8f2). STScI lists CC BY-NC-SA 4.0 for use of these data and derived products and notes that color DSS retains the plate rights. That license does not allow for-profit use. |
| PanSTARRS irg | [Pan-STARRS1](https://outerspace.stsci.edu/display/PANSTARRS); HiPS by CDS. |
| SDSS9 color (CDS) | [Sloan Digital Sky Survey DR9](https://www.sdss3.org/dr9/); g/r/i color composite and HiPS by CDS. See the [official SDSS-III acknowledgement](https://www.sdss3.org/collaboration/boiler-plate.php) and the DR9 terms: commercial use requires explicit approval from the Astrophysical Research Consortium (ARC). |
| 2MASS color | [Two Micron All Sky Survey (2MASS)](https://irsa.ipac.caltech.edu/Missions/2mass.html), a University of Massachusetts and IPAC/Caltech project funded by NASA and NSF; HiPS by CDS. |
| AllWISE color | [NASA/IPAC AllWISE](https://irsa.ipac.caltech.edu/Missions/wise.html); HiPS by CDS. |
| Fermi color | [Fermi](https://fermi.gsfc.nasa.gov/) and [NASA HEASARC SkyView](https://skyview.gsfc.nasa.gov/); HiPS by CDS. |
| eROSITA DR1 RGB | [eROSITA DR1](https://erosita.mpe.mpg.de/dr1/), MPE and the German eROSITA consortium. |
| Chandra color | [NASA/CXC/SAO Chandra Data Archive](https://cxc.cfa.harvard.edu/cda/cda_moc.html); HiPS mirrored by CDS. |
| XMM EPIC RGB | [ESA XMM-Newton Science Archive](https://www.cosmos.esa.int/web/esdc/esasky-skies#XMM). |
| GALEX GR6 AIS | [NASA GALEX / MAST](https://archive.stsci.edu/missions-and-data/galex); HiPS by CDS. |

## Science build

The generated WebP images in two sizes, IAU boundary table, audit evidence and round catalog
are checked in, so a web build does not depend on the archive services. The
prebuild checks the independent target position and rejects WebP metadata chunks.
The answers are intentionally not private: a static site delivers the
catalog to the browser. Frame names, embedded image metadata, and pre-reveal
accessible names do not disclose the target.

For a data refresh use Python 3.12, `solve-field`, `build-astrometry-index` and
`exiftool` (Ubuntu packages: `astrometry.net`, `libimage-exiftool-perl`).

```sh
python3 -m venv .venv
.venv/bin/pip install -r science/requirements.txt
.venv/bin/python science/boundaries.py
.venv/bin/python science/build.py
.venv/bin/python science/oracle.py
```

`science/sources.py` specifies release images, calibrated MAST products,
catalog identifiers and distance citations. The science build downloads FITS
headers with HTTP ranges instead of pulling multi-gigabyte pixel arrays. Webb
and Hubble release crops use their release AVM geometry checked for spatial
overlap with the corresponding calibrated FITS WCS and registered Gaia stars.
Release mosaics and archive exposures do not generally have identical pixel
dimensions or footprints.

Roman's smaller solvable release fields use astrometry.net with locally built
Gaia DR3 indexes. The crowded mosaics use AVM to initialize distributed small
Gaia DR3 queries. Compact image peaks determine the final transform; the
recorded residual uses held-out matches rather than the fit's own inputs.
The contact sheet includes sample-cone close-ups and median and 90th-percentile
holdout residuals. These are checks of the joint mosaic fit, not independently
solved crops.
The Beta Carinae release does not show a normal star field: its pointing is the
SIMBAD Hipparcos position propagated to the final observing date, and its
footprint is the nominal Band 1 coronagraph search region.

### Gallery image detail

The APOD starter set uses two official release rasters under CC BY 4.0, not
copies from the APOD site. `science/build_apod.py` pins each JPEG and checks
its native AVM against the resized image at the center and four corners.
Independent SIMBAD positions must be inside the frame. Gaia DR3 star matches
must beat translated controls by at least 50%. See `science/apod-proof.json`.
To regenerate the set, run `.venv/bin/python science/build_apod.py .cache/apod`.
The Gallery and revealed observations link to the dated APOD and original release.

### APOD matches in Gallery

`public/apod-sky-matches.json` maps NASA APOD dates to registered Gallery IDs.
The public map attributes the licensed release, not the copy on the APOD page.
Repeat dates can point to the same Gallery image. The extra registered release
images are only in Gallery, not in regular flight pools or Daily.

`science/apod-sky-match-proof.json` records the comparison previews, hashes,
and results. The audit uses the complete local title and credit index to
identify candidates. Titles and repeated filenames alone do not prove image
identity. The comparison requires the same full-frame aspect ratio, at least
0.98 RGB correlation, and at least 0.95 detail correlation in every quadrant.
It does not accept a crop, reflection, composite panel, or rotation merely
because it shows the same object.

Run the following commands with local caches. Keep the NASA API metadata as
`YYYY-MM-DD.json`, and name the small image previews `YYYY-MM-DD.jpg` or
`RELEASE-ID.jpg`, as applicable. The commands do not fetch NASA image previews.
Use the cited preview URLs and verify hashes if a cached file is missing.

```sh
.venv/bin/python science/build_apod_sky_observations.py .cache/apod-sky-previews
.venv/bin/python science/audit_apod_sky_images.py .cache/apod-media .cache/apod-sky-previews
python3 science/build_apod_sky_matches.py
python3 science/build_apod_sky_matches.py --check
```

The first command reuses the SIMBAD and Gaia DR3 caches. The Pillars and
Eagle spire fits reserve one quarter of the Gaia catalog as a separate
holdout. Those stars must match image peaks and beat the shifted controls.
See `science/apod-sky-observation-proof.json`.

Use `science/find_apod_release_candidates.py PROVIDER_CACHE NASA_CACHE` to
find more dates to review. It joins the local APOD index to cached JSON
feeds from [ESA/Hubble](https://esahubble.org/images/json/),
[ESA/Webb](https://esawebb.org/images/json/), and [ESO](https://www.eso.org/public/images/json/).
Its results are candidate pairs, not licenses or registration proofs.
The default provider feeds contain curated records, not the full archives.

The Daily APOD challenge uses the checked-in schedule in `src/daily-apod.ts`.
Keep active and past schedule periods unchanged. Add a period with a future UTC
activation date to change the rotation. Pin a verified observation to its actual
APOD date in that period when it is available before activation. Do not use the
general archive index as a playable pool. If new clues change regular flight
pools, preserve the prior version's eligibility so its seeded rounds still open.

Gallery registration uses the same verified footprint and pixel mapping at
every zoom. The local detail pyramid for 15 catalog images contains 2,852
WebP tiles (154,080,858 bytes total). The top level preserves the pinned
source image dimensions or the verified Euclid crop dimensions, encoded at
WebP quality 96, not losslessly. The app requests visible tiles on demand
instead of loading the pyramid. The other four catalog images use the best
bundled frame. The Original viewer can show more detail for the Hubble
Pillars. The new Gallery overlay does not change that image's flight geometry.

Roman registered views use the bundled local mosaics and their tile pyramids
with the same WCS in Gallery, Reveal and saved Review. The image-only Original
viewer can request the official STScI deep-zoom layers directly, up to
52,205 × 31,171 for the Large Magellanic Cloud and 97,501 × 107,819 for
the Galactic Center. Those remote images are not used as registered sky
textures. If the source fails to load, the initial local preview stays visible.

The generator writes proof to `.cache/contact-sheet.png`: the left side shows
Gaia DR3 stars at their projected image coordinates, and the right side shows
the same footprint on the DSS2 color survey. Image credits, wavelength
assignments and license information are in each reveal. This is an independent
game, not an agency product or endorsement.

The user interface is built on the pinned, unmodified Effect UI runtime in
[`vendor/effect-ui`](vendor/effect-ui/UPSTREAM.md) using the
[EVA-UI Modern primitives](vendor/eva-modern/UPSTREAM.md). Sky navigation uses
[Aladin Lite](https://aladin.cds.unistra.fr/AladinLite/) and
[DSS2](https://alasky.cds.unistra.fr/DSS/DSSColor) from CDS.

The production build runs strict TypeScript, ESLint and the science catalog
gate. TypeScript generates declarations from the pinned upstream source in
`.cache/effect-ui/` before checking the application. The app's lint rules ban
type assertions, non-null assertions, explicit `any`, ternaries and inline
lint configuration; the unmodified dependency is outside that lint boundary.

The production build runs strict TypeScript, ESLint and the science catalog gate. See [Survey admission](SURVEYS.md) for layer sampling, coverage checks and registration requirements.

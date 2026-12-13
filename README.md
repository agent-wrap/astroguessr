# AstraGuessr

An open-ended flight through real telescope observations. For each
observation, mark the photographed direction and confirm an estimated range.
The reveal connects your pin to the target along a great circle, shows the angle
between them, and records the separate direction and range scores.

Use Node.js 22.19 or newer to run the tools below.

```sh
npm ci
npm test
npm run lint
npm run typecheck
npm run build
npm run preview
```

Open `http://localhost:4173/astraguessr/`. The game is local solo only; no game
server or API key is required. To host it, serve `dist/` under `/astraguessr/`.
Aladin Lite still fetches sky imagery from public survey providers.

When changing the interface, follow [the AstraGuessr design system](DESIGN.md).

Launch artwork: [Cosmic Cliffs](https://esawebb.org/images/weic2205a/) from
Webb, credited to NASA, ESA, CSA, and STScI (CC BY 4.0; resized, cropped, and shaded).

## Controls

- Choose **Easy**, **Medium**, **Hard**, **Hardcore**, or **Singularity**, select one or more
  telescope sources (all are selected initially), then select **Start**.
  Easy and Medium require only a sky pin and score up to 5,000 points. Hard,
  Hardcore, and Singularity also require a distance estimate and score up to
  10,000 points. Easy is the default. Each search ring fits the full observed
  footprint; Singularity has no ring. The rings never restrict navigation.
  After a reveal, choose **Next observation** or **Finish flight**.
- Open **ASTRADEX** from launch or the flight report to review completed
  attempts. It stays in this browser, includes repeats, and can sort by date
  or sky accuracy and group by the target's constellation. If browser storage
  is unavailable, only the current session retains new attempts.
- Each exposure opens in **Observation**, fitted to show the whole image
  without distortion. Use **+** and **−**, pinch, or scroll to zoom.
  Drag to pan, **Fill** to fill the view, or **Fit** to reset it.
  The **Source** link opens the original image release, which can name the target.
- Select **Guess**, click the bottom-right preview, or press `V` to swap
  between the full-screen views without resetting either camera. Use the
  separate expand button to resize the preview without swapping.
- In the sky atlas, drag to pan and scroll or pinch to zoom. Use `Shift` +
  drag or the roll controls to rotate around the line of sight. **N** resets north.
  Hold any steer, roll, or zoom button for continuous motion.
  **Surveys** lists the base first (DSS2 by default); lower rows draw on top.
  Toggle a survey directly, blend it with its opacity slider, reorder enabled
  layers by drag or arrow buttons, or solo one to compare. Partial surveys
  may be blank in parts of the sky.
  A temporary DSS2 background fills in when no active full-sky survey is
  configured without changing your survey selections. The sky status shows
  the fallback without moving the rows; retry from the DSS2 row if it fails.
  Large stacks can use substantial memory, so stacks with more than four active surveys reopen
  with only DSS2 enabled. Use **Overlays** to control the grid, stars,
  constellations, galaxies and [SIMBAD from CDS](https://simbad.cds.unistra.fr/simbad/)
  independently. SIMBAD is off by default. Close any of these panels with
  **×**, a tap outside it, or `Escape`. **Projection** controls how the sky
  is mapped, independently of the surveys. A narrower projection can limit
  the field of view without changing your pin coordinates.
- With the sky atlas focused, use arrows to steer (`Shift` + arrow for fine
  movement), `+` / `−` to zoom, `Q` / `E` to roll, and `0` to reset north.
  Click or tap the sky without dragging to pin that point. **Pin center**
  (or `Enter` or `Space` with the atlas focused) pins the center. Lock
  Coordinates shows the pinned RA and Dec separately from live coordinates.
- **Field** zooms toward the observation's angular scale, up to the survey's
  useful detail limit, without revealing its location. DSS is an optical survey;
  colors and fine detail can differ from the observation.
- In Hard and above, estimate the target's distance from Earth in light-years. Equal moves on
  the slider multiply the distance; use **Scale & examples** or pick a range
  landmark. Moving the slider or choosing a landmark sets the estimate immediately.
  Select **Use preview** to accept the starting distance without moving the
  slider. **Lock Coordinates** always needs a sky pin and also checks the
  distance estimate on those tiers.
  The result compares the pinned and target
  coordinates, distances, errors and points in both views.
- **Hints** gives up to two optional clues. The guide opens on the
  first visit and points to the **Guess** preview. Use **Previous** and
  **Next** to move between steps, **Finish** to end the guide, or **Skip tour**
  or `Escape` to leave it at any point. Select **Tutorial** to replay it. The guide walks
  through Projection, Overlays, and Surveys with optional actions on the live
  controls. Easy and Medium skip the distance step.
- **Ambient music** is optional and off by default. The player remembers
  your choice and starts only after a click or tap. The flight HUD's music
  button can mute it, and the selector links to the music credit.

Direction earns 5,000 points inside the
footprint and decays with great-circle separation outside it. Distance earns
up to an additional 5,000 points on Hard and above, based on absolute log-ratio error. For redshift-based
distances the catalog uses the Planck18 comoving convention; the cosmic
microwave background tick follows that convention.

## Roman mosaic clues

Selecting Roman includes both original release observations and close-ups
sampled from the published Large Magellanic Cloud and Galactic Center mosaics.
Only the current clue's overview and needed detail tiles are downloaded.
The crop is projected to its real sky coordinates using the release astrometry.
Pin it in Aladin just like any other observation. The range refers to the
parent galaxy or region, not a distance measured for the crop or its stars.
See the reveal for the image and distance citations.

## Local data

Local scores and preferences belong to the browser profile and site address
you play on. The former online server and shared leaderboard are no longer
used. Existing SQLite files, including `.cache/astraguessr.sqlite`, are not
deleted or imported by the game.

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

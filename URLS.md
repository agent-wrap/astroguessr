# AstroGuessr URLs and browser history

The production site is [astroguessr.com](https://astroguessr.com/). AstroGuessr uses fragment routes, such as `/#/explore`. The static host serves the same page for every fragment and needs no route rewrites. The same build works at a site root or under a directory with a trailing slash.

ASTRODEX and flight checkpoints use browser storage specific to each origin. Data saved on `agent-wrap.github.io` stays on that origin. It does not transfer to `astroguessr.com`, even when a redirect preserves the fragment.

## Routes

| Fragment | State and portability |
| --- | --- |
| `#/` | Launch. An empty fragment also opens Launch. The URL does not include launch settings or auto-start a flight. |
| `#/play/<flight>/<round>/observation` | Observation for a local flight and round. The view comes from the URL; the flight and round data come from this browser's snapshot. |
| `#/play/<flight>/<round>/guess` | Guess for the same local round. The URL does not carry the guess, target, or score. |
| `#/play/<flight>/<round>/reveal` | A saved reveal for the local round. Opening it does not submit a guess or award points. |
| `#/play/<flight>/report` | The saved report for this local flight. |
| `#/astrodex` | This browser's ASTRODEX, newest first, without grouping. This link works in another browser, but shows that browser's journal. |
| `#/astrodex/attempt/<attempt>` | Read-only review of a specific saved attempt from this browser's journal. |
| `#/score?v=1&t=4300&p=5000&a=1&d=1` | Portable ASTRODEX totals, not a journal import or an authenticated record. |
| `#/explore` | Portable Explore with its default view. |
| `#/explore?v=1&s=…` | Portable Explore with an explicit saved view. The ellipsis stands for the encoded state described below. |
| `#/gallery` | The featured and complete collections of public observations, with no linked selection. |
| `#/gallery/<item>` | A portable Gallery selection, optionally with blend opacity and an explicit sky view. |
| `#/credits` | Public credits, licenses and sources for AstroGuessr. The link has no view state or return parameter. |

`<flight>` and `<attempt>` are opaque, case-sensitive IDs of 1–80 ASCII letters, digits, hyphens or underscores. `<round>` is a zero-based, nonnegative safe integer written in decimal with no leading zero except `0`. For example, `#/play/local_abc/0/guess` asks for the first round of local flight `local_abc`; it does not create it.

ASTRODEX list and attempt links accept `sort=newest|oldest|best-sky|worst-sky` and `group=constellation`. Canonical URLs omit `sort=newest` and omit `group` when grouping is off. Attempt links may also include `return=<flight>` to identify a report origin. It is a local flight ID, not a URL. Example: `#/astrodex/attempt/local_a?sort=best-sky&group=constellation&return=local_abc`. Canonical parameter order is `sort`, `group`, `return`.

Legacy `#/astradex` and `#/astradex/attempt/<attempt>` fragments are still accepted with the same parameters and local IDs. Opening an old fragment does not rewrite it or add history. Explicitly navigating to the same page may replace the old spelling; new navigation uses `#/astrodex`. The new path still uses existing browser storage on the same origin.

Local flight checkpoints use a versioned browser-storage record separate from the journal. They store flight options, scores, round identity, range, hints, start time, optional camera aim and the locked result. Older unlocked records can resume at their saved pin and orientation, without committing a guess. Completed attempts and pending saves keep the original scoring point. The observation is reconstructed from the installed catalog and seed; a mismatched observation ID makes the checkpoint unavailable. A report stores the corresponding flight summary. Camera aim, blend opacity, scroll and transient flight popups are not part of a flight URL. If durable browser storage is unavailable, a bounded in-memory cache retains recent checkpoints until the page session ends.

Locking first saves the exact accepted guess under its existing attempt ID in the private local checkpoint. The address stays on Guess while the journal write is pending. Reveal opens after the journal confirms the write or the app explicitly reports a session-only save. If you leave or reload before Reveal, return to Guess and choose **Retry save**. Retry uses the same attempt ID and score, even if the first write already completed, and does not require the atlas or image to reload. Opening the URL alone never retries a write. A session-only journal entry can be viewed in ASTRODEX until reload; a local flight checkpoint that survived may still show the result afterward.

## Portable score

Version `1` requires `v`, `t` (total points), `p` (possible points), `a` (saved attempts), and `d` (distinct discoveries), in that order. The four counts are nonnegative safe integers. Total cannot exceed possible, and each attempt contributes 5,000 possible points for sky-only or 10,000 for a dual-scored round. Discoveries cannot exceed attempts and are zero only when attempts are zero. The empty aggregate is `#/score?v=1&t=0&p=0&a=0&d=0`.

Share copies the aggregate only: it carries no per-round scores, images, coordinates, timestamps, observation identifiers, or local journal IDs. It neither writes to the recipient's journal nor proves the sender earned that score.

## Portable Explore

Version `1` uses `v=1&s=<URL-encoded JSON object>`, not Base64. `s` is a single `URLSearchParams`-encoded value. An explicit versioned state is a full view, not a set of overrides. A bare `#/explore` uses the defaults below.

| Field | Meaning and default |
| --- | --- |
| `camera.center` | ICRS `[rightAscension, declination]` in degrees, default `[0,0]`. RA wraps to `[0,360)`; declination is within `[-90,90]`. |
| `camera.horizontalFov` | Horizontal field width in degrees, default `180`. Minimum `0.00015`; maxima are `150` for TAN, `180` for SIN, `359.9` for ZEA, and `360` for the others. |
| `camera.roll` | Roll in degrees, default `0`, normalized to `[-180,180)`. |
| `camera.projection`, `overlays.projection` | One matching projection: `AIT` (default), `MOL`, `TAN`, `STG`, `SIN`, `ZEA`, or `MER`. |
| `overlays.surveys` | Ordered array of `{id, enabled, opacity}`. Opacity is in `[0,1]` and is kept even for disabled surveys. A fresh or reset Explore view uses DSS2 at 100% beneath 2MASS at 20%. An explicit link keeps its own stack, including DSS2-only. |
| `overlays.layers` | Boolean flags `stars`, `constellations`, `galaxies`, `simbad`, `grid`. Stars, constellations and grid default on; galaxies and SIMBAD default off. |
| `overlays.gridOpacity` | Grid opacity in `[0,1]`, default `0.26`. |
| `solo` | One survey ID or `null` (default). Solo uses the selected survey's stored opacity (or its default if not in the stack) and does not discard the underlying stack. Zero opacity leaves the imagery blank. |
| `marker` | Optional ICRS pin `[rightAscension, declination]` or `null` (default). |
| `inspector` | Open section: `surveys`, `overlays`, `projection`, or `null` (closed, default). |
| `expandedSurveys` | Legacy field, default `[]`. Older links still decode. Survey controls are always visible within each row. |
| `cameraOpen` | Camera controls open, default `false`. |
| `filters` | Survey list filters. `wavelength`: `all`, `optical`, `infrared`, `ultraviolet`, `x-ray`, `gamma-ray`; `coverage`: `all`, `all-sky`, `partial`; `detail`: `all`, `fine`, `medium`, `coarse`. Canonical V1 URLs omit the object when all three are `all`; a missing object restores those defaults. Filtering the list does not change the active stack. |

Survey IDs: `dss2`, `panstarrs`, `sdss9`, `2mass`, `allwise`, `fermi`, `erosita`, `chandra`, `xmm`, `galex`. Each ID occurs at most once per list. Survey detail is the finest published HiPS tile sampling, not instrument resolution: fine is at most 1 arcsecond per pixel, medium is above 1 through 5, and coarse is above 5. Camera numbers and pin coordinates are normalized and rounded to at most ten decimal places. For example, a view centered on Orion can use `camera.center: [83.5,-5]`, with all other fields supplied as shown above. Links identify curated surveys, not arbitrary provider URLs. Explore views do not depend on or change game progress or game sky preferences. Transient fields, such as unsubmitted coordinates, drop-down focus and copy feedback, are not included.

Explore's **Sky above me** overlay uses device location and current time in memory
only. It does not store the location or encode it in a link. The initial all-sky
camera points at the same public coordinates for every device.

## Portable Gallery

Each item is a single path segment: `catalog:<observationId>` for a catalog image, `roman:<boardId>` for a Roman mosaic, or `roman:<boardId>:<x>:<y>:<width>:<height>` for a curated Roman window. Window coordinates and size refer to the board image, not the current viewport. The colons can be written literally or URL-escaped. A correctly formed ID must still match a public item in the installed catalog. An unavailable item is not an invalid URL. The link never supplies an image or provider address.

The Gallery lists one card per Roman mosaic. Previous Roman window links still frame the window, but the sky can show the full mosaic. **Original** retains the window crop. Previous catalog links for the two mosaic renditions still open their original catalog selections.

An item link can include `opacity=0` through `opacity=100`, an integer percentage. Omitting it uses 50% for a registered image; zero hides the registered image without changing the selection. A selection without verified registration still opens its sky location and image preview without pretending to overlay it.

An item can also carry the same optional `v=1&s=…` sky state as Explore. Without it, the item opens at its default framing. If present, the versioned sky state restores the camera and public sky controls. Canonical query order is `opacity`, `v`, `s`. Example: `#/gallery/roman:large-magellanic-cloud:5264:373:1248:936?opacity=35`. The list fragment has no query. Links carry no list scroll position, flight data, local journal data, or credentials.

## Browser history

- Meaningful page navigation uses `history.pushState`. Examples: open a round view, report, ASTRODEX, attempt, score, Explore, Gallery, or Credits. A write to the already active fragment is a no-op.
- In-page edits replace the current entry. Explore camera pan, zoom and roll, projection, survey stack, overlays, opacity, markers, filters and inspector edits do not add Back stops. ASTRODEX sort and grouping also replace the entry. Multiple edits can be coalesced; the latest view is flushed on settle, before sharing, or before a page push.
- Selecting or clearing a Gallery item, changing its fade, and moving its sky replace the Gallery entry. Scrolling the collection does not move the sky or write history.
- Opening, moving within, or closing the image-only Gallery Original viewer does not change the Gallery address or add a history entry. Its position and zoom are not part of a Gallery link.
- Credits does not replace the view you came from. Back restores its previous entry; a direct Credits link needs no prior entry.
- Direct load, reload, Back, Forward and external fragment changes hydrate the addressed state. Hydration cancels any pending stale replacement; it does not push a new entry, replay a score or append a journal attempt.
- Share uses the existing site path. An Explore share always copies an explicit V1 view, even when the active address is bare `#/explore`, so later default changes cannot change what was shared. A score share captures only the current totals. Neither needs the recipient's local data.

## Invalid and missing links

Unknown routes, unsupported versions, malformed fields, and invalid options are invalid links. A well-formed flight or attempt URL can still be unavailable: it may belong to another browser, the storage may be blocked or cleared, or the requested checkpoint may never have been saved. That is a missing local record, not invalid syntax. The app can offer Launch or ASTRODEX as appropriate; it does not fabricate a flight, reveal, report, or journal entry. Local IDs are locators, not permissions or secrets. Do not put credentials, private journal entries, raw flight data, or provider URLs into any fragment.

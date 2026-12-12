# Sky-label overlay

## Integration

`src/sky-labels.ts` renders to one inert, pointer-transparent canvas. Mount it
in a positioned sibling of the Aladin host, aligned to the same CSS-pixel box.
Stack that sibling above the atlas and below HUD controls:

```ts
const labels = mountSkyLabels(labelsHost, atlas)
labels.setLayers({ stars: true, constellations: true, galaxies: true })
labels.setExcludedRegions(hudRects)
```

`atlas.subscribeProjection` supplies the width and height in CSS pixels, the
horizontal field of view in degrees, and `project([ra, dec])` from ICRS degrees
to atlas-local CSS pixels. The renderer coalesces updates, does not poll the
camera, and does not read pointer, pin, round, or answer state. Pass HUD/PiP
exclusions in the same local pixels and refresh them on layout changes. The
exclusion boxes apply to both text and lines; don't exclude the entire search
ring region when only the ring outline needs to show clearly.

Set all layers to false when the chart is a preview or in result mode, restore
the player's selections when it is primary, and `destroy()` when unmounting.
The overlay also suppresses itself below 180 × 120 CSS pixels. Link
`${import.meta.env.BASE_URL}sky-credits.txt` from the layer controls or credits.

At wide zoom, the chart favors constellations but makes room for bright stars
and recognizable galaxies from every enabled layer. Fainter objects fade in
as the view narrows. Layers share a screen-size label budget and skip labels
that would collide. Thin, faint constellation lines follow spherical arcs,
break at projection discontinuities, and remain faint at close zoom even when
their endpoint stars are offscreen. If `SkyProjection.center` is supplied in
ICRS degrees, the renderer narrows each great-circle edge to the neighborhood
of the view before projecting it. At 14° or closer,
when there's room, object labels include RA and Dec in decimal degrees, and
approximate distance in light-years where vetted. Circle markers are stars;
diamonds are galaxies. Labels are visual map annotations rather than
selectable targets.

## Sources and regeneration

The adapted catalog has 335 named stars, 88 constellation names and 695
connection segments, and 199 galaxies. It contains 231 approximate near-star
distances and seven independently sourced galaxy distances. The 86 KiB of
source JSON is imported into the application bundle; there are no catalog
queries during play. Source coordinates are J2000 (used as ICRS at map
precision) and aren't propagated to the current date. Unknown distances are
not replaced with estimates. The galaxy layer covers galactic landmarks,
not an object catalog of nebulae or clusters.

See [`public/sky-credits.txt`](public/sky-credits.txt) for pinned data versions,
source citations, selection/conversion details, and CC BY-SA 4.0 terms.
To regenerate, run `python3 scripts/generate-sky-labels.py` with network
access. It uses only the Python standard library; no new game dependency
and no data downloads are needed for the normal build. Run `npm test` and
`npm run typecheck` after a regeneration.

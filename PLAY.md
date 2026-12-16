# Playing AstroGuessr

See the [README](README.md) for setup and credits.

## Controls

### Compact controls

- Select **Guess** in the bottom bar to open the sky map. Select **Observation**
  in the same bottom slot to return to the image. Use **Hints** in the top bar
  while you view the image. Use **Tools** for Camera, Projection, Surveys and
  Overlays in Guess, or Image tools in Observation.
  Help contains Tutorial, music and credits.
- Use **Back** to return to the Tools list. Use **Close**, tap the exposed sky,
  or press `Escape` to return to the sky. Only one sheet opens at a time.
- On Hard and above, use **Estimate** to set the distance. Check **Range required**
  or **Range set** inside Estimate. **Lock Coordinates** and **Estimate** have
  separate slots in the bottom row. They are not available in Observation.
- Use **Details** for the result, viewpoints and Science & credits.
  Use **Finish flight** in Details to end a flight after a reveal.
  **Next observation** or **Back to ASTRODEX** stays in the bottom row.
- In Explore, use **Go to coordinates** for the live coordinates and marker.
  Use **Share view** for the selectable link. In Gallery, choose a card in
  **Browse**. Use **Selection** for the blend, credit and Share view.
  **Original** opens the separate image viewer.
- Use **Clear view** to hide secondary controls. It keeps the aim, required range
  and primary bottom action. Select **Restore controls** or press `Escape` to
  restore the controls. The camera, blend and survey layers do not change.

### General controls

- Select **Daily APOD Challenge** for one Medium round per UTC day. Guess
  the sky position for up to 5,000 points. The browser can reopen your
  round or result. The archive rotation repeats images. After you lock,
  the result shows the image's APOD publication date separately from the
  challenge date.

- Choose **Easy**, **Medium**, **Hard**, **Hardcore**, or **Singularity**, select one or more
  telescope sources (all are selected initially), then select **Start**.
  Easy and Medium score only your sky aim, up to 5,000 points. Hard,
  Hardcore, and Singularity also require a distance estimate and score up to
  10,000 points. Easy is the default. Each search ring fits the full observed
  footprint; Singularity has no ring. The rings never restrict navigation.
  New Easy and Medium flights leave out star fields with no clear landmark.
  Hard, Hardcore, Singularity, and the Gallery keep those fields.
  After a reveal, choose **Next observation** or **Finish flight**.
- Open **ASTRODEX** from launch or the flight report to review completed
  attempts. It stays in this browser, includes repeats, and can sort by date
  or sky accuracy and group by the target's constellation. If browser storage
  is unavailable, only the current session retains new attempts.
- Each exposure opens in **Observation**, fitted to show the whole image
  without distortion. Use **+** and **−**, pinch, or scroll to zoom.
  Drag to pan, **Fill** to fill the view, or **Fit** to reset it.
  The **Source** link opens the original image release, which can name the target.
- Select **Guess**, click the bottom-right preview, or press `V` to swap
  between the full-screen views without resetting either camera.
- In the sky atlas, drag to pan and scroll or pinch to zoom. Use `Shift` +
  drag or the roll controls to rotate around the line of sight. **N** resets north.
  Hold any steer, roll, or zoom button for continuous motion.
  **Surveys** lists the base first; lower rows draw on top. Fresh and reset
  skies layer 2MASS at 20% over DSS2 at 100%. Filters change the displayed
  rows without changing the configured or active map layers.
  Toggle a survey directly, blend it with its opacity slider, reorder enabled
  layers with the six-dot handle or arrow buttons. Use **SOLO** to show one survey
  at its stored opacity. Select **SOLO** again to restore the previous stack.
  Each row shows the survey wavelength band, coverage and credit.
  Partial surveys may be blank in parts of the sky.
  When every survey is off or at 0% (including a solo survey at 0%), the
  atlas shows no imagery and keeps the other overlays. The bottom status
  explains how to restore imagery. A positive-opacity selection can still
  use a temporary DSS2 backdrop while no selected full-sky layer is ready.
  This does not change your selection; retry from the DSS2 row if it fails.
  Large stacks can use substantial memory, so stacks with more than four active surveys reopen
  with only DSS2 enabled. Use **Overlays** to control the grid, stars,
  constellations, galaxies and [SIMBAD from CDS](https://simbad.cfa.harvard.edu/simbad/)
  independently. SIMBAD is off by default. Close any of these panels with
  **×**, a tap outside it, or `Escape`. **Projection** controls how the sky
  is mapped, independently of the surveys. A narrower projection can limit
  the field of view without changing where the camera points.
- In Explore, open **Overlays** and select **Sky above me**. After you allow
  location access, the all-sky view shows the geometric horizon. The short
  ticks point to the sky above it. **Zenith** marks the point directly overhead.
  The overlay updates with time. AstroGuessr uses location once per activation,
  keeps it in memory, and does not include it in shared links. Turn the overlay
  off to return to the prior camera view if you did not move the camera.
- With the sky atlas focused, use arrows to steer (`Shift` + arrow for fine
  movement), `+` / `−` to zoom, `Q` / `E` to roll, and `0` to reset north.
  **Lock Coordinates** uses the live center of the sky frame, with no separate pin.
- In Guess, the frame follows the camera as you pan, zoom or roll.
  **Field** zooms toward the observation's angular scale, up to the survey's
  useful detail limit. **Observation** starts off. Turn it on in **Camera**
  to show the image and its opacity slider. A second slider appears if the
  projected image is wide enough. Both sliders show the same value, and
  zoom does not change opacity. Turn **Observation** off to hide both sliders.
  Turn it on to restore the last nonzero opacity, or 50% the first time.
  Set either slider to 0% and release it to turn **Observation** off.
  **Frame** shows or hides the outline independently.
  This is a guessed placement. The true footprint appears after you lock.
- In Hard and above, estimate the target's distance from Earth in light-years. Equal moves on
  the slider multiply the distance; use **Scale & examples** or pick a range
  landmark. Moving the slider or choosing a landmark sets the estimate immediately.
  Select **Use preview** to accept the starting distance without moving the
  slider. **Lock Coordinates** also checks the
  distance estimate on those tiers.
  The reveal compares guessed and target coordinates and sky scores. On Hard
  and above it also compares distances and distance scores.
- After you lock, **Details** opens and the sky centers on the real target.
  Use **Your guess** and **Target** to compare the viewpoints. A verified image starts
  at 50% opacity with its outline visible. Use either slider while Observation is on
  in Reveal or saved Review. If the frame moves off screen, the slider stays
  in the available sky area. If no aligned image is available, switch to
  **Observation** to see it separately. Use **Details** on compact screens
  for scores and viewpoints.
  Zoom into a Roman result for more detail where local tiles are available.
- Open **Gallery** to browse observations, with one card per Roman mosaic.
  Older Roman window links still open at the window's sky position and scale.
  Selecting a card opens it in the sky; scrolling the list does not
  move the camera. **Peek at sky** hides the image without losing its opacity.
  **Return to target** restores the target center without resetting blend or scale.
  Zoom in to load finer image tiles where available. Roman mosaics start with
  local tiles, then show official STScI detail at higher zoom when available.
  Local imagery stays visible if STScI tiles are slow or unavailable.
  **Original** opens an image-only
  view, including for images without verified sky alignment. Pan, zoom or
  choose **Fit** there without changing your sky view. **Close** or `Escape`
  returns to the same selection and blend.
  **Share view** copies the selection and sky settings. **Credits** lists the
  image sources, licenses, software, data and design references. The
  **Made with Droid** footer link opens Factory in a new tab without
  changing your current view. The **Source** link opens the AstroGuessr
  repository on GitHub in a new tab.
- **Hints** gives up to two optional clues. The guide opens on the
  first visit and points to the **Guess** preview. Use **Previous** and
  **Next** to move between steps, **Finish** to end the guide, or **Skip tour**
  or `Escape` to leave it at any point. Select **Tutorial** to replay it. The guide walks
  through Projection, Surveys, and Overlays. Only the active pane and guide
  controls stay bright and interactive. During Aim, you can also drag and zoom
  in the highlighted sky around the center of the frame. Easy and Medium skip
  the distance step.
- **Ambient music** is optional and off by default. The player remembers
  your choice and starts only after a click or tap. The flight HUD's music
  button can mute it, and the selector links to the music credit.

Direction earns 5,000 points inside the
footprint and decays with great-circle separation outside it. Distance earns
up to an additional 5,000 points on Hard and above, based on absolute log-ratio error. For redshift-based
distances the catalog uses the Planck18 comoving convention; the cosmic
microwave background tick follows that convention.

## Explore and share

Open **Explore** from Launch to roam without a flight, scores, or a timer.
Use RA and Dec to jump to a field, tap or click for a marker, and use the
same sky drawers to adjust the map. **Share view** copies the current view
and its settings. **Share score** in ASTRODEX copies aggregate points only.
See the [URL contract](URLS.md) for what each link includes.

## Roman mosaic clues

Selecting Roman includes both original release observations and close-ups
sampled from the published Large Magellanic Cloud and Galactic Center mosaics.
Only the current clue's overview and needed detail tiles are downloaded.
The crop is projected to its real sky coordinates using the release astrometry.
In **Guess**, steer the sky frame to the target. Select **Lock Coordinates**
to lock the frame center. The range refers to the parent galaxy or region,
not a distance measured for the crop or its stars.
See the reveal for the image and distance citations.

## Local data

Local scores, attempts, and preferences belong to the browser profile and site
origin (scheme, host and port). Moving from `/astraguessr/` to `/astroguessr/`
on the same origin keeps that data; no export or reset is needed. If an old
bookmark no longer opens, replace the path and keep everything after `#`.
The former online server and shared leaderboard are no longer used. The game
does not delete or import that server’s existing SQLite files.

AstroGuessr uses [Cloudflare Web Analytics](https://www.cloudflare.com/web-analytics/)
to count anonymous page loads on astroguessr.com without analytics cookies.
Analytics do not load for EU, UK, or Swiss browser time zones. A browser time
zone only gives an approximate location. Scores and saved flights stay in your
browser.
See the [Cloudflare Privacy Policy](https://www.cloudflare.com/privacypolicy/).

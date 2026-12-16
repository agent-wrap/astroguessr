# AstroGuessr

A sky-guessing game with real telescope images. Aim where the telescope
pointed, then compare your guess with the observation's true position.

Choose a difficulty and telescope sources, then select **Start**. Switch to
**Guess** and steer the sky frame to the target. Select **Lock Coordinates**
to lock the frame center. Easy and Medium score direction only.
Hard, Hardcore, and Singularity also score distance:
move the range slider, choose a landmark, or select **Use preview** to accept
the starting distance. **ASTRODEX** keeps a local journal of completed attempts.
Open **Explore** to roam without a flight and share the current atlas view.
Open **Gallery** and select **NASA APOD** to search the [APOD archive](APOD-ARCHIVE.md).
See the [player guide](PLAY.md) for controls and scoring, and the
[URL and history contract](URLS.md) for what links preserve.

Play [AstroGuessr at astroguessr.com](https://astroguessr.com/).

## Run locally

Use Node.js 22.19 or newer.

```sh
npm ci
npm run build
npm run preview
```

Open [localhost:4173/](http://localhost:4173/).
The game needs internet access for sky imagery, but no game server or API key.
After a change to the observation images, run `python3 scripts/generate-gallery-thumbnails.py` with Pillow installed.

## Hosting

The [Pages workflow](.github/workflows/pages.yml) builds and publishes `dist/`
on each push to `main`. Set **Settings → Pages → Source** to **GitHub Actions**.
Set **Custom domain** to `astroguessr.com` in the same settings. The workflow
does not read `public/CNAME`; that file records the intended domain.
Serve the same `dist/` at the site root or under a directory such as
`/astroguessr/`. Use the trailing slash in directory URLs. No rebuild or route
rewrites are necessary when the site path or domain changes.

## Stack and credits

TypeScript, Effect, [Effect UI](vendor/effect-ui/UPSTREAM.md), and
[EVA-UI Modern](vendor/eva-modern/UPSTREAM.md) power the interface.
[Aladin Lite](https://aladin.cds.unistra.fr/AladinLite/) renders the sky, Vite
builds the static site, and Python and Astropy prepare observation data.
For changes, see the [design system](DESIGN.md) and [survey admission guide](SURVEYS.md).

Thank you to the scientists, engineers, and archive teams who publish calibrated
observations, preserve their metadata, and serve the maps that make this game
possible. See [full credits, survey terms, and science notes](SCIENCE.md#credits)
for the missions, archives, all ten surveys, software, artwork, and music.

## License

AstroGuessr's own code is available under the [MIT License](LICENSE). The
license does not cover the third-party material in this repository and in
the built site:

- The adapted sky-label data in `src/sky-label-data/` is CC BY-SA 4.0. See the
  [sky-label notice](public/sky-credits.txt).
- Observation images, Roman mosaics, launch artwork and music keep their own
  credits and terms. See the [credits](SCIENCE.md#credits) and the
  [music notice](public/music-credits.txt).
- Bundled software and fonts keep their own licenses: Aladin Lite
  (LGPL-3.0-or-later), Effect and Effect UI (MIT), EVA-UI Modern (MIT), and
  Geist and Geist Mono (OFL-1.1). The site ships the full texts in
  [`third-party-licenses.txt`](public/third-party-licenses.txt). After a change
  to a bundled dependency, run `npm run licenses`; the build fails if the
  notice is out of date.

AstroGuessr is a non-commercial project. Live sky layers stream from their
providers under each provider's terms. The default DSS2 layer is CC BY-NC-SA
4.0, which does not allow for-profit use, and SDSS requires approval from the
Astrophysical Research Consortium for commercial use. If you host a version
for commercial use, remove these layers or get permission first. See the
[survey register](SURVEYS.md#current-layer-register) for each layer's terms.

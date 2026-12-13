# AstroGuessr

A sky-guessing game with real telescope images. Pin where the telescope was
pointing, then compare your guess with the observation's true position.

Choose a difficulty and telescope sources, then select **Start**. Switch to
**Guess**, pin a point in the atlas, and select **Lock Coordinates**. Easy and
Medium score direction only. Hard, Hardcore, and Singularity also score distance:
move the range slider, choose a landmark, or select **Use preview** to accept
the starting distance. **ASTRODEX** keeps a local journal of completed attempts.
Open **Explore** to roam without a flight and share the current atlas view.
See the [player guide](PLAY.md) for controls and scoring, and the
[URL and history contract](URLS.md) for what links preserve.

## Run locally

Use Node.js 22.19 or newer.

```sh
npm ci
npm run build
npm run preview
```

Open [localhost:4173/astroguessr/](http://localhost:4173/astroguessr/).
The game needs internet access for sky imagery, but no game server or API key.
To host it, serve `dist/` under `/astroguessr/`.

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

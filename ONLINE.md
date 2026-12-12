# Run AstraGuessr online

Solo play and the static build do not require a server. The optional server runs
on Node 22.13+ (or newer), uses the existing Effect dependency, and stores solo
leaderboard scores in a local SQLite file. No accounts or external services are
required for the server.

```sh
npm ci
npm run build
npm run server
```

Open `http://127.0.0.1:4174/astraguessr/` in two browser profiles or separate
incognito/regular windows. Create a room, share its code, and have the second
player join. The host starts after two players are present. The app uses the
same-origin API by default. `npm run server` serves the current `dist` if built;
rebuild after changing the client. The server can also serve the API by itself.

## Development and configuration

For Vite hot reload against the local server, run `npm run server` in one
terminal and start Vite in another:

```sh
VITE_ASTRAGUESSR_API_ORIGIN=http://127.0.0.1:4174 npm run dev
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `ASTRAGUESSR_HOST` | `127.0.0.1` | Server bind address. For a trusted LAN, set `0.0.0.0` and tell players to open the host machine's LAN address on the same port. |
| `ASTRAGUESSR_PORT` | `4174` | HTTP port. |
| `ASTRAGUESSR_DB` | `.cache/astraguessr.sqlite` | SQLite file. Keep this file on durable storage to retain leaderboard scores. |
| `ASTRAGUESSR_ALLOWED_ORIGINS` | Loopback Vite dev/preview origins on ports `5173` and `4173` | Comma-separated additional browser origins for cross-origin API calls. Same-origin play needs no setting. |
| `VITE_ASTRAGUESSR_API_ORIGIN` | Same origin | Build-time frontend override for a separate API origin. Use an origin without a path. |

## What the server keeps

- A private room holds two to eight players. Everyone shares one telescope
  selection, difficulty, and seed. The same observation is resolved from the
  seed and current round index on each client and on the server. There is no
  round limit. Selected telescopes take equal turns. Catalog exposures play
  through shuffled cycles; Roman mixes three new mosaic crops with one
  original catalog exposure. Telescopes without playable data aren't offered.
  Client and server use the same catalog merge for `rounds.json` and
  `supplemental-rounds.json`.
  A room code lets people join in the lobby. A separate, private browser token
  restores that player's place after a refresh.
- A round reveals only once all active players have locked. Each player then
  sees their own result and the room standings, and chooses to continue. The
  host can end the flight after any reveal instead. A room snapshot carries
  the current round identity, not the flight's history. Retrying a lock never
  rescores a round: if a newer lock replaced the last one, the old request is
  rejected and the client can refresh. Retrying continue or finish cannot skip
  a round. The client also accepts an optional `requestId` (48 random hex
  characters) to replay a create or join request if its response was lost.
- After 90 seconds without contact, a player no longer blocks the others.
  A missed lock counts for zero. Returning players can continue with their
  existing token, but cannot score a round already revealed. If the host
  disconnects, the server gives the host role to another active player.
  Inactive rooms expire after two hours, and restarting the server clears all
  rooms but leaves leaderboard scores intact.
- A solo score saves only when a player opts in after completing at least ten
  rounds. The leaderboard uses the same-size sample for everyone: the first
  ten guesses, in order. This is an eligibility threshold, not a play limit.
  The server regenerates those observations from the seed and source selection,
  validates the guesses and recomputes the average points per round, rounded to
  a whole point out of 10,000. It returns the top 20 scores for each difficulty
  and exact telescope selection. Only a nickname's best entry in each group is
  shown. Nicknames are not unique identities. Old fixed-flight totals remain
  untouched in SQLite's `high_scores` table; the new `flight_high_scores` table
  stores averages separately.
- The static catalog contains the answers. This is a trusted, casual
  leaderboard, not anti-cheat or tournament infrastructure. A player can read
  the catalog or submit guesses directly. Run it locally or on a trusted LAN.
  It does not provide accounts, TLS, or public-service abuse protection.

Run `npm test` for the online HTTP integration test, which plays past round 15
with two clients, checks explicit finishing and score validation, and opens a
new server on the same SQLite file to check both scoring formats. It also tests
disconnection and rejoining with a controlled clock, and seeded generation over
several source cycles.

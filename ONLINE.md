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

- A private room holds two to eight players, with the same ordered 15
  observations and search-region seed for all. A room code lets people join in
  the lobby. A separate, private browser token restores that player's place
  after a refresh; it is never included in other players' views.
- A round reveals only once all active players have locked. Each player then
  sees their own result and the room standings, and chooses to continue.
  Repeating a lock with the same guess or repeating a continue is safe; it
  does not rescore or skip a round. The client also accepts an optional
  `requestId` (48 random hex characters) to replay the same create or join
  request if its response was lost.
- After 90 seconds without contact, a player no longer blocks the others.
  A missed lock counts for zero. Returning players can continue with their
  existing token, but cannot score a round already revealed. If the lobby host
  disconnects, the server gives the host role to another active player.
  Inactive rooms expire after two hours, and restarting the server clears all
  rooms but leaves leaderboard scores intact.
- A solo score saves only when a player opts in and submits all 15 distinct
  catalog guesses. The server validates coordinates and range and recomputes
  points with the game's scoring function. It returns the top 20 scores per
  difficulty and only keeps a nickname's best entry in each. Nicknames are not
  unique identities and a different player may use the same nickname.
- The static catalog contains the answers. This is a trusted, casual
  leaderboard, not anti-cheat or tournament infrastructure. A player can read
  the catalog or submit guesses directly. Run it locally or on a trusted LAN.
  It does not provide accounts, TLS, or public-service abuse protection.

Run `npm test` for the online HTTP integration test, which drives a full
two-client game, checks score validation, and opens a new server on the same
SQLite file to check persistence. It also runs a controlled-clock test for
disconnection and rejoining.

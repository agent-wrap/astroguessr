import assert from "node:assert/strict"
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { test } from "node:test"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { Game } from "../server/game.js"
import { createOnlineServer } from "../server/http.js"
import { Scores } from "../server/scores.js"
import { decodeCatalog, type Observation } from "../src/catalog.js"
import { createFlight, listSources } from "../src/flight.js"
import { decodeMosaicBoards } from "../src/mosaic.js"
import { apiPrefix, createOnlineClient, leaderboardSampleSize, OnlineError, type Guess } from "../src/online.js"

const catalog = decodeCatalog(JSON.parse(await readFile(new URL("../public/rounds.json", import.meta.url), "utf8")))
const boards = decodeMosaicBoards(JSON.parse(await readFile(new URL("../public/mosaics/boards.json", import.meta.url), "utf8")))
const perfect = (obs: Observation): Guess => ({ roundId: obs.id, pin: obs.center, lightYears: obs.distanceLy })
const errorCode = (code: OnlineError["code"]) => (error: unknown) => error instanceof OnlineError && error.code === code

async function start(folder: string) {
  const online = createOnlineServer({
    catalog, boards, database: join(folder, "game.sqlite"), dist: folder, allowedOrigins: ["http://localhost:5173"],
  })
  await online.initialize()
  await new Promise<void>((done, fail) => {
    online.server.once("error", fail).listen(0, "127.0.0.1", done)
  })
  const address = online.server.address()
  assert.ok(address && typeof address !== "string")
  return { base: `http://127.0.0.1:${address.port}`, close: online.close }
}

await test("the online server serves the checked-in ambient soundtrack", async t => {
  const folder = await mkdtemp(join(tmpdir(), "astraguessr-audio-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const name = "hymn-to-the-dawn-loop.mp3"
  const source = new URL(`../public/audio/${name}`, import.meta.url)
  await mkdir(join(folder, "audio"))
  await copyFile(source, join(folder, "audio", name))
  const server = await start(folder)
  t.after(server.close)
  const response = await fetch(`${server.base}/astraguessr/audio/${name}`)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("Content-Type"), "audio/mpeg")
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(source))
})

await test("two live clients play past round 15, finish, and preserve separate current and legacy scores", async t => {
  const folder = await mkdtemp(join(tmpdir(), "astraguessr-online-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await writeFile(join(folder, "index.html"), "<!doctype html><title>AstraGuessr</title>")
  const database = join(folder, "game.sqlite")
  const legacy = new DatabaseSync(database)
  legacy.exec(`
    CREATE TABLE high_scores (difficulty TEXT NOT NULL, name_key TEXT NOT NULL, nickname TEXT NOT NULL, score INTEGER NOT NULL,
      PRIMARY KEY (difficulty, name_key)) STRICT;
    INSERT INTO high_scores VALUES ('Hard', 'observer', 'Observer', 150000);
  `)
  legacy.close()
  let running = await start(folder)
  t.after(() => running.close())

  assert.match(await (await fetch(running.base)).text(), /AstraGuessr/)
  const api = `${running.base}${apiPrefix}`
  const preflight = await fetch(`${api}/rooms/create`, {
    method: "OPTIONS", headers: { Origin: "http://localhost:5173" },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "http://localhost:5173")
  const rejectedOrigin = await fetch(`${api}/scores/Hard/Hubble`, { headers: { Origin: "https://unrelated.example" } })
  assert.equal(rejectedOrigin.status, 403)
  const oversized = await fetch(`${api}/scores`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify("x".repeat(17_000)),
  })
  assert.equal(oversized.status, 413)
  assert.deepEqual(await oversized.json(), { code: "invalid_input", message: "The request exceeds 16 KiB." })

  const alice = createOnlineClient(running.base), bob = createOnlineClient(running.base)
  const hostInput = {
    nickname: "Alice", difficulty: "Hard", sources: ["Roman", "Hubble", "Webb"], requestId: "a".repeat(48),
  } satisfies Parameters<typeof alice.createRoom>[0]
  const host = await alice.createRoom(hostInput)
  assert.equal(host.state.phase, "lobby")
  await assert.rejects(alice.createRoom({ ...hostInput, sources: ["Roman", "Roman"] }), errorCode("invalid_input"))
  for (const source of ["Spitzer", "Euclid"] satisfies Parameters<typeof alice.createRoom>[0]["sources"]) {
    if (!listSources(catalog, boards).includes(source)) {
      await assert.rejects(alice.createRoom({ ...hostInput, sources: [source] }), errorCode("invalid_input"))
      await assert.rejects(alice.leaderboard("Hard", [source]), errorCode("invalid_input"))
    }
  }
  assert.deepEqual((await alice.createRoom({ ...hostInput, sources: ["Webb", "Roman", "Hubble"] })).credentials, host.credentials)
  await assert.rejects(alice.startRoom(host.credentials), errorCode("not_enough_players"))
  await assert.rejects(bob.joinRoom({ code: "INVALID2", nickname: "Bob" }), errorCode("invalid_room"))
  const guestInput = { code: host.credentials.code.toLowerCase(), nickname: "Bob", requestId: "b".repeat(48) }
  const guest = await bob.joinRoom(guestInput)
  assert.deepEqual((await bob.joinRoom(guestInput)).credentials, guest.credentials)
  assert.equal(guest.state.players.length, 2)
  assert.notEqual(host.credentials.token, guest.credentials.token)
  assert.notEqual(host.state.selfId, guest.state.selfId)
  assert.equal(guest.state.hostId, host.state.selfId)
  await assert.rejects(bob.startRoom(guest.credentials), errorCode("host_only"))
  await assert.rejects(bob.getRoom({ code: host.credentials.code, token: "0".repeat(48) }), errorCode("invalid_session"))
  const live = await alice.startRoom(host.credentials)
  assert.equal(live.phase, "guessing")
  assert.equal(live.revision, (await alice.startRoom(host.credentials)).revision)
  assert.equal(live.seed, guest.state.seed)
  assert.equal(live.difficulty, "Hard")
  assert.deepEqual(live.sources, ["Hubble", "Webb", "Roman"])
  assert.equal(live.roundId, guest.state.roundId)
  assert.ok(!Object.hasOwn(live, "roundIds"))
  assert.ok(!JSON.stringify(live).includes(guest.credentials.token))

  const flight = createFlight(catalog, boards, live.seed, live.sources)
  const first = flight.round(0).observation
  const second = flight.round(1).observation
  await assert.rejects(alice.lockRound(host.credentials, 0, perfect(second)), errorCode("invalid_input"))
  await assert.rejects(alice.lockRound(host.credentials, 0, { ...perfect(first), pin: [-1, 90] }), errorCode("invalid_input"))
  await assert.rejects(alice.advanceRoom(host.credentials, 0), errorCode("phase_conflict"))
  await assert.rejects(alice.finishRoom(host.credentials, 0), errorCode("phase_conflict"))
  const lastIndex = 23
  for (let index = 0; index <= lastIndex; index++) {
    const guess = perfect(flight.round(index).observation)
    const [locking, duplicate] = await Promise.all([
      alice.lockRound(host.credentials, index, guess), alice.lockRound(host.credentials, index, guess),
    ])
    assert.equal(locking.phase, "guessing")
    assert.equal(locking.roundId, guess.roundId)
    assert.deepEqual(locking.submittedPlayerIds, [host.state.selfId])
    assert.equal(locking.ownResult, null)
    assert.deepEqual(locking.standings.map(p => p.score), [index * 10_000, index * 10_000])
    assert.equal(duplicate.revision, locking.revision)
    await assert.rejects(alice.lockRound(host.credentials, index, { ...guess, pin: [0, 0] }), errorCode("phase_conflict"))
    const polling = createOnlineClient(running.base)
    const waiting = await polling.getRoom(guest.credentials)
    assert.equal(waiting.revision, locking.revision)
    assert.equal(waiting.ownResult, null)

    const reveal = await bob.lockRound(guest.credentials, index, guess)
    assert.equal(reveal.phase, "reveal")
    assert.ok(reveal.revision > waiting.revision)
    assert.deepEqual(reveal.standings.map(p => p.score), [(index + 1) * 10_000, (index + 1) * 10_000])
    assert.deepEqual(reveal.ownResult, { guess, within: true, direction: 5000, distance: 5000, angle: 0, error: 0 })
    const ready = await bob.advanceRoom(guest.credentials, index)
    assert.equal(ready.phase, "reveal")
    assert.deepEqual(ready.readyPlayerIds, [guest.state.selfId])
    if (index < lastIndex) {
      const [next, repeatNext] = await Promise.all([
        alice.advanceRoom(host.credentials, index), alice.advanceRoom(host.credentials, index),
      ])
      assert.equal(repeatNext.revision, next.revision)
      assert.equal(next.revision, (await bob.advanceRoom(guest.credentials, index)).revision)
      assert.equal(next.phase, "guessing")
      assert.equal(next.roundIndex, index + 1)
      assert.equal(next.ownResult, null)
      assert.deepEqual(next.submittedPlayerIds, [])
      assert.equal(next.roundId, flight.round(index + 1).observation.id)
      assert.ok(JSON.stringify(next).length < 1500)
    } else {
      await assert.rejects(bob.finishRoom(guest.credentials, index), errorCode("host_only"))
      const [finished, repeatFinish] = await Promise.all([
        alice.finishRoom(host.credentials, index), alice.finishRoom(host.credentials, index),
      ])
      assert.equal(repeatFinish.revision, finished.revision)
      assert.equal(finished.phase, "finished")
      assert.equal(finished.roundIndex, lastIndex)
      assert.deepEqual((await bob.getRoom(guest.credentials)).standings.map(p => p.score), [240_000, 240_000])
    }
  }

  const raceHost = await alice.createRoom({ nickname: "Race host", difficulty: "Easy", sources: ["Webb"] })
  const raceGuest = await bob.joinRoom({ code: raceHost.credentials.code, nickname: "Race guest" })
  const racing = await alice.startRoom(raceHost.credentials)
  const raceGuess = perfect(createFlight(catalog, boards, racing.seed, racing.sources).round(0).observation)
  await Promise.all([alice.lockRound(raceHost.credentials, 0, raceGuess), bob.lockRound(raceGuest.credentials, 0, raceGuess)])
  await bob.advanceRoom(raceGuest.credentials, 0)
  const transition = await Promise.allSettled([
    alice.advanceRoom(raceHost.credentials, 0), alice.finishRoom(raceHost.credentials, 0),
  ])
  const settled = transition.find(result => result.status === "fulfilled")
  const rejected = transition.find(result => result.status === "rejected")
  assert.ok(settled && rejected)
  assert.ok(errorCode("phase_conflict")(rejected.reason))
  const raceResult = await bob.getRoom(raceGuest.credentials)
  assert.equal(raceResult.revision, settled.value.revision)
  assert.ok((raceResult.phase === "finished" && raceResult.roundIndex === 0) ||
    (raceResult.phase === "guessing" && raceResult.roundIndex === 1))
  assert.deepEqual(raceResult.standings.map(p => p.score), [10_000, 10_000])

  const guesses = Array.from({ length: leaderboardSampleSize }, (_, index) => perfect(flight.round(index).observation))
  const scoreInput = {
    nickname: " Alice ", difficulty: "Hard", seed: live.seed, sources: live.sources, guesses,
  } satisfies Parameters<typeof alice.submitSolo>[0]
  assert.deepEqual(await alice.leaderboard("Hard", live.sources), [])
  await assert.rejects(alice.submitSolo({ ...scoreInput, guesses: guesses.slice(1) }), errorCode("invalid_input"))
  await assert.rejects(alice.submitSolo({
    ...scoreInput, guesses: guesses.map(() => perfect(first)),
  }), errorCode("invalid_input"))
  const imperfect = guesses.map((guess, index) => {
    if (index === 0) return { ...guess, lightYears: guess.lightYears / 10 }
    return guess
  })
  assert.deepEqual(await alice.submitSolo({ ...scoreInput, nickname: "Bob", guesses: imperfect }), [
    { nickname: "Bob", score: 9732 },
  ])
  const rank = [{ nickname: "Alice", score: 10_000 }, { nickname: "Bob", score: 9732 }]
  assert.deepEqual(await alice.submitSolo(scoreInput), rank)
  assert.deepEqual(await alice.submitSolo(scoreInput), rank)
  assert.deepEqual(await alice.submitSolo({
    ...scoreInput, nickname: "alice", guesses: guesses.map(guess => ({ ...guess, pin: [0, 0] })),
  }), rank)
  assert.deepEqual(await alice.leaderboard("Hardcore", live.sources), [])
  assert.deepEqual(await alice.leaderboard("Hard", ["Roman"]), [])
  await running.close()
  running = await start(folder)
  const restarted = createOnlineClient(running.base)
  assert.deepEqual(await restarted.leaderboard("Hard", ["Roman", "Webb", "Hubble"]), rank)
  await assert.rejects(restarted.getRoom(host.credentials), errorCode("invalid_room"))
  const reopened = new DatabaseSync(database)
  assert.equal(reopened.prepare("SELECT score FROM high_scores").get()?.["score"], 150_000)
  reopened.close()
})

await test("a missing player cannot block reveal or advance and can resume without back-scoring", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const game = yield* Game
    const host = yield* game.create({ nickname: "Alice", difficulty: "Easy", sources: ["Hubble"] })
    const guest = yield* game.join({ code: host.credentials.code, nickname: "Bob" })
    const started = yield* game.start(host.credentials)
    const flight = createFlight(catalog, boards, started.seed, started.sources)
    const first = flight.round(0).observation, second = flight.round(1).observation
    yield* game.lock({ credentials: host.credentials, roundIndex: 0, guess: perfect(first) })
    yield* TestClock.adjust("91 seconds")
    const revealed = yield* game.state(host.credentials)
    assert.equal(revealed.phase, "reveal")
    const resumed = yield* game.state(guest.credentials)
    assert.equal(resumed.ownResult, null)
    assert.equal(resumed.standings.find(p => p.id === guest.state.selfId)?.score, 0)
    const late = yield* Effect.flip(game.lock({ credentials: guest.credentials, roundIndex: 0, guess: perfect(first) }))
    assert.equal(late.code, "phase_conflict")
    const waiting = yield* game.advance({ credentials: host.credentials, roundIndex: 0 })
    assert.equal(waiting.phase, "reveal")
    yield* TestClock.adjust("91 seconds")
    const advanced = yield* game.state(host.credentials)
    assert.equal(advanced.phase, "guessing")
    assert.equal(advanced.roundIndex, 1)
    const lock = yield* game.lock({ credentials: guest.credentials, roundIndex: 1, guess: perfect(second) })
    assert.equal(lock.phase, "guessing")
    const secondReveal = yield* game.lock({ credentials: host.credentials, roundIndex: 1, guess: perfect(second) })
    assert.deepEqual(secondReveal.standings.map(p => p.score), [20_000, 10_000])
    yield* TestClock.adjust("91 seconds")
    const promoted = yield* game.state(guest.credentials)
    assert.equal(promoted.hostId, guest.state.selfId)
    assert.equal(promoted.phase, "reveal")
    const unavailableToFormerHost = yield* Effect.flip(game.finish({ credentials: host.credentials, roundIndex: 1 }))
    assert.equal(unavailableToFormerHost.code, "host_only")
    const finished = yield* game.finish({ credentials: guest.credentials, roundIndex: 1 })
    assert.equal(finished.phase, "finished")
    yield* TestClock.adjust("2 hours")
    const expired = yield* Effect.flip(game.state(host.credentials))
    assert.equal(expired.code, "invalid_room")
  }).pipe(Effect.provide(Layer.merge(
    Game.layer(catalog, boards).pipe(Layer.provide(Scores.layer(":memory:"))), TestClock.layer(),
  ))))
})

await test("seeded telescope histories are order-independent and retain both Roman originals and new crops", () => {
  const available = listSources(catalog, boards)
  assert.deepEqual(available.slice(0, 3), ["Hubble", "Webb", "Roman"])
  const fixture = catalog[0]
  assert.ok(fixture)
  const added = [{ ...fixture, id: "pilot-spitzer", telescope: "Spitzer" }, { ...fixture, id: "pilot-euclid", telescope: "Euclid" }]
  assert.deepEqual(listSources([...catalog, ...added], boards), ["Hubble", "Webb", "Roman", "Spitzer", "Euclid"])
  const expanded = createFlight([...catalog, ...added], boards, "pilot", ["Spitzer", "Euclid"])
  assert.deepEqual(new Set([expanded.round(0).source, expanded.round(1).source]), new Set(["Spitzer", "Euclid"]))
  const originals = catalog.filter(obs => obs.telescope === "Roman").map(obs => obs.id)
  assert.ok(originals.length > 0)
  for (let trial = 0; trial < 40; trial++) {
    const seed = `history-${trial}`
    for (const source of available) {
      const selected = createFlight(catalog, boards, seed, [source])
      const expected = catalog.filter(obs => obs.telescope === source).map(obs => obs.id).sort()
      let previous: string | undefined
      for (let cycle = 0; cycle < 4; cycle++) {
        const start = cycle * expected.length
        const ids = expected.map((_, position) => {
          let index = start + position
          if (source === "Roman") index = index * 4 + 3
          const round = selected.round(index)
          assert.equal(round.kind, "catalog")
          const id = round.observation.id
          if (expected.length > 1) assert.notEqual(id, previous)
          previous = id
          return id
        })
        assert.deepEqual(ids.sort(), expected)
      }
    }
    const base = createFlight(catalog, boards, seed, ["Roman", "Webb", "Hubble"])
    const reordered = createFlight([...catalog].reverse(), [...boards].reverse(), seed, ["Hubble", "Webb", "Roman"])
    const rounds = Array.from({ length: 90 }, (_, i) => {
      const round = base.round(i)
      assert.deepEqual(round, reordered.round(i))
      return round
    })
    const crops = rounds.filter(round => round.kind === "mosaic")
    assert.ok(crops.length > 20)
    assert.equal(new Set(crops.map(round => round.crop.id)).size, crops.length)
    assert.ok(rounds.some(round => round.kind === "catalog" && round.source === "Roman"))
    assert.equal(base.round(1_000_000).observation.id, reordered.round(1_000_000).observation.id)
  }
})

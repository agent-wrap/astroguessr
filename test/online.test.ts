import assert from "node:assert/strict"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { Game } from "../server/game.js"
import { createOnlineServer } from "../server/http.js"
import { Scores } from "../server/scores.js"
import { decodeCatalog } from "../src/catalog.js"
import { apiPrefix, createOnlineClient, OnlineError, type Guess } from "../src/online.js"

const catalog = decodeCatalog(JSON.parse(await readFile(new URL("../public/rounds.json", import.meta.url), "utf8")))
const perfect = (id: string): Guess => {
  const obs = catalog.find(item => item.id === id)
  assert.ok(obs)
  return { roundId: id, pin: obs.center, lightYears: obs.distanceLy }
}
const errorCode = (code: OnlineError["code"]) => (error: unknown) => error instanceof OnlineError && error.code === code

async function start(folder: string) {
  const online = createOnlineServer({
    catalog, database: join(folder, "game.sqlite"), dist: folder, allowedOrigins: ["http://localhost:5173"],
  })
  await online.initialize()
  await new Promise<void>((done, fail) => {
    online.server.once("error", fail).listen(0, "127.0.0.1", done)
  })
  const address = online.server.address()
  assert.ok(address && typeof address !== "string")
  return { base: `http://127.0.0.1:${address.port}`, close: online.close }
}

test("two live clients share 15 sealed rounds and scores persist across server lifetimes", async t => {
  const folder = await mkdtemp(join(tmpdir(), "astraguessr-online-"))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await writeFile(join(folder, "index.html"), "<!doctype html><title>AstraGuessr</title>")
  let running = await start(folder)
  t.after(() => running.close())

  assert.match(await (await fetch(running.base)).text(), /AstraGuessr/)
  const api = `${running.base}${apiPrefix}`
  const preflight = await fetch(`${api}/rooms/create`, {
    method: "OPTIONS", headers: { Origin: "http://localhost:5173" },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "http://localhost:5173")
  const rejectedOrigin = await fetch(`${api}/scores/Hard`, { headers: { Origin: "https://unrelated.example" } })
  assert.equal(rejectedOrigin.status, 403)
  const oversized = await fetch(`${api}/scores`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify("x".repeat(17_000)),
  })
  assert.equal(oversized.status, 413)
  assert.deepEqual(await oversized.json(), { code: "invalid_input", message: "The request exceeds 16 KiB." })

  const alice = createOnlineClient(running.base), bob = createOnlineClient(running.base)
  const hostInput = { nickname: "Alice", difficulty: "Hard", requestId: "a".repeat(48) } satisfies Parameters<typeof alice.createRoom>[0]
  const host = await alice.createRoom(hostInput)
  assert.equal(host.state.phase, "lobby")
  assert.deepEqual((await alice.createRoom(hostInput)).credentials, host.credentials)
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
  assert.equal(live.roundIds.length, 15)
  assert.deepEqual(live.roundIds, guest.state.roundIds)
  assert.deepEqual([...live.roundIds].sort(), catalog.map(obs => obs.id).sort())
  assert.ok(!JSON.stringify(live).includes(guest.credentials.token))

  const first = live.roundIds[0], second = live.roundIds[1]
  assert.ok(first && second)
  await assert.rejects(alice.lockRound(host.credentials, 0, perfect(second)), errorCode("invalid_input"))
  await assert.rejects(alice.lockRound(host.credentials, 0, { ...perfect(first), pin: [-1, 90] }), errorCode("invalid_input"))
  await assert.rejects(alice.advanceRoom(host.credentials, 0), errorCode("phase_conflict"))
  for (const [index, id] of live.roundIds.entries()) {
    const guess = perfect(id)
    const [locking, duplicate] = await Promise.all([
      alice.lockRound(host.credentials, index, guess), alice.lockRound(host.credentials, index, guess),
    ])
    assert.equal(locking.phase, "guessing")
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
    const [next, repeatNext] = await Promise.all([
      alice.advanceRoom(host.credentials, index), alice.advanceRoom(host.credentials, index),
    ])
    assert.equal(repeatNext.revision, next.revision)
    assert.equal(next.revision, (await bob.advanceRoom(guest.credentials, index)).revision)
    if (index < 14) {
      assert.equal(next.phase, "guessing")
      assert.equal(next.roundIndex, index + 1)
      assert.equal(next.ownResult, null)
      assert.deepEqual(next.submittedPlayerIds, [])
    } else {
      assert.equal(next.phase, "finished")
      assert.equal(next.roundIndex, 14)
    }
  }

  const guesses = live.roundIds.map(perfect)
  assert.deepEqual(await alice.leaderboard("Hard"), [])
  await assert.rejects(alice.submitSolo({
    nickname: "Alice", difficulty: "Hard", guesses: guesses.map(() => perfect(first)),
  }), errorCode("invalid_input"))
  const scoreInput = { nickname: " Alice ", difficulty: "Hard", guesses } satisfies Parameters<typeof alice.submitSolo>[0]
  const rank = [{ nickname: "Alice", score: 150_000 }]
  assert.deepEqual(await alice.submitSolo(scoreInput), rank)
  assert.deepEqual(await alice.submitSolo(scoreInput), rank)
  assert.deepEqual(await alice.submitSolo({
    ...scoreInput, nickname: "alice", guesses: guesses.map(guess => ({ ...guess, pin: [0, 0] })),
  }), rank)
  assert.deepEqual(await alice.leaderboard("Hardcore"), [])
  await running.close()
  running = await start(folder)
  const restarted = createOnlineClient(running.base)
  assert.deepEqual(await restarted.leaderboard("Hard"), rank)
  await assert.rejects(restarted.getRoom(host.credentials), errorCode("invalid_room"))
})

test("a missing player cannot block reveal or advance and can resume without back-scoring", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const game = yield* Game
    const host = yield* game.create({ nickname: "Alice", difficulty: "Easy" })
    const guest = yield* game.join({ code: host.credentials.code, nickname: "Bob" })
    const started = yield* game.start(host.credentials)
    const first = started.roundIds[0], second = started.roundIds[1]
    assert.ok(first && second)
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
    yield* TestClock.adjust("2 hours")
    const expired = yield* Effect.flip(game.state(host.credentials))
    assert.equal(expired.code, "invalid_room")
  }).pipe(Effect.provide(Layer.merge(
    Game.layer(catalog).pipe(Layer.provide(Scores.layer(":memory:"))), TestClock.layer(),
  ))))
})

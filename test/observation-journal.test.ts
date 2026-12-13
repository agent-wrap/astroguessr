import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Effect, Exit, ManagedRuntime, Option, Schema } from "effect"
import { decodeCatalog } from "../src/catalog.js"
import { createFlight } from "../src/flight.js"
import { decodeMosaicBoards } from "../src/mosaic.js"
import {
  groupJournal, journalThumbnail, makeObservationJournalLayer, ObservationJournal, ObservationJournalMemory,
  JournalEntry, JournalReveal,
} from "../src/observation-journal.js"
import { difficulties } from "../src/sky-difficulty.js"
import { expectSuccess } from "./result.js"

type DualReveal = Extract<JournalReveal, { mode: "sky-and-distance" }>
type SkyReveal = Extract<JournalReveal, { mode: "sky-only" }>

function reveal(attemptId: string, overrides: Partial<DualReveal> = {}): DualReveal {
  return {
    attemptId, mode: "sky-and-distance", revealedAt: "2026-12-12T20:30:00.000Z", difficulty: "Medium", telescope: "Hubble",
    observation: { id: "m42", name: "Orion Nebula" },
    target: { point: [83.822, -5.39], distanceLy: 1300 },
    guess: { point: [83.822, -5.39], distanceLy: 1000 },
    score: { direction: 5000, distance: 4200 }, thumbnail: { kind: "image", src: "frames/0123456789ab.webp" },
    ...overrides,
  }
}

function skyReveal(attemptId: string, overrides: Partial<SkyReveal> = {}): SkyReveal {
  return {
    attemptId, mode: "sky-only", revealedAt: "2026-12-12T20:30:00.000Z", difficulty: "Guided", telescope: "Hubble",
    observation: { id: "m42", name: "Orion Nebula" }, thumbnail: { kind: "image", src: "frames/0123456789ab.webp" },
    target: { point: [83.822, -5.39] }, guess: { point: [83.822, -5.39] }, score: { direction: 5000 },
    ...overrides,
  }
}

const program = Effect.gen(function* () {
  const journal = yield* ObservationJournal
  const first = yield* journal.record(reveal("first"))
  const duplicate = yield* journal.record(skyReveal("first"))
  const second = yield* journal.record(skyReveal("repeat", {
    revealedAt: "2026-12-13T20:00:00.000Z", guess: { point: [10.6847, 41.269] },
  }))
  const third = yield* journal.record(reveal("andromeda", {
    revealedAt: "2026-12-14T20:00:00.000Z",
    observation: { id: "m31", name: "Andromeda Galaxy" },
    target: { point: [10.6847, 41.269], distanceLy: 2500000 },
    guess: { point: [10.6847, 41], distanceLy: 2700000 },
    score: { direction: 100, distance: 4900 },
  }))
  const newest = yield* journal.list()
  const oldest = yield* journal.list("oldest")
  const best = yield* journal.list("best-sky")
  const worst = yield* journal.list("worst-sky")
  return { first, duplicate, second, third, newest, oldest, best, worst }
})

await test("records distinct repeats, preserves the first write and sorts by sky miss rather than points", () => {
  const { first, duplicate, second, third, newest, oldest, best, worst } = Effect.runSync(
    Effect.provide(program, ObservationJournalMemory),
  )
  assert.deepEqual([first.status, duplicate.status, second.status, third.status], ["saved", "duplicate", "saved", "saved"])
  assert.equal(newest.storage, "memory")
  assert.equal(newest.sessionOnly, 3)
  assert.deepEqual(newest.entries.map(row => row.attemptId), ["andromeda", "repeat", "first"])
  assert.deepEqual(oldest.entries.map(row => row.attemptId), ["first", "repeat", "andromeda"])
  assert.deepEqual(best.entries.map(row => row.attemptId), ["first", "andromeda", "repeat"])
  assert.deepEqual(worst.entries.map(row => row.attemptId), ["repeat", "andromeda", "first"])
  const [perfect, offset] = best.entries
  assert.ok(perfect && offset)
  assert.equal(perfect.difficulty, "Medium")
  assert.equal(perfect.version, 1)
  assert.equal(perfect.angleDeg, 0)
  assert.equal(perfect.distanceErrorLy, -300)
  assert.equal(perfect.totalScore, 9200)
  const [furthest] = worst.entries
  assert.ok(furthest?.version === 2)
  assert.deepEqual(furthest.guess, { point: [10.6847, 41.269] })
  assert.deepEqual(furthest.score, { direction: 5000 })
  assert.equal(furthest.totalScore, 5000)
  assert.equal(Object.hasOwn(furthest, "distanceErrorLy"), false)
  assert.ok(Math.abs(offset.angleDeg - 0.269) < 1e-9)
  assert.deepEqual(groupJournal(newest.entries).map(group =>
    [group.constellation, group.entries.map(entry => entry.attemptId)]), [
    ["Andromeda", ["andromeda"]], ["Orion", ["repeat", "first"]],
  ])
})

await test("round-trips all five stable difficulty IDs without accepting a display label", () => {
  const expected = ["Guided", "Easy", "Medium", "Hard", "Hardcore"]
  const actual = Effect.runSync(Effect.gen(function* () {
    const journal = yield* ObservationJournal
    for (const [index, difficulty] of difficulties.entries()) {
      if (index < 2) yield* journal.record(skyReveal(`difficulty-${index}`, { difficulty }))
      else yield* journal.record(reveal(`difficulty-${index}`, { difficulty }))
    }
    return yield* journal.list()
  }).pipe(Effect.provide(ObservationJournalMemory)))
  assert.deepEqual(actual.entries.map(entry => entry.difficulty), expected)
  assert.deepEqual(actual.entries.map(entry => entry.version), [2, 2, 1, 1, 1])
  assert.ok(Option.isNone(Schema.decodeUnknownOption(JournalReveal)({
    ...reveal("invalid-tier"), difficulty: "Singularity",
  })))
})

await test("decodes historical Guided and Easy scores unchanged and rejects corrupt sky-only rows", () => {
  const decode = Schema.decodeUnknownOption(JournalEntry)
  const { mode: _mode, ...dual } = reveal("old")
  for (const difficulty of ["Guided", "Easy"]) {
    const historical = { ...dual, difficulty, version: 1, constellation: "Orion", angleDeg: 0, distanceErrorLy: -300, totalScore: 9200 }
    const decoded = decode(historical)
    assert.ok(Option.isSome(decoded) && decoded.value.version === 1)
    assert.deepEqual(decoded.value, historical)
  }
  const entry = { ...skyReveal("new"), version: 2, constellation: "Orion", angleDeg: 0, totalScore: 5000 }
  assert.deepEqual(decode(entry), Option.some(entry))
  for (const invalid of [
    { ...entry, totalScore: 5001 }, { ...entry, totalScore: 4999 }, { ...entry, version: 3 },
    { ...entry, distanceErrorLy: 0 }, { ...entry, target: dual.target }, { ...entry, guess: dual.guess },
    { ...entry, score: dual.score }, { ...entry, mode: "sky-and-distance" },
  ]) assert.ok(Option.isNone(decode(invalid)))
})

await test("bundled Roman thumbnail references retain the source overview and physical crop after a repeat", async () => {
  async function read(path: string): Promise<unknown> {
    return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
  }
  const boards = expectSuccess(decodeMosaicBoards(await read("../public/mosaics/boards.json")))
  const catalog = expectSuccess(decodeCatalog(await read("../public/rounds.json")))
  const flight = expectSuccess(createFlight(catalog, boards, "journal-test", ["Roman"]))
  const round = expectSuccess(flight.round(0))
  assert.ok(round.kind === "mosaic", "Expected a physical crop")
  const thumbnail = journalThumbnail(round)
  assert.deepEqual(thumbnail, {
    kind: "mosaic-crop", boardId: round.board.id, cropId: round.crop.id, src: round.board.imagePath,
    crop: round.crop.crop, imageSize: [round.board.width, round.board.height],
  })
  const saved = Effect.runSync(Effect.gen(function* () {
    const journal = yield* ObservationJournal
    for (const id of ["roman-first", "roman-repeat"]) {
      yield* journal.record(reveal(id, {
        telescope: "Roman", thumbnail, observation: round.observation,
        target: { point: round.observation.center, distanceLy: round.observation.distanceLy },
      }))
    }
    return yield* journal.list()
  }).pipe(Effect.provide(ObservationJournalMemory)))
  assert.equal(saved.entries.length, 2)
  assert.deepEqual(saved.entries.map(entry => entry.thumbnail), [thumbnail, thumbnail])
  assert.ok(saved.entries.every(entry => !entry.constellation.includes("region") && entry.constellation !== "—"))
})

await test("rejects invalid metadata, angles, scores and remote or out-of-bounds thumbnail references", () => {
  const bad: readonly JournalReveal[] = [
    reveal("time", { revealedAt: "not a date" }),
    reveal("ra", { guess: { point: [360, 0], distanceLy: 100 } }),
    reveal("distance", { target: { point: [1, 2], distanceLy: Infinity } }),
    reveal("score", { score: { direction: 5001, distance: 0 } }),
    reveal("remote", { thumbnail: { kind: "image", src: "https://example.org/frames/image.webp" } }),
    reveal("dual-on-easy", { difficulty: "Guided" }),
    skyReveal("sky-on-hard", { difficulty: "Medium" }),
    reveal("crop", {
      thumbnail: { kind: "mosaic-crop", src: "mosaics/board.webp", boardId: "board", cropId: "crop",
        crop: { x: 50, y: 0, width: 100, height: 80 }, imageSize: [100, 100] },
    }),
  ]
  const { failures, listing } = Effect.runSync(Effect.gen(function* () {
    const journal = yield* ObservationJournal
    const failures = yield* Effect.forEach(bad, row => Effect.exit(journal.record(row)))
    return { failures, listing: yield* journal.list() }
  }).pipe(Effect.provide(ObservationJournalMemory)))
  assert.equal(failures.length, bad.length)
  assert.ok(failures.every(Exit.isFailure))
  assert.deepEqual(listing.entries, [])
})

await test("falls back to one session-only record if IndexedDB is unavailable", async () => {
  const runtime = ManagedRuntime.make(makeObservationJournalLayer(() => undefined))
  try {
    const result = await runtime.runPromise(program)
    assert.deepEqual(result.first, { status: "saved", storage: "memory" })
    assert.deepEqual(result.duplicate, { status: "duplicate", storage: "memory" })
    assert.equal(result.newest.sessionOnly, 3)
    assert.equal(result.newest.entries.length, 3)
  } finally {
    await runtime.dispose()
  }
})

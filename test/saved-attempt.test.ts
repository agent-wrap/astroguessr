import { expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Effect } from "effect"
import { decodeCatalog } from "../src/catalog.js"
import { createFlight, type FlightRound } from "../src/flight.js"
import { decodeMosaicBoards } from "../src/mosaic.js"
import { type JournalEntry, journalThumbnail, ObservationJournal, ObservationJournalMemory } from "../src/observation-journal.js"
import { reconstructSavedAttempt } from "../src/saved-attempt.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
}
const catalog = expectSuccess(mergeSupplementalCatalog(await readJson("../public/supplemental-rounds.json"),
  expectSuccess(decodeCatalog(await readJson("../public/rounds.json")))))
const boards = expectSuccess(decodeMosaicBoards(await readJson("../public/mosaics/boards.json")))

function record(round: FlightRound, attemptId: string, direction: number) {
  const { id, name, center, distanceLy } = round.observation
  return ObservationJournal.use(journal => journal.record({
    attemptId, mode: "sky-and-distance", difficulty: "Medium", revealedAt: "2026-12-12T22:00:00.000Z", telescope: round.source,
    observation: { id, name }, thumbnail: journalThumbnail(round),
    target: { point: center, distanceLy },
    guess: { point: [123.45, -12.5], distanceLy: 812 },
    score: { direction, distance: 1729 },
  }))
}

function recordSky(round: FlightRound, attemptId: string, direction: number) {
  const { id, name, center } = round.observation
  return ObservationJournal.use(journal => journal.record({
    attemptId, mode: "sky-only", difficulty: "Guided", revealedAt: "2026-12-12T22:00:00.000Z", telescope: round.source,
    observation: { id, name }, thumbnail: journalThumbnail(round),
    target: { point: center }, guess: { point: [123.45, -12.5] }, score: { direction },
  }))
}

function saved(round: FlightRound, recordAttempt = record): JournalEntry {
  return Effect.runSync(Effect.gen(function* () {
    const journal = yield* ObservationJournal
    yield* recordAttempt(round, "saved", 2400)
    const { entries: [entry] } = yield* journal.list()
    assert.ok(entry)
    return entry
  }).pipe(Effect.provide(ObservationJournalMemory)))
}

await test("reopens catalog and repeated attempts without rewriting historical results or recording another entry", () => {
  const round = expectSuccess(expectSuccess(createFlight(catalog, boards, "two-attempts", ["Hubble"])).round(0))
  assert.equal(round.kind, "catalog")
  Effect.runSync(Effect.gen(function* () {
    const journal = yield* ObservationJournal
    yield* record(round, "first", 1200)
    yield* recordSky(round, "repeat", 3100)
    const before = yield* journal.list()
    const [first, repeat] = before.entries
    assert.ok(first && repeat)
    const opened = [first, repeat].map(entry => reconstructSavedAttempt(entry, catalog, boards))
    const [a, b] = opened
    assert.ok(a?.status === "ready" && b?.status === "ready")
    assert.deepEqual(a.round, round)
    assert.deepEqual(b.round, round)
    assert.deepEqual(a.clue, { kind: "image", src: round.observation.image })
    assert.equal(a.entry.attemptId, "first")
    assert.equal(b.entry.attemptId, "repeat")
    assert.deepEqual(a.entry.guess, { point: [123.45, -12.5], distanceLy: 812 })
    assert.deepEqual(a.entry.score, { direction: 1200, distance: 1729 })
    assert.equal(a.entry.totalScore, 2929)
    assert.equal(a.entry.version, 1)
    assert.equal(b.entry.version, 2)
    assert.deepEqual(b.entry.guess, { point: [123.45, -12.5] })
    assert.deepEqual(b.entry.score, { direction: 3100 })
    assert.equal(b.entry.totalScore, 3100)
    assert.deepEqual(yield* journal.list(), before)
  }).pipe(Effect.provide(ObservationJournalMemory)))
})

await test("restores two distinct saved Roman rectangles on the same board, including their WCS and roll", () => {
  const flight = expectSuccess(createFlight(catalog, boards, "saved-roman", ["Roman"]))
  const originals = [expectSuccess(flight.round(0)), expectSuccess(flight.round(2))]
  const [first, second] = originals
  assert.ok(first?.kind === "mosaic" && second?.kind === "mosaic")
  assert.equal(first.board.id, second.board.id)
  assert.notDeepEqual(first.crop.crop, second.crop.crop)
  assert.notDeepEqual(first.observation.center, second.observation.center)
  for (const original of originals) {
    assert.ok(original.kind === "mosaic")
    const entry = saved(original)
    const replay = reconstructSavedAttempt(entry, [], boards)
    assert.ok(replay.status === "ready" && replay.round.kind === "mosaic")
    assert.deepEqual(replay.round, original)
    assert.deepEqual(replay.round.crop.crop, original.crop.crop)
    assert.equal(replay.round.crop.id, original.crop.id)
    assert.equal(replay.round.observation.footprint.length, 4)
    assert.ok(replay.round.observation.imageUpPositionAngleDeg !== undefined)
    assert.equal(replay.round.observation.imageUpPositionAngleDeg, original.observation.imageUpPositionAngleDeg)
    assert.deepEqual(replay.entry.target, { point: original.observation.center, distanceLy: original.observation.distanceLy })
    const skyEntry = saved(original, recordSky)
    const skyReplay = reconstructSavedAttempt(skyEntry, [], boards)
    assert.ok(skyReplay.status === "ready" && skyReplay.entry.version === 2)
    assert.deepEqual(skyReplay.round, original)
    assert.deepEqual(skyReplay.clue, replay.clue)
    assert.deepEqual(skyReplay.entry.target, { point: original.observation.center })
    assert.equal(skyReplay.entry.totalScore, 2400)
  }
})

await test("keeps historical distance and target title even if current catalog metadata has changed", () => {
  const round = expectSuccess(expectSuccess(createFlight(catalog, boards, "saved-catalog", ["Euclid"])).round(0))
  const entry = saved(round)
  assert.ok(entry.version === 1)
  const historical: JournalEntry = { ...entry, difficulty: "Easy" }
  const changed = { ...round.observation, name: "New catalog title", distanceLy: round.observation.distanceLy * 2 }
  const replay = reconstructSavedAttempt(historical, [changed], boards)
  assert.ok(replay.status === "ready" && replay.entry.version === 1)
  assert.equal(replay.round.observation.name, entry.observation.name)
  assert.equal(replay.entry.target.distanceLy, round.observation.distanceLy)
  assert.equal(replay.entry.score.direction, 2400)
  assert.equal(replay.entry.score.distance, 1729)
  assert.deepEqual(replay.entry, historical)
})

await test("returns saved coordinates and scores but no invented clue when registries changed or vanished", () => {
  const round = expectSuccess(expectSuccess(createFlight(catalog, boards, "stale-catalog", ["Hubble"])).round(0))
  const entry = saved(round)
  assert.deepEqual(reconstructSavedAttempt(entry, [], boards), { status: "unavailable", entry, reason: "observation-missing" })
  assert.deepEqual(reconstructSavedAttempt(entry, [{ ...round.observation, image: "frames/0123456789ab.webp" }], boards),
    { status: "unavailable", entry, reason: "clue-changed" })
  const elsewhere = { ...round.observation, center: [0, -90] } satisfies typeof round.observation
  assert.deepEqual(reconstructSavedAttempt(entry, [elsewhere], boards), { status: "unavailable", entry, reason: "target-changed" })

  const roman = expectSuccess(expectSuccess(createFlight(catalog, boards, "stale-roman", ["Roman"])).round(0))
  assert.ok(roman.kind === "mosaic")
  const mosaic = saved(roman)
  assert.deepEqual(reconstructSavedAttempt(mosaic, catalog, []), { status: "unavailable", entry: mosaic, reason: "mosaic-missing" })
  assert.deepEqual(reconstructSavedAttempt(mosaic, catalog, [{ ...roman.board, width: roman.board.width + 1 }]),
    { status: "unavailable", entry: mosaic, reason: "clue-changed" })
  assert.deepEqual(reconstructSavedAttempt(mosaic, catalog, [{ ...roman.board, source: "https://example.org/unknown" }]),
    { status: "unavailable", entry: mosaic, reason: "astrometry-unavailable" })
})

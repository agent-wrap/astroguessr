import assert from "node:assert/strict"
import test from "node:test"
import { Schema } from "effect"
import { createFlightSnapshots, isFlightSnapshotId, isFlightSnapshotRoundIndex, type FlightSnapshotSlot } from "../src/flight-snapshots.js"

const codec = Schema.Struct({ phase: Schema.Literals(["guess", "reveal", "report"]), score: Schema.NumberFromString })
const first: FlightSnapshotSlot = { kind: "round", roundIndex: 0 }
const next: FlightSnapshotSlot = { kind: "round", roundIndex: 1 }
const report: FlightSnapshotSlot = { kind: "report" }

function browserStore() {
  const rows = new Map<string, string>()
  let writes = 0
  const storage = {
    getItem: (key: string) => rows.get(key) ?? null,
    setItem(key: string, value: string) { writes++; rows.set(key, value) },
  }
  return { storage, rows, writes: () => writes }
}

await test("round and report slots reopen under opaque IDs with the codec's encoded representation", () => {
  const { storage, rows, writes } = browserStore()
  const writer = createFlightSnapshots(codec, () => storage)
  assert.deepEqual(writer.save("flight-a", first, { phase: "guess", score: 0 }), { status: "saved", storage: "local" })
  assert.deepEqual(writer.save("flight-a", first, { phase: "reveal", score: 415 }), { status: "saved", storage: "local" })
  assert.deepEqual(writer.save("flight-a", next, { phase: "guess", score: 0 }), { status: "saved", storage: "local" })
  assert.deepEqual(writer.save("flight-a", report, { phase: "report", score: 415 }), { status: "saved", storage: "local" })
  assert.deepEqual(writer.save("flight-b", first, { phase: "reveal", score: 9 }), { status: "saved", storage: "local" })
  assert.deepEqual(writer.save("flight-a", first, { phase: "reveal", score: 415 }), { status: "saved", storage: "local" })
  assert.equal(writes(), 5)
  assert.ok(Array.from(rows.values()).includes('{"phase":"reveal","score":"415"}'))
  const reader = createFlightSnapshots(codec, () => storage)
  assert.deepEqual(reader.load("flight-a", first), { status: "ready", snapshot: { phase: "reveal", score: 415 }, storage: "local" })
  assert.deepEqual(reader.load("flight-a", next), { status: "ready", snapshot: { phase: "guess", score: 0 }, storage: "local" })
  assert.deepEqual(reader.load("flight-a", report), { status: "ready", snapshot: { phase: "report", score: 415 }, storage: "local" })
  assert.deepEqual(reader.load("flight-b", first), { status: "ready", snapshot: { phase: "reveal", score: 9 }, storage: "local" })
  assert.deepEqual(reader.load("flight-b", report), { status: "missing" })
  assert.equal(writes(), 5)
})

await test("invalid IDs and indexes are rejected before accessing storage", () => {
  let accesses = 0
  const snapshots = createFlightSnapshots(codec, () => { accesses++; return undefined })
  for (const invalid of ["", "a/b", "a:b", "a%20b", "💫", "a\n", "A".repeat(81)]) {
    assert.equal(isFlightSnapshotId(invalid), false)
    assert.deepEqual(snapshots.load(invalid, first), { status: "invalid" })
    assert.deepEqual(snapshots.save(invalid, report, { phase: "report", score: 0 }), { status: "invalid" })
  }
  for (const roundIndex of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(isFlightSnapshotRoundIndex(roundIndex), false)
    assert.deepEqual(snapshots.load("flight", { kind: "round", roundIndex }), { status: "invalid" })
  }
  assert.equal(accesses, 0)
  assert.equal(isFlightSnapshotId("A-b_" + "0".repeat(76)), true)
})

await test("rounds beyond 9999 persist and remain distinct through the safe integer boundary", () => {
  const { storage, writes } = browserStore()
  const writer = createFlightSnapshots(codec, () => storage)
  const indexes = [9999, 10000, Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER]
  for (const [score, roundIndex] of indexes.entries()) {
    assert.equal(isFlightSnapshotRoundIndex(roundIndex), true)
    assert.deepEqual(writer.save("flight", { kind: "round", roundIndex }, { phase: "reveal", score }),
      { status: "saved", storage: "local" })
  }
  const reader = createFlightSnapshots(codec, () => storage)
  for (const [score, roundIndex] of indexes.entries()) {
    assert.deepEqual(reader.load("flight", { kind: "round", roundIndex }),
      { status: "ready", snapshot: { phase: "reveal", score }, storage: "local" })
  }
  assert.equal(writes(), indexes.length)
})

await test("rejects corrupt and oversized payloads without mutating persistent storage", () => {
  const { storage, rows, writes } = browserStore()
  const strings = createFlightSnapshots(Schema.String, () => storage)
  assert.deepEqual(strings.save("flight", first, "a".repeat(65535)), { status: "invalid" })
  assert.deepEqual(strings.save("flight", first, "a".repeat(65534)), { status: "saved", storage: "local" })
  const [key] = rows.keys()
  assert.ok(key)
  const reader = createFlightSnapshots(codec, () => storage)
  for (const invalid of ["a".repeat(65537), "{not json", '{"phase":"reveal","score":415}']) {
    rows.set(key, invalid)
    assert.deepEqual(reader.load("flight", first), { status: "invalid" })
    assert.equal(rows.get(key), invalid)
  }
  const positive = createFlightSnapshots(Schema.Int.check(Schema.isGreaterThan(0)), () => storage)
  assert.deepEqual(positive.save("flight", first, -1), { status: "invalid" })
  assert.equal(writes(), 1)
})

await test("a session update shadows stale local data until saved again, without writing on read", () => {
  const { storage, writes } = browserStore()
  let allowed = true
  const snapshots = createFlightSnapshots(codec, () => {
    if (allowed) return storage
    return undefined
  })
  assert.equal(snapshots.save("flight", first, { phase: "guess", score: 0 }).status, "saved")
  allowed = false
  assert.deepEqual(snapshots.load("flight", first), { status: "ready", snapshot: { phase: "guess", score: 0 }, storage: "memory" })
  assert.deepEqual(snapshots.load("flight", next), { status: "unavailable" })
  assert.deepEqual(snapshots.save("flight", first, { phase: "reveal", score: 50 }), { status: "saved", storage: "memory" })
  allowed = true
  assert.deepEqual(snapshots.load("flight", first), { status: "ready", snapshot: { phase: "reveal", score: 50 }, storage: "memory" })
  assert.equal(writes(), 1)
  assert.deepEqual(snapshots.save("flight", first, { phase: "reveal", score: 50 }), { status: "saved", storage: "local" })
  assert.deepEqual(snapshots.load("flight", first), { status: "ready", snapshot: { phase: "reveal", score: 50 }, storage: "local" })
  assert.equal(writes(), 2)
})

await test("unavailable storage retains only 64 recently used session snapshots", () => {
  const snapshots = createFlightSnapshots(codec, () => undefined)
  for (let roundIndex = 0; roundIndex < 64; roundIndex++) {
    assert.deepEqual(snapshots.save("flight", { kind: "round", roundIndex }, { phase: "reveal", score: roundIndex }),
      { status: "saved", storage: "memory" })
  }
  assert.equal(snapshots.load("flight", first).status, "ready")
  assert.equal(snapshots.save("flight", report, { phase: "report", score: 42 }).status, "saved")
  assert.equal(snapshots.load("flight", first).status, "ready")
  assert.deepEqual(snapshots.load("flight", next), { status: "unavailable" })
  assert.deepEqual(snapshots.load("flight", report), { status: "ready", snapshot: { phase: "report", score: 42 }, storage: "memory" })
})

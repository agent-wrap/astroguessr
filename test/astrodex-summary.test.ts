import assert from "node:assert/strict"
import test from "node:test"
import { astrodexScoreHash, parseAstrodexScoreHash, summarizeAstrodex } from "../src/astrodex-summary.js"
import type { JournalEntry } from "../src/observation-journal.js"

const historical: Extract<JournalEntry, { version: 1 }> = {
  version: 1, attemptId: "historic", revealedAt: "2026-12-12T20:30:00.000Z", difficulty: "Guided", telescope: "Hubble",
  observation: { id: "m42", name: "Orion Nebula" }, thumbnail: { kind: "image", src: "frames/reference.webp" },
  target: { point: [83.822, -5.39], distanceLy: 1300 }, guess: { point: [80, -5.39], distanceLy: 1000 },
  constellation: "Orion", angleDeg: 4, distanceErrorLy: -300, score: { direction: 2500, distance: 4200 }, totalScore: 7200,
}
const sky: Extract<JournalEntry, { version: 2 }> = {
  version: 2, mode: "sky-only", attemptId: "replay", revealedAt: historical.revealedAt, difficulty: "Easy", telescope: "Hubble",
  observation: historical.observation, thumbnail: historical.thumbnail,
  target: { point: historical.target.point }, guess: { point: historical.guess.point },
  constellation: "Orion", angleDeg: 4, score: { direction: 3100 }, totalScore: 3100,
}

await test("sums saved totals across scoring versions, counting unique attempts and observations separately", () => {
  const other = { ...sky, attemptId: "other", observation: { id: "m31", name: "Andromeda Galaxy" }, score: { direction: 0 }, totalScore: 0 }
  const summary = summarizeAstrodex([historical, sky, { ...sky, attemptId: "historic" }, sky, other])
  assert.deepEqual(summary, { totalScore: 10300, possibleScore: 20000, attempts: 3, discoveries: 2 })
  const hash = astrodexScoreHash(summary)
  assert.equal(hash, "#/score?v=1&t=10300&p=20000&a=3&d=2")
  assert.deepEqual(parseAstrodexScoreHash(hash), summary)
})

await test("ignores corrupt scores without reserving an attempt identity", () => {
  const summary = summarizeAstrodex([
    { ...historical, totalScore: 10001 }, { ...historical, attemptId: "infinite", totalScore: Infinity },
    { ...historical, attemptId: "fractional", totalScore: 0.1 }, { ...historical, attemptId: "negative", totalScore: -1 },
    { ...sky, totalScore: 5001 }, { ...sky, attemptId: "mismatch", totalScore: 1000 }, historical, sky,
  ])
  assert.deepEqual(summary, { totalScore: 10300, possibleScore: 15000, attempts: 2, discoveries: 1 })
})

await test("can share an empty journal and the largest safely representable attainable score", () => {
  const empty = summarizeAstrodex([])
  assert.deepEqual(empty, { totalScore: 0, possibleScore: 0, attempts: 0, discoveries: 0 })
  const emptyHash = astrodexScoreHash(empty)
  assert.equal(emptyHash, "#/score?v=1&t=0&p=0&a=0&d=0")
  assert.deepEqual(parseAstrodexScoreHash(emptyHash), empty)
  const attempts = Math.floor(Number.MAX_SAFE_INTEGER / 10000)
  const possibleScore = attempts * 10000
  const large = { totalScore: possibleScore, possibleScore, attempts, discoveries: attempts }
  const largeHash = astrodexScoreHash(large)
  assert.ok(largeHash)
  assert.deepEqual(parseAstrodexScoreHash(largeHash), large)
})

await test("rejects impossible scores and ambiguous or oversized hashes", () => {
  const valid = { totalScore: 1, possibleScore: 5000, attempts: 1, discoveries: 1 }
  for (const invalid of [
    { ...valid, totalScore: -1 }, { ...valid, totalScore: 5001 }, { ...valid, totalScore: Infinity },
    { ...valid, totalScore: Number.NaN }, { ...valid, totalScore: 1.1 }, { ...valid, possibleScore: 5001 },
    { ...valid, possibleScore: 15000 }, { ...valid, attempts: 2 }, { ...valid, discoveries: 2 },
    { ...valid, discoveries: 0 }, { ...valid, attempts: 0, discoveries: 0 },
  ]) assert.equal(astrodexScoreHash(invalid), undefined)
  for (const hash of [
    "#/score", "#/score?v=2&t=1&p=5000&a=1&d=1", "#/score?v=1&t=1&p=5000&a=1&d=1&t=0",
    "#/score?v=1&t=1&p=5000&a=1&d=1&entry=historic", "#/score?v=1&t=1&p=5000&d=1&a=1",
    "#/score?v=1&t=01&p=5000&a=1&d=1", "#/score?v=1&t=%31&p=5000&a=1&d=1",
    "#/score?v=1&t=1e0&p=5000&a=1&d=1", "#/score?v=1&t=1&p=5000&a=1&d=1\n",
    "#/score?v=1&t=5001&p=5000&a=1&d=1", "#/score?v=1&t=1&p=0&a=0&d=0",
    "#/score?v=1&t=9007199254740993&p=9007199254740994&a=900719925475&d=1",
    `#/score?v=1&t=${"9".repeat(10000)}&p=5000&a=1&d=1`,
  ]) assert.equal(parseAstrodexScoreHash(hash), undefined, hash.slice(0, 100))
})

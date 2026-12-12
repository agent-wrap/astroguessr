import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { dailyRounds, fieldContains, formatDistance, maxLog, minLog, score, sexagesimal } from "../src/astro.js"
import { decodeCatalog } from "../src/catalog.js"

test("a footprint crossing zero RA awards full directional credit including edges", () => {
  const round = { center: [0, 0], footprint: [[359, -1], [1, -1], [1, 1], [359, 1]], distanceLy: 1000, difficultyDeg: 20 }
  assert.ok(fieldContains([359, -1], round.center, round.footprint))
  assert.equal(score(round, [359.5, 0], 1000).direction, 5000)
  assert.equal(score(round, [0, 0], 1000).distance, 5000)
  assert.ok(score(round, [2, 0], 1000).direction < 5000)
  assert.ok(score(round, [2, 0], 1000).direction > score(round, [20, 0], 1000).direction)
  assert.equal(score(round, [0, 0], 10).distance, score(round, [0, 0], 100000).distance)
})

test("the UTC seed picks five unique rounds independent of input order", () => {
  const rounds = decodeCatalog(JSON.parse(readFileSync(new URL("../public/rounds.json", import.meta.url))))
  const flight = dailyRounds(rounds, "2026-12-12")
  assert.equal(flight.length, 5)
  assert.equal(new Set(flight.map(r => r.id)).size, 5)
  assert.deepEqual(flight, dailyRounds([...rounds].reverse(), "2026-12-12"))
  assert.notDeepEqual(flight, dailyRounds(rounds, "2026-12-13"))
  assert.throws(() => decodeCatalog([{ ...rounds[0], center: [360, 91] }, ...rounds.slice(1)]))
})

test("distance endpoints and equatorial display round without spilling over", () => {
  assert.equal(formatDistance(10 ** minLog), "384,400 km")
  assert.equal(formatDistance(10 ** maxLog), "46.3 Bly")
  assert.deepEqual(sexagesimal([359.9999, -89.99999]), ["00h 00m 00s", "−90° 00′ 00″"])
})

import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { flightRounds, fieldContains, formatDistance, maxLog, minLog, score, sexagesimal } from "../src/astro.js"
import { decodeCatalog, type Observation } from "../src/catalog.js"

await test("a footprint crossing zero RA awards full directional credit including edges", () => {
  const round: Pick<Observation, "center" | "footprint" | "distanceLy" | "difficultyDeg"> = {
    center: [0, 0], footprint: [[359, -1], [1, -1], [1, 1], [359, 1]], distanceLy: 1000, difficultyDeg: 20,
  }
  assert.ok(fieldContains([359, -1], round.center, round.footprint))
  assert.equal(score(round, [359.5, 0], 1000).direction, 5000)
  assert.equal(score(round, [0, 0], 1000).distance, 5000)
  assert.ok(score(round, [2, 0], 1000).direction < 5000)
  assert.ok(score(round, [2, 0], 1000).direction > score(round, [20, 0], 1000).direction)
  assert.equal(score(round, [0, 0], 10).distance, score(round, [0, 0], 100000).distance)
})

await test("a flight shuffles all 15 unique observations using its seed, independent of catalog order", () => {
  const rounds = expectSuccess(decodeCatalog(JSON.parse(readFileSync(new URL("../public/rounds.json", import.meta.url), "utf8"))))
  const flight = flightRounds(rounds, "flight-a")
  assert.equal(flight.length, 15)
  assert.deepEqual(new Set(flight.map(r => r.id)), new Set(rounds.map(r => r.id)))
  assert.deepEqual(flight, flightRounds([...rounds].reverse(), "flight-a"))
  assert.notDeepEqual(flight, flightRounds(rounds, "flight-b"))
  expectFailure(decodeCatalog([{ ...rounds[0], center: [360, 91] }, ...rounds.slice(1)]))
})

await test("distance endpoints and equatorial display round without spilling over", () => {
  assert.equal(formatDistance(10 ** minLog), "384,400 km")
  assert.equal(formatDistance(10 ** maxLog), "46.3 Bly")
  assert.deepEqual(sexagesimal([359.9999, -89.99999]), ["00h 00m 00s", "−90° 00′ 00″"])
})

await test("the catalog rejects a responsive variant that is not narrower", () => {
  const rounds = expectSuccess(decodeCatalog(JSON.parse(readFileSync(new URL("../public/rounds.json", import.meta.url), "utf8"))))
  const [first, ...rest] = rounds
  assert.ok(first)
  expectFailure(decodeCatalog([{ ...first, compactWidth: first.imageWidth }, ...rest]), /integrity check/)
})

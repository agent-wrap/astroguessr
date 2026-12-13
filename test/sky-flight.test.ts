import { expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { maxLog, minLog, separation } from "../src/astro.js"
import { decodeCatalog, type Point } from "../src/catalog.js"
import { capFov, difficulties, difficultyLabels, distanceGuide, searchCap, type Difficulty } from "../src/sky-difficulty.js"
import { greatCircle } from "../src/sky-geometry.js"
import { cameraMotion } from "../src/sky-motion.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"

await test("caps vary across flight seeds, rounds and difficulties; poles and wrap preserve a spherical margin", () => {
  const bearings = new Set<number>()
  const fractions = new Set<number>()
  const targets: readonly Point[] = [[359.9999, -0.01], [0, 90], [90, -90], [93, 33], [48, -76]]
  for (const target of targets) {
    for (let d = 1; d <= 28; d++) {
      const seed = `flight-${d}`
      const id = `target-${target.join("-")}`
      const easy = searchCap({ difficulty: "Easy", seed }, id, target)
      const medium = searchCap({ difficulty: "Medium", seed }, id, target)
      const hard = searchCap({ difficulty: "Hard", seed }, id, target)
      assert.ok(easy && medium && hard)
      assert.equal(easy.radius, 3)
      assert.equal(medium.radius, 15)
      assert.equal(hard.radius, 45)
      assert.deepEqual(easy.center, searchCap({ difficulty: "Easy", seed }, id, target)?.center)
      assert.notDeepEqual(easy.center, searchCap({ difficulty: "Easy", seed }, "target-2", target)?.center)
      assert.notDeepEqual(easy.center, searchCap({ difficulty: "Easy", seed: "other-flight" }, id, target)?.center)
      for (const cap of [easy, medium, hard]) {
        const fraction = separation(cap.center, target) / cap.radius
        assert.ok(fraction > 0.199999 && fraction < 0.780001)
        fractions.add(Math.round(fraction * 100))
        bearings.add(Math.round(cap.center[0]))
        for (const t of [0, 0.17, 0.38, 0.6, 0.93, 1]) {
          const vertex = cap.at(t)
          assert.ok(vertex[0] >= 0 && vertex[0] < 360 && Math.abs(vertex[1]) <= 90)
          assert.ok(Math.abs(separation(vertex, cap.center) - cap.radius) < 1e-10)
        }
      }
      assert.notEqual(Math.round(separation(easy.center, target) / 3 * 1e6), Math.round(separation(medium.center, target) / 15 * 1e6))
    }
  }
  assert.ok(fractions.size > 40 && bearings.size > 60)
  assert.equal(searchCap({ difficulty: "Hardcore", seed: "flight-a" }, "target-1", [0, 0]), undefined)
  assert.ok(capFov(45, 1440, 900) > capFov(45, 390, 844))
})

await test("catalog footprints and their edges fit exposure-scaled caps with spherical margin", () => {
  const rounds = expectSuccess(decodeCatalog(JSON.parse(readFileSync(new URL("../public/rounds.json", import.meta.url), "utf8"))))
  assert.equal(rounds.length, 15)
  const sizes: { field: number; easy: number; medium: number; hard: number }[] = []
  for (const round of rounds) {
    const field = Math.max(...round.footprint.map(p => separation(p, round.center)))
    for (let n = 0; n < 64; n++) {
      const seed = `room-or-flight-${n}`
      const easy = searchCap({ difficulty: "Easy", seed }, round.id, round.center, round.footprint)
      const medium = searchCap({ difficulty: "Medium", seed }, round.id, round.center, round.footprint)
      const hard = searchCap({ difficulty: "Hard", seed }, round.id, round.center, round.footprint)
      assert.ok(easy && medium && hard)
      assert.ok(easy.radius >= Math.max(3, field * 3.6))
      assert.ok(medium.radius > easy.radius * 2 && hard.radius > medium.radius * 2)
      if (n === 0) sizes.push({ field, easy: easy.radius, medium: medium.radius, hard: hard.radius })
      for (const cap of [easy, medium, hard]) {
        const offset = separation(cap.center, round.center)
        assert.ok(offset >= cap.radius * 0.2 - 1e-10)
        assert.ok(offset + field <= cap.radius * 0.9 + 1e-10)
        for (let i = 0; i < round.footprint.length; i++) {
          const a = round.footprint[i], b = round.footprint[(i + 1) % round.footprint.length]
          assert.ok(a && b)
          const edge = greatCircle(a, b)
          for (const t of [0, 0.25, 0.5, 0.75, 1]) assert.ok(separation(cap.center, edge.at(t)) <= cap.radius * 0.9 + 1e-9)
        }
      }
      assert.deepEqual(searchCap({ difficulty: "Easy", seed }, round.id, round.center, round.footprint)?.center, easy.center)
      assert.equal(searchCap({ difficulty: "Hardcore", seed }, round.id, round.center, round.footprint), undefined)
    }
  }
  sizes.sort((a, b) => a.field - b.field)
  for (let i = 1; i < sizes.length; i++) {
    const larger = sizes[i], smaller = sizes[i - 1]
    assert.ok(larger && smaller)
    assert.ok(larger.easy > smaller.easy && larger.medium > smaller.medium && larger.hard > smaller.hard)
  }
})

await test("Easy narrows both guides without centering on any catalog exposure", () => {
  const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))
  const rounds = expectSuccess(mergeSupplementalCatalog(read("../public/supplemental-rounds.json"), expectSuccess(decodeCatalog(read("../public/rounds.json")))))
  assert.equal(rounds.length, 19)
  assert.deepEqual(difficulties.map(id => difficultyLabels[id]), ["Easy", "Medium", "Hard", "Hardcore", "Singularity"])
  const sortedRadii: { field: number; radius: number }[] = []
  let footprintCanExceedCap = false
  for (const target of rounds) {
    const centers = new Set<string>()
    const windows = new Set<number>()
    const field = Math.max(...target.footprint.map(corner => separation(corner, target.center)))
    for (let n = 0; n < 32; n++) {
      const seed = `easy-flight-${n}`
      const challenge: { difficulty: "Guided"; seed: string } = { difficulty: "Guided", seed }
      const easy = searchCap(challenge, target.id, target.center, target.footprint)
      const medium = searchCap({ difficulty: "Easy", seed }, target.id, target.center, target.footprint)
      assert.ok(easy && medium)
      if (n === 0) sortedRadii.push({ field, radius: easy.radius })
      assert.ok(easy.radius < medium.radius / 10)
      assert.equal(easy.openingRadius, easy.radius * 3)
      centers.add(easy.center.join(","))
      const offset = separation(easy.center, target.center)
      assert.ok(offset >= easy.radius * 0.2 - 1e-9)
      assert.ok(offset <= easy.radius * 0.78 + 1e-9)
      footprintCanExceedCap ||= target.footprint.some(corner => separation(easy.center, corner) > easy.radius)
      for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
        assert.ok(width && height)
        assert.ok(capFov(easy.radius, width, height) < capFov(easy.openingRadius, width, height))
        assert.ok(capFov(easy.openingRadius, width, height) < capFov(medium.openingRadius, width, height))
      }
      const guide = distanceGuide(challenge, target.id, target.distanceLy)
      assert.ok(guide)
      assert.deepEqual(distanceGuide(challenge, target.id, target.distanceLy), guide)
      const width = guide.max - guide.min
      assert.ok(Math.abs(width * 10 - (maxLog - minLog)) < 1e-12)
      const fraction = (Math.log10(target.distanceLy) - guide.min) / width
      assert.ok(fraction > 0 && fraction < 1 && Math.abs(fraction - 0.5) >= 1 / 16 - 1e-12)
      windows.add(guide.min)
    }
    assert.equal(centers.size, 32)
    assert.ok(windows.size >= 24)
  }
  assert.ok(footprintCanExceedCap)
  sortedRadii.sort((a, b) => a.field - b.field)
  for (const [i, next] of sortedRadii.slice(1).entries()) {
    const previous = sortedRadii[i]
    assert.ok(previous && next.field > previous.field && next.radius > previous.radius)
  }
})

await test("Easy shrinks the captured old spherical radius and offset tenfold at RA wrap and both poles", () => {
  const fixtures: readonly (readonly [string, string, Point, readonly Point[], number, number])[] = [
    ["legacy-replay", "wrap", [359.8, 67.1], [[359.6, 67.01], [0.25, 67.2]], 1.021137123947928, 0.2591016939483007],
    ["edge-pole", "north", [12, 90], [], 0.55, 0.28656865587000296],
    ["space", "south", [340, -90], [], 0.55, 0.11740581418678181],
  ]
  for (const [seed, id, target, footprint, oldRadius, oldOffset] of fixtures) {
    const cap = searchCap({ difficulty: "Guided", seed }, id, target, footprint)
    assert.ok(cap)
    assert.equal(cap.radius, oldRadius / 10)
    assert.ok(Math.abs(separation(cap.center, target) * 10 - oldOffset) < 1e-10)
    for (const t of [0, 0.17, 0.38, 0.6, 0.93, 1]) {
      assert.ok(Math.abs(separation(cap.at(t), cap.center) - cap.radius) < 1e-10)
    }
  }
})

await test("bounded distance guides stay off center at range edges without exposing exact target position", () => {
  const width = (maxLog - minLog) / 10
  for (let i = 0; i < 64; i++) {
    const options: { difficulty: "Guided"; seed: string } = { difficulty: "Guided", seed: `range-edge-${i}` }
    const id = "range-limits"
    for (const log of [minLog, maxLog, minLog + 1e-9, maxLog - 1e-9, minLog + width / 2, maxLog - width / 2]) {
      const guide = distanceGuide(options, id, 10 ** log)
      assert.ok(guide && guide.min >= minLog && guide.max <= maxLog)
      assert.ok(Math.abs(guide.max - guide.min - width) < 1e-12)
      assert.ok(guide.min <= log && log <= guide.max)
      if (log > minLog && log < maxLog) assert.ok(guide.min < log && log < guide.max)
      assert.ok(Math.abs(log - (guide.min + guide.max) / 2) >= width / 16 - 1e-12)
    }
    for (const targetLog of [minLog + width / 2, 3, maxLog - width / 2]) {
      const guide = distanceGuide(options, id, 10 ** targetLog)
      assert.ok(guide)
      // Nearby targets share the exact same endpoints even with the seed and ID fixed.
      assert.deepEqual(distanceGuide(options, id, 10 ** (targetLog + 1e-9)), guide)
    }
  }
  const guided: { difficulty: "Guided"; seed: string } = { difficulty: "Guided", seed: "same-flight" }
  assert.notDeepEqual(distanceGuide(guided, "target-1", 150), distanceGuide(guided, "target-2", 150))
  for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 10 ** (minLog - 1), 10 ** (maxLog + 1)]) {
    assert.equal(distanceGuide(guided, "target-1", invalid), undefined)
  }
  for (const difficulty of difficulties.slice(1)) {
    assert.equal(distanceGuide({ difficulty, seed: "same-flight" }, "target-1", 150), undefined)
  }
})

await test("renamed levels reproduce pre-change seeded challenge geometry", () => {
  const expected: readonly (readonly [Difficulty, string, Point, number])[] = [
    ["Easy", "Medium", [3.086858482935554, 68.74558994477307], 4.794808091230202],
    ["Medium", "Hard", [23.14296567965465, 63.71705913122651], 18.140914159652855],
    ["Hard", "Hardcore", [353.5443566582807, 42.84952139726884], 48.589616182460404],
  ]
  for (const [id, label, center, radius] of expected) {
    assert.equal(difficultyLabels[id], label)
    const cap = searchCap({ difficulty: id, seed: "legacy-replay" }, "wrap", [359.8, 67.1], [[359.6, 67.01], [0.25, 67.2]])
    assert.ok(cap && separation(cap.center, center) < 1e-9 && Math.abs(cap.radius - radius) < 1e-9)
    assert.equal(cap.openingRadius, cap.radius)
  }
  assert.equal(difficultyLabels.Hardcore, "Singularity")
  assert.equal(searchCap({ difficulty: "Hardcore", seed: "legacy-replay" }, "wrap", [359.8, 67.1]), undefined)
})

await test("tapping and repeats produce only one fine step; another source can stop independently", () => {
  const changes: [number, number, number, number][] = []
  const camera = cameraMotion((...delta) => changes.push(delta))
  camera.begin("pointer:1", "roll-left", true, 0)
  camera.begin("pointer:1", "roll-left", true, 45)
  camera.advance(60)
  camera.end("pointer:1")
  camera.advance(150)
  assert.deepEqual(changes, [[0, 0, -0.72, 0]])
  camera.begin("A", "roll-left", false, 200)
  camera.begin("B", "pan-down", false, 200)
  camera.advance(400)
  camera.end("A")
  camera.advance(420)
  const remaining = changes.at(-1)
  assert.ok(remaining && remaining[1] > 0 && remaining[2] === 0)
  camera.stop()
  assert.equal(camera.active(), false)
  const length = changes.length
  camera.advance(900)
  assert.equal(changes.length, length)
})

await test("elapsed-time motion is independent of frame frequency, accelerates, and caps background stalls", () => {
  const hold = (interval: number) => {
    let angle = 0
    const motion = cameraMotion((_x, _y, roll) => { angle += roll })
    motion.begin("Q", "roll-right", false, 0)
    for (let frame = interval; frame <= 1000; frame += interval) motion.advance(frame)
    return angle
  }
  assert.ok(Math.abs(hold(10) - hold(25)) < 1e-10)
  assert.ok(Math.abs(hold(20) - 56.9) < 1e-10)
  let drift = 0
  const stalled = cameraMotion((_x, _y, roll) => { drift += roll })
  stalled.begin("Q", "roll-right", false, 0)
  stalled.advance(10_000)
  assert.ok(Math.abs(drift - 5.8) < 1e-10)
})

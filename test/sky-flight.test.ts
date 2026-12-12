import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { separation } from "../src/astro.js"
import { decodeCatalog, type Point } from "../src/catalog.js"
import { capFov, difficultyLabels, searchCap, type Difficulty } from "../src/sky-difficulty.js"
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
  const rounds = decodeCatalog(JSON.parse(readFileSync(new URL("../public/rounds.json", import.meta.url), "utf8")))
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

await test("the new Easy is smaller, off center and initially closer on every catalog exposure", () => {
  const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))
  const rounds = mergeSupplementalCatalog(read("../public/supplemental-rounds.json"), decodeCatalog(read("../public/rounds.json")))
  assert.equal(rounds.length, 19)
  assert.equal(searchCap({ difficulty: "Guided", seed: "empty" }, "target", [0, 0])?.radius, 0.55)
  for (const target of rounds) {
    const centers = new Set<string>()
    for (let n = 0; n < 32; n++) {
      const seed = `easy-flight-${n}`
      const easy = searchCap({ difficulty: "Guided", seed }, target.id, target.center, target.footprint)
      const medium = searchCap({ difficulty: "Easy", seed }, target.id, target.center, target.footprint)
      assert.ok(easy && medium)
      assert.ok(easy.radius <= medium.radius * 0.55)
      centers.add(easy.center.join(","))
      const offset = separation(easy.center, target.center)
      assert.ok(offset >= easy.radius * 0.2 - 1e-9)
      for (let i = 0; i < target.footprint.length; i++) {
        const a = target.footprint[i], b = target.footprint[(i + 1) % target.footprint.length]
        assert.ok(a && b)
        const edge = greatCircle(a, b)
        for (const t of [0, 0.25, 0.5, 0.75, 1]) assert.ok(separation(easy.center, edge.at(t)) <= easy.radius * 0.9 + 1e-9)
      }
      for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
        assert.ok(width && height)
        assert.ok(capFov(easy.radius, width, height) < capFov(medium.radius, width, height))
      }
    }
    assert.equal(centers.size, 32)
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

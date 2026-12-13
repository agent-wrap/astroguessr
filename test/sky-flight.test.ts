import { expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { test } from "node:test"
import { readFileSync } from "node:fs"
import { offset, separation } from "../src/astro.js"
import { decodeCatalog, type Point } from "../src/catalog.js"
import { capFov, difficulties, difficultyLabels, requiresDistance, searchCap, type Difficulty } from "../src/sky-difficulty.js"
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
      assert.ok(Math.abs(easy.radius - 4.05) < 1e-12)
      assert.equal(medium.radius, 18)
      assert.ok(Math.abs(hard.radius - 51.75) < 1e-12)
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
      assert.notEqual(Math.round(separation(easy.center, target) / easy.radius * 1e6),
        Math.round(separation(medium.center, target) / medium.radius * 1e6))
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
      assert.ok(easy.radius >= Math.max(3, field * 3.6) * 1.35)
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

await test("the wider Easy guides stay off center on every catalog exposure", () => {
  const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))
  const rounds = expectSuccess(mergeSupplementalCatalog(read("../public/supplemental-rounds.json"), expectSuccess(decodeCatalog(read("../public/rounds.json")))))
  assert.equal(rounds.length, 19)
  assert.deepEqual(difficulties.map(id => difficultyLabels[id]), ["Easy", "Medium", "Hard", "Hardcore", "Singularity"])
  for (const target of rounds) {
    const centers = new Set<string>()
    for (let n = 0; n < 32; n++) {
      const seed = `easy-flight-${n}`
      const challenge: { difficulty: "Guided"; seed: string } = { difficulty: "Guided", seed }
      const easy = searchCap(challenge, target.id, target.center, target.footprint)
      const medium = searchCap({ difficulty: "Easy", seed }, target.id, target.center, target.footprint)
      assert.ok(easy && medium)
      assert.ok(easy.radius < medium.radius)
      assert.ok(easy.openingRadius >= easy.radius)
      centers.add(easy.center.join(","))
      const offset = separation(easy.center, target.center)
      assert.ok(offset >= easy.radius * 0.2 - 1e-9)
      assert.ok(offset <= easy.radius * 0.78 + 1e-9)
      for (const [i, a] of target.footprint.entries()) {
        const b = target.footprint[(i + 1) % target.footprint.length]
        assert.ok(b)
        const edge = greatCircle(a, b)
        for (const t of [0, .25, .5, .75, 1]) {
          assert.ok(separation(easy.center, edge.at(t)) <= easy.radius * .9 + 1e-9, `${target.name} (${seed})`)
        }
      }
      for (const [width, height] of [[1440, 900], [390, 844], [320, 568]]) {
        assert.ok(width && height)
        assert.ok(capFov(easy.radius, width, height) <= capFov(easy.openingRadius, width, height))
        assert.ok(capFov(easy.openingRadius, width, height) < capFov(medium.openingRadius, width, height))
      }
    }
    assert.equal(centers.size, 32)
  }

})

await test("Easy grows the captured baseline radius and offset fivefold at RA wrap and both poles", () => {
  const fixtures: readonly (readonly [string, string, Point, readonly Point[], number, Point])[] = [
    ["legacy-replay", "wrap", [359.8, 67.1], [[359.6, 67.01], [0.25, 67.2]], 0.510568561973964, [359.4844203290411, 67.05903429445321]],
    ["edge-pole", "north", [12, 90], [], 0.275, [278.1384152993574, 89.85671567206501]],
    ["space", "south", [340, -90], [], 0.275, [348.56964397244104, -89.9412970929066]],
  ]
  for (const [seed, id, target, footprint, oldRadius, oldCenter] of fixtures) {
    const cap = searchCap({ difficulty: "Guided", seed }, id, target, footprint)
    assert.ok(cap)
    const oldOffset = separation(target, oldCenter)
    assert.ok(Math.abs(cap.radius - oldRadius * 5) < 1e-14)
    assert.equal(cap.openingRadius, cap.radius)
    assert.ok(Math.abs(separation(cap.center, target) - oldOffset * 5) < 1e-10)
    assert.ok(Math.abs(separation(cap.center, oldCenter) - oldOffset * 4) < 1e-10)
    for (const t of [0, 0.17, 0.38, 0.6, 0.93, 1]) {
      assert.ok(Math.abs(separation(cap.at(t), cap.center) - cap.radius) < 1e-10)
    }
  }
})

await test("rotated footprints fit for every guided tier across RA wrap and both poles", () => {
  const targets: readonly Point[] = [[359.93, 0.15], [12, 90], [340, -90]]
  for (const center of targets) {
    const footprint = [offset(center, -.8, .5), offset(center, .6, 1.1),
      offset(center, .8, -.5), offset(center, -.6, -1.1)]
    for (let n = 0; n < 64; n++) {
      let previous = 0
      for (const difficulty of difficulties) {
        const cap = searchCap({ difficulty, seed: `rotated-${n}` }, "rotated-footprint", center, footprint)
        if (difficulty === "Hardcore") {
          assert.equal(cap, undefined)
          continue
        }
        assert.ok(cap && cap.radius > previous && cap.openingRadius >= cap.radius)
        const offset = separation(cap.center, center)
        assert.ok(offset >= cap.radius * .2 - 1e-10)
        for (const [i, a] of footprint.entries()) {
          const b = footprint[(i + 1) % footprint.length]
          assert.ok(b)
          const edge = greatCircle(a, b)
          for (const t of [0, .125, .25, .5, .75, .875, 1]) {
            assert.ok(separation(cap.center, edge.at(t)) <= .9 * cap.radius + 1e-9)
          }
        }
        previous = cap.radius
      }
    }
  }
})

await test("Easy scales the nominal cap, not the old footprint-expanded cap", () => {
  const center: Point = [359.93, 0.15]
  const footprint = [offset(center, -.8, .5), offset(center, .6, 1.1),
    offset(center, .8, -.5), offset(center, -.6, -1.1)]
  const cap = searchCap({ difficulty: "Guided", seed: "rotated-0" }, "rotated-footprint", center, footprint)
  assert.ok(cap)
  const oldNominal = 1.1902795322860515
  const oldExpanded = 1.6995988374856132
  const oldCenter: Point = [0.0821313608867058, -0.21267150652725314]
  const ratio = 5 * oldNominal / oldExpanded
  const oldOffset = separation(center, oldCenter)
  assert.ok(Math.abs(cap.radius - 5 * oldNominal) < 1e-9)
  assert.ok(Math.abs(separation(cap.center, center) - oldOffset * ratio) < 1e-9)
  assert.ok(Math.abs(separation(cap.center, oldCenter) - oldOffset * (ratio - 1)) < 1e-9)
})

await test("only the three highest visible difficulties require a distance estimate", () => {
  assert.deepEqual(difficulties.map(requiresDistance), [false, false, true, true, true])
})

await test("higher guided tiers scale the captured radii and offsets without changing bearings or labels", () => {
  const expected: readonly (readonly [Difficulty, string, Point, number, number])[] = [
    ["Easy", "Medium", [3.086858482935554, 68.74558994477307], 4.794808091230202, 1.35],
    ["Medium", "Hard", [23.14296567965465, 63.71705913122651], 18.140914159652855, 1.2],
    ["Hard", "Hardcore", [353.5443566582807, 42.84952139726884], 48.589616182460404, 1.15],
  ]
  for (const [id, label, center, radius, scale] of expected) {
    assert.equal(difficultyLabels[id], label)
    const target: Point = [359.8, 67.1]
    const cap = searchCap({ difficulty: id, seed: "legacy-replay" }, "wrap", target, [[359.6, 67.01], [0.25, 67.2]])
    const previousOffset = separation(target, center)
    assert.ok(cap && Math.abs(cap.radius - radius * scale) < 1e-9)
    assert.ok(Math.abs(separation(cap.center, target) - previousOffset * scale) < 1e-9)
    assert.ok(Math.abs(separation(cap.center, center) - previousOffset * (scale - 1)) < 1e-9)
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

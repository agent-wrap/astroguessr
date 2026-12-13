import assert from "node:assert/strict"
import { test } from "node:test"
import { greatCircle, formatSeparation, guessFramePoint, openingFov, signedRoll, targetImageRoll } from "../src/sky-geometry.js"
import { separation } from "../src/astro.js"
import type { Point } from "../src/catalog.js"

await test("shortest sky path crosses RA zero rather than the opposite hemisphere", () => {
  const arc = greatCircle([350, 0], [10, 0])
  assert.ok(Math.abs(arc.angle - 20) < 1e-10)
  assert.ok(separation(arc.at(0.5), [0, 0]) < 1e-10)
})

await test("sky path preserves its endpoints and spherical distance at the poles and antipodes", () => {
  const pairs: readonly (readonly [Point, Point])[] = [
    [[40, 84], [220, 84]],
    [[0, 90], [0, -90]],
    [[43, -30], [223, 30]],
    [[1, -23], [180.9999, 23]],
    [[12, 26], [12, 26]],
  ]
  for (const [start, end] of pairs) {
    const arc = greatCircle(start, end)
    assert.deepEqual(arc.at(0), start)
    assert.deepEqual(arc.at(1), end)
    assert.ok(Math.abs(arc.angle - separation(start, end)) < 2e-6)
    for (const fraction of [0.25, 0.5, 0.75]) {
      const point = arc.at(fraction)
      assert.ok(point.every(Number.isFinite))
      assert.ok(Math.abs(separation(start, point) - arc.angle * fraction) < 1e-8)
      assert.ok(Math.abs(separation(end, point) - arc.angle * (1 - fraction)) < 1e-8)
    }
  }
})

await test("comparison formats degrees, arcminutes, and arcseconds; roll wraps continuously", () => {
  assert.equal(formatSeparation(30.252), "30.25°")
  assert.equal(formatSeparation(0.5), "30′")
  assert.equal(formatSeparation(0.001), "3.6″")
  assert.equal(formatSeparation(0), "0″")
  assert.equal(formatSeparation(greatCircle([0, 90], [180, 90]).angle), "0″")
  assert.equal(signedRoll(181), -179)
  assert.equal(signedRoll(-181), 179)
})

await test("Target uses an absolute Aladin roll, including north-up and wraparound", () => {
  assert.equal(targetImageRoll(undefined), undefined)
  assert.equal(targetImageRoll(0), 0)
  assert.equal(targetImageRoll(90), -90)
  assert.equal(targetImageRoll(179), -179)
  assert.equal(targetImageRoll(180), -180)
  assert.equal(targetImageRoll(181), 179)
  assert.equal(targetImageRoll(359.75), 0.25)
})

await test("guessed image UV centers on the player pin with north up and east on the left", () => {
  assert.ok(separation(guessFramePoint([12, 0], [10, 6], 0, .5, .5), [12, 0]) < 1e-10)
  assert.ok(separation(guessFramePoint([12, 0], [10, 6], 0, 0, .5), [17, 0]) < 1e-10)
  assert.ok(separation(guessFramePoint([12, 0], [10, 6], 0, .5, 0), [12, 3]) < 1e-10)
  assert.ok(separation(guessFramePoint([12, 0], [10, 6], 90, .5, 0), [9, 0]) < 1e-10)
  assert.ok(separation(guessFramePoint([12, 0], [10, 6], 90, 0, .5), [12, 5]) < 1e-10)
})

await test("guessed frame preserves edge-to-edge angular size under roll near the pole and RA wrap", () => {
  const center: Point = [359.9, 87]
  const size: Point = [4, 5]
  for (const roll of [0, 37, -179]) {
    const left = guessFramePoint(center, size, roll, 0, .5)
    const right = guessFramePoint(center, size, roll, 1, .5)
    const top = guessFramePoint(center, size, roll, .5, 0)
    const bottom = guessFramePoint(center, size, roll, .5, 1)
    assert.ok(Math.abs(separation(left, right) - 4) < 1e-10)
    assert.ok(Math.abs(separation(top, bottom) - 5) < 1e-10)
    assert.ok([left, right, top, bottom].every(point => point[0] >= 0 && point[0] < 360))
  }
})

await test("the opening sky view tightens on tall viewports and stays wide on desktops", () => {
  const portrait = openingFov(390, 844)
  const wide = openingFov(1440, 900)
  assert.ok(portrait > 60 && portrait < 75)
  assert.ok(wide > 180 && wide < 210)
  assert.equal(openingFov(780, 1688), portrait)
})

import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { test } from "node:test"
import type { Result } from "effect"
import type { Point } from "../src/catalog.js"
import { calculateRangeDiagram, compareReveal } from "../src/range-diagram.js"

function close(actual: number, expected: number, tolerance = 1e-9) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} should be within ${tolerance} of ${expected}`)
}

function length(origin: Point, point: Point) {
  return Math.hypot(point[0] - origin[0], point[1] - origin[1])
}

function diagramAngle({ observer, guessEnd, targetEnd }: Result.Result.Success<ReturnType<typeof calculateRangeDiagram>>) {
  const ax = guessEnd[0] - observer[0], ay = guessEnd[1] - observer[1]
  const bx = targetEnd[0] - observer[0], by = targetEnd[1] - observer[1]
  return Math.atan2(Math.abs(ax * by - ay * bx), ax * bx + ay * by) * 180 / Math.PI
}

await test("face-on projection preserves angular separation in both RA and Dec", () => {
  const meridian = expectSuccess(calculateRangeDiagram({ point: [10, 35], rangeLy: 7 }, { point: [10, -30], rangeLy: 9 }))
  close(diagramAngle(meridian), 65)
  const equator = expectSuccess(calculateRangeDiagram({ point: [359, 0], rangeLy: 7 }, { point: [1, 0], rangeLy: 9 }))
  close(diagramAngle(equator), 2)
  const inclined = expectSuccess(calculateRangeDiagram({ point: [45, 45], rangeLy: 7 }, { point: [135, 45], rangeLy: 9 }))
  close(diagramAngle(inclined), 60)
  close(length(inclined.observer, inclined.guessEnd) / length(inclined.observer, inclined.targetEnd), 7 / 9)
  assert.equal(inclined.exponent, 1)
})

await test("aligned, tiny and antipodal sightlines preserve their honest geometry", () => {
  const sightline = { point: [47, -25] satisfies Point, rangeLy: 42 }
  const aligned = expectSuccess(calculateRangeDiagram(sightline, sightline))
  assert.deepEqual(aligned.guessEnd, aligned.targetEnd)
  assert.equal(aligned.angleDeg, 0)
  const tiny = expectSuccess(calculateRangeDiagram({ point: [0, 0], rangeLy: 2 }, { point: [0, 1e-7], rangeLy: 2 }))
  close(diagramAngle(tiny), 1e-7, 1e-12)
  const antipodal = expectSuccess(calculateRangeDiagram(sightline, { point: [227, 25], rangeLy: 42 }))
  close(diagramAngle(antipodal), 180)
  close(antipodal.guessEnd[1], antipodal.targetEnd[1])
})

await test("huge ratios use one visible monotonic radial scale for either order", () => {
  const near = { point: [0, 0] satisfies Point, rangeLy: 4e-8 }
  const far = { point: [70, 0] satisfies Point, rangeLy: 46.3e9 }
  const forward = expectSuccess(calculateRangeDiagram(near, far))
  const reverse = expectSuccess(calculateRangeDiagram(far, near))
  close(diagramAngle(forward), 70)
  assert.ok(forward.exponent > 0 && forward.exponent < 1)
  assert.equal(forward.exponent, reverse.exponent)
  const nearRadius = length(forward.observer, forward.guessEnd)
  const farRadius = length(forward.observer, forward.targetEnd)
  assert.ok(nearRadius >= 15 && farRadius > nearRadius)
  close(nearRadius / farRadius, (near.rangeLy / far.rangeLy) ** forward.exponent)
  close(length(reverse.observer, reverse.targetEnd), nearRadius)
  close(length(reverse.observer, reverse.guessEnd), farRadius)
  expectFailure(calculateRangeDiagram({ ...near, rangeLy: 0 }, far), RangeError)
})

await test("reveal uses signed range error, real direction coordinates and exact scored points", () => {
  const input = {
    guess: { point: [15, -30] satisfies Point, rangeLy: 8e3 },
    target: { point: [0, 45] satisfies Point, rangeLy: 2e3 },
    angleDeg: 76.2, skyPoints: 4120, rangePoints: 682,
  }
  const farther = expectSuccess(compareReveal(input))
  assert.deepEqual(farther.guess, { ra: "01h 00m 00s", dec: "−30° 00′ 00″", range: "8 kly", rangeLy: 8000 })
  assert.deepEqual(farther.target, { ra: "00h 00m 00s", dec: "+45° 00′ 00″", range: "2 kly", rangeLy: 2000 })
  assert.equal(farther.angularMiss, "76.2°")
  assert.equal(farther.rangeDeltaLy, 6000)
  assert.equal(farther.ratio, 4)
  assert.equal(farther.rangeMiss, "6 kly farther than target")
  assert.equal(farther.rangeFactor, "Guess is 4× the target range")
  assert.equal(farther.scale, "Compressed ranges")
  assert.equal(farther.points, "Sky 4,120 / 5,000 · Range 682 / 5,000")
  const nearer = expectSuccess(compareReveal({ ...input, guess: input.target, target: input.guess }))
  assert.equal(nearer.rangeDeltaLy, -6000)
  assert.equal(nearer.ratio, 0.25)
  assert.equal(nearer.rangeMiss, "6 kly nearer than target")
  assert.equal(nearer.rangeFactor, "Target is 4× your guessed range")
  const exact = expectSuccess(compareReveal({ ...input, guess: input.target, angleDeg: 0 }))
  assert.equal(exact.angularMiss, "0°")
  assert.equal(exact.rangeMiss, "Exact match")
  assert.equal(exact.rangeFactor, "Same range (1×)")
  assert.equal(exact.scale, "Linear ranges")
})

await test("near-equal distances remain distinguishable in text", () => {
  const comparison = expectSuccess(compareReveal({
    guess: { point: [0, 0], rangeLy: 1.000000001 },
    target: { point: [0, 0], rangeLy: 1 },
    angleDeg: 0, skyPoints: 5000, rangePoints: 5000,
  }))
  assert.equal(comparison.guess.range, "1.000000001 ly")
  assert.equal(comparison.target.range, "1 ly")
  assert.match(comparison.rangeMiss, /farther/)
  assert.match(comparison.rangeFactor, /1\.000000001×/)
})

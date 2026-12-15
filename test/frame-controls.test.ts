import assert from "node:assert/strict"
import { test } from "node:test"
import { defaultRevealOpacity, nextObservationOpacity, positionFrameControl, projectedFrame } from "../src/frame-controls.js"

await test("projects the image perimeter, not just the four corners", () => {
  assert.deepEqual(projectedFrame(p => p, (u, v) => [100 + u * 80, 200 + v * 40 + 10 * Math.sin(Math.PI * u)]),
    [100, 200, 180, 250])
})

await test("centers the slider immediately below a visible frame", () => {
  assert.deepEqual(positionFrameControl(360, 780, [232, 66], [[0, 0, 360, 53], [0, 731, 360, 780]], [66, 278, 294, 503]),
    { position: [64, 511], attached: true })
})

await test("keeps the slider clear of the sheet and action row when the image fills the sky", () => {
  const placed = positionFrameControl(740, 360, [232, 66], [[0, 0, 740, 53], [400, 53, 740, 310], [0, 310, 740, 360]],
    [-20, -20, 760, 380])
  assert.ok(placed)
  assert.equal(placed.attached, false)
  const [x, y] = placed.position
  assert.ok(x >= 8 && y >= 53 && x + 232 <= 400 && y + 66 <= 310)
})

await test("uses the sky lane if the projected image leaves the viewport", () => {
  assert.deepEqual(positionFrameControl(360, 780, [232, 66], [[0, 731, 360, 780]], [400, 400, 500, 600]),
    { position: [64, 657], attached: false })
})

await test("turning the image off keeps its prior value for the next activation", () => {
  assert.equal(nextObservationOpacity(42, 42), 0)
  assert.equal(nextObservationOpacity(0, 42), 42)
  assert.equal(nextObservationOpacity(0, 0), defaultRevealOpacity)
  assert.equal(defaultRevealOpacity, 50)
})

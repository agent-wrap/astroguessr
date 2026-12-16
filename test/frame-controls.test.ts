import assert from "node:assert/strict"
import { test } from "node:test"
import { defaultRevealOpacity, frameControlWidth, nextObservationOpacity, observationOpacityInput, positionFrameControl, projectedFrame, type FrameBounds } from "../src/frame-controls.js"

await test("projects the image perimeter, not just the four corners", () => {
  assert.deepEqual(projectedFrame(p => p, (u, v) => [100 + u * 80, 200 + v * 40 + 10 * Math.sin(Math.PI * u)]),
    [100, 200, 180, 250])
})

await test("caps the whole opacity plate at visible frame width and leaves tiny frames to Camera", () => {
  const widthAt = (width: number, shown = false) => frameControlWidth(360, shown, [10, 80, 10 + width, 210])
  assert.equal(frameControlWidth(360, false), undefined)
  assert.equal(widthAt(44), undefined)
  assert.equal(widthAt(79.9, true), undefined)
  assert.equal(widthAt(82, true), 82)
  assert.equal(widthAt(83), undefined)
  assert.equal(widthAt(84), 84)
  assert.equal(widthAt(91.9), 91)
  assert.equal(widthAt(212.1), 212)
  assert.equal(widthAt(244), 232)
  assert.equal(frameControlWidth(360, true, [-100, 80, 110, 210]), 110)
  assert.equal(frameControlWidth(220, false, [-20, 80, 300, 210]), 204)
  assert.equal(frameControlWidth(360, true, [400, 80, 500, 210]), undefined)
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

await test("places the slider below a centered target in the clear area beside Details", () => {
  assert.deepEqual(positionFrameControl(360, 740, [232, 68],
    [[0, 0, 360, 62], [0, 493, 360, 740]], [139, 333, 221, 407]),
  { position: [64, 415], attached: true })
  assert.deepEqual(positionFrameControl(740, 360, [232, 68],
    [[0, 0, 740, 56], [0, 56, 244, 360], [0, 305, 740, 360]], [318, 128, 422, 218]),
  { position: [254, 226], attached: true })
})

await test("aligns a wide-screen Gallery control between Browse and Selection", () => {
  assert.deepEqual(positionFrameControl(1280, 800, [232, 54],
    [[15, 75, 340, 780], [960, 440, 1260, 780]], [410, 225, 870, 575]),
  { position: [524, 583], attached: true })
})

await test("keeps a compact Gallery control reachable when Selection covers its attachment point", () => {
  const frame: FrameBounds = [77, 285, 313, 594]
  assert.deepEqual(positionFrameControl(390, 844, [232, 54],
    [[0, 0, 390, 56], [0, 581, 390, 844]], frame),
  { position: [79, 223], attached: false })
})

await test("turning the image off keeps its prior value for the next activation", () => {
  assert.equal(nextObservationOpacity(true, 42), 0)
  assert.equal(nextObservationOpacity(false, 42), 42)
  assert.equal(nextObservationOpacity(false, 0), defaultRevealOpacity)
  assert.equal(defaultRevealOpacity, 50)
})

await test("dragging through zero keeps the control active until the value is committed", () => {
  const zeroPreview = observationOpacityInput(0, 56, false)
  assert.deepEqual(zeroPreview, { blendOpacity: 0, lastBlendOpacity: 56, observationOn: true })
  assert.deepEqual(observationOpacityInput(37, zeroPreview.lastBlendOpacity, true),
    { blendOpacity: 37, lastBlendOpacity: 37, observationOn: true })
  const zeroCommit = observationOpacityInput(0, zeroPreview.lastBlendOpacity, true)
  assert.deepEqual(zeroCommit, { blendOpacity: 0, lastBlendOpacity: 56, observationOn: false })
  assert.equal(nextObservationOpacity(zeroCommit.observationOn, zeroCommit.lastBlendOpacity), 56)
})

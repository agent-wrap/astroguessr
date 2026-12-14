import assert from "node:assert/strict"
import { test } from "node:test"
import { fitTourSky, placeTourTip } from "../src/tour-spotlight.js"

const tip = { width: 265, height: 149 }

await test("the guide stays alongside a live drawer in short landscape", () => {
  assert.deepEqual(placeTourTip({ left: 282, top: 75, right: 560, bottom: 285 }, tip, { width: 568, height: 320 }), {
    left: 9, top: 105.5,
  })
})

await test("a narrow portrait guide fits above or below without covering its pane", () => {
  const viewport = { width: 320, height: 568 }
  assert.deepEqual(placeTourTip({ left: 8, top: 110, right: 312, bottom: 382 }, tip, viewport), { left: 27.5, top: 390 })
  assert.deepEqual(placeTourTip({ left: 104, top: 337, right: 308, bottom: 468 }, tip, viewport), { left: 47, top: 180 })
})

await test("the landscape Aim coachmark leaves the real sky center clear", () => {
  const viewport = { width: 568, height: 320 }
  const camera = { left: 354, top: 89, right: 558, bottom: 210 }
  const aim = { left: 244, top: 120, right: 324, bottom: 200 }
  const size = { width: 228, height: 190 }
  const position = placeTourTip(camera, size, viewport, aim)
  assert.deepEqual(position, { left: 8, top: 54.5 })
  const guide = { ...position, right: position.left + size.width, bottom: position.top + size.height }
  const lock = { left: 10, top: 118, right: 265, bottom: 281 }
  const coords = { left: 302, top: 124, right: 350, bottom: 157 }
  const sky = fitTourSky(aim, viewport, [camera, guide, lock, coords])
  assert.deepEqual(sky, [
    { left: 265, top: 112, right: 302, bottom: 208 },
    { left: 350, top: 112, right: 354, bottom: 208 },
    { left: 302, top: 112, right: 350, bottom: 124 },
    { left: 302, top: 157, right: 350, bottom: 208 },
    { left: 236, top: 112, right: 265, bottom: 118 },
  ])
})

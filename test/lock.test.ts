import assert from "node:assert/strict"
import { test } from "node:test"
import { Option } from "effect"
import { maxLog, minLog } from "../src/astro.js"
import { type Point } from "../src/catalog.js"
import { initialRange, lockedGuess, reviseRange } from "../src/lock.js"

const point: Point = [23, -42]
const placed = Option.some(point)

await test("locking requires a pin and an explicitly confirmed range", () => {
  const accepted = { ...initialRange, accepted: true }
  assert.equal(lockedGuess(Option.none(), initialRange), undefined)
  assert.equal(lockedGuess(placed, initialRange), undefined)
  assert.equal(lockedGuess(Option.none(), accepted), undefined)
  assert.deepEqual(lockedGuess(placed, accepted), { pin: point, lightYears: 1000 })
})

await test("editing a confirmed range requires a fresh confirmation", () => {
  const range = reviseRange({ ...initialRange, accepted: true }, 4)
  assert.equal(lockedGuess(placed, range), undefined)
  assert.deepEqual(lockedGuess(placed, { ...range, accepted: true }), { pin: point, lightYears: 10_000 })
})

await test("invalid range input preserves the last valid value and acceptance", () => {
  const range = { log: 3, accepted: true }
  assert.deepEqual(reviseRange(range, Number.NaN), range)
  assert.deepEqual(reviseRange(range, Infinity), range)
  assert.deepEqual(reviseRange(range, minLog - 1), { log: minLog, accepted: false })
  assert.deepEqual(reviseRange(range, maxLog + 1), { log: maxLog, accepted: false })
})

import assert from "node:assert/strict"
import { test } from "node:test"
import { Option } from "effect"
import { maxLog, minLog } from "../src/astro.js"
import { type Point } from "../src/catalog.js"
import { acceptRangeInput, initialRange, lockedGuess } from "../src/lock.js"

const point: Point = [23, -42]
const placed = Option.some(point)

await test("locking requires a pin and an estimate, not the untouched preview", () => {
  const accepted = { ...initialRange, accepted: true }
  assert.equal(lockedGuess(Option.none(), initialRange), undefined)
  assert.equal(lockedGuess(placed, initialRange), undefined)
  assert.equal(lockedGuess(Option.none(), accepted), undefined)
  assert.deepEqual(lockedGuess(placed, accepted), { pin: point, lightYears: 1000 })
})

await test("moving the range provides an estimate and each further move retains the latest value", () => {
  const range = acceptRangeInput(initialRange, 4)
  assert.deepEqual(lockedGuess(placed, range), { pin: point, lightYears: 10_000 })
  assert.deepEqual(lockedGuess(placed, acceptRangeInput(range, 5)), { pin: point, lightYears: 100_000 })
})

await test("invalid range input preserves the last valid value and acceptance", () => {
  const range = { log: 3, accepted: true }
  assert.deepEqual(acceptRangeInput(initialRange, Number.NaN), initialRange)
  assert.deepEqual(acceptRangeInput(range, Infinity), range)
  assert.deepEqual(acceptRangeInput(range, minLog - 1), { log: minLog, accepted: true })
  assert.deepEqual(acceptRangeInput(range, maxLog + 1), { log: maxLog, accepted: true })
})

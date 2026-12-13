import { Option } from "effect"
import { maxLog, minLog } from "./astro.js"
import { type Point } from "./catalog.js"

export const initialRange = { log: 3, accepted: false }

export function acceptRangeInput(range: typeof initialRange, value: number) {
  if (!Number.isFinite(value)) return range
  return { log: Math.min(maxLog, Math.max(minLog, value)), accepted: true }
}

export function lockedGuess(pin: Option.Option<Point>, range: typeof initialRange) {
  if (Option.isNone(pin) || !range.accepted) return undefined
  return { pin: pin.value, lightYears: 10 ** range.log }
}

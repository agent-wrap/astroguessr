import { Schema } from "effect"
import { maxLog, minLog, separation, wrap, vector, type Vector } from "./astro.js"
import type { Point } from "./catalog.js"

// These IDs enter the guide seed and saved results; changing a label must not change a challenge.
export const difficulties: readonly ["Guided", "Easy", "Medium", "Hard", "Hardcore"] = ["Guided", "Easy", "Medium", "Hard", "Hardcore"]
export const DifficultySchema = Schema.Literals(difficulties)
export type Difficulty = typeof DifficultySchema.Type
export const difficultyLabels = {
  Guided: "Easy", Easy: "Medium", Medium: "Hard", Hard: "Hardcore", Hardcore: "Singularity",
}
export interface SkyDifficulty {
  readonly difficulty: Difficulty
  readonly seed: string
}
export interface SkyCap {
  readonly center: Point
  readonly radius: number
  readonly openingRadius: number
  at(fraction: number): Point
}

const rad = Math.PI / 180
function skyPoint(origin: Point, bearing: number, distance: number): Point {
  const [x, y, z] = vector(origin)
  const ra = origin[0] * rad, dec = origin[1] * rad
  const east: Vector = [-Math.sin(ra), Math.cos(ra), 0]
  const north: Vector = [-Math.cos(ra) * Math.sin(dec), -Math.sin(ra) * Math.sin(dec), Math.cos(dec)]
  const d = Math.cos(distance), e = Math.sin(distance) * Math.sin(bearing), n = Math.sin(distance) * Math.cos(bearing)
  const [a, b, c] = [x * d + east[0] * e + north[0] * n, y * d + east[1] * e + north[1] * n, z * d + east[2] * e + north[2] * n]
  return [wrap(Math.atan2(b, a) / rad), Math.atan2(c, Math.hypot(a, b)) / rad]
}

function seeded(material: string) {
  let state = 2166136261
  for (let i = 0; i < material.length; i++) state = Math.imul(state ^ material.charCodeAt(i), 16777619)
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ state >>> 15, state | 1)
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61)
    return ((mixed ^ mixed >>> 14) >>> 0) / 4294967296
  }
}

const radiusPolicy = {
  Guided: { floor: 0.55, growth: 1.05, room: 1.9 },
  Easy: { floor: 3, growth: 4, room: 3.6 },
  Medium: { floor: 15, growth: 7, room: 4.2 },
  Hard: { floor: 45, growth: 8, room: 5 },
}

export function searchCap({ difficulty, seed }: SkyDifficulty, roundId: string, target: Point, footprint: readonly Point[] = []): SkyCap | undefined {
  if (difficulty === "Hardcore") return
  const fieldRadius = footprint.reduce((furthest, corner) => Math.max(furthest, separation(target, corner)), 0)
  const { floor, growth, room } = radiusPolicy[difficulty]
  const priorRadius = Math.max(floor + growth * Math.sqrt(fieldRadius), room * fieldRadius)
  const random = seeded(JSON.stringify([seed, roundId, difficulty]))
  const bearing = random() * 2 * Math.PI
  // Compute the legacy offset before shrinking Guided so replay keeps its bearing and relative offset.
  const maxOffset = Math.min(priorRadius * 0.78, priorRadius * 0.9 - fieldRadius)
  const inner = Math.cos(priorRadius * rad * 0.2)
  const outer = Math.cos(maxOffset * rad)
  const distance = Math.acos(inner + random() * (outer - inner))
  let radius = priorRadius, openingRadius = priorRadius, offset = distance
  if (difficulty === "Guided") {
    radius /= 10
    offset /= 10
    openingRadius = radius * 3
  }
  const center = skyPoint(target, bearing, offset)
  return { center, radius, openingRadius, at: fraction => skyPoint(center, fraction * 2 * Math.PI, radius * rad) }
}

export function distanceGuide({ difficulty, seed }: SkyDifficulty, roundId: string, targetDistanceLy: number):
  { readonly min: number; readonly max: number } | undefined {
  if (difficulty !== "Guided") return
  const targetLog = Math.log10(targetDistanceLy)
  if (!Number.isFinite(targetLog) || targetLog < minLog || targetLog > maxLog) return
  const width = (maxLog - minLog) / 10, step = width / 4
  const random = seeded(JSON.stringify([seed, roundId, "distance-guide"]))
  // Endpoints come from a seeded grid, not from adding a reversible offset to the true range.
  const origin = minLog + random() * step
  const lastStart = maxLog - width
  const start = (inset: number) => Math.max(minLog, Math.min(lastStart,
    origin + Math.floor((targetLog - inset * width - origin) / step) * step))
  let inset = 1 / 8
  if (random() < 0.5) inset = 5 / 8
  let min = start(inset)
  // At a global edge, clamping can center the target; try the opposite side of the window.
  if (Math.abs((targetLog - min) / width - 0.5) < 1 / 16) {
    min = start(3 / 4 - inset)
  }
  let max = min + width
  if (min === lastStart) max = maxLog
  return { min, max }
}

export function capFov(radius: number, width: number, height: number) {
  // The projected cap is nearly circular, so fit the shorter viewport axis.
  const scale = Math.max(1, width / Math.max(1, height)) / 0.73
  return 8 * Math.asin(Math.min(Math.SQRT1_2, Math.sin(radius * rad / 4) * scale)) / rad
}

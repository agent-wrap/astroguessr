import { Schema } from "effect"
import { separation, wrap, vector, type Vector } from "./astro.js"
import type { Point } from "./catalog.js"

// These IDs enter the guide seed and saved results; changing a label must not change a challenge.
export const difficulties: readonly ["Guided", "Easy", "Medium", "Hard", "Hardcore"] = ["Guided", "Easy", "Medium", "Hard", "Hardcore"]
export const DifficultySchema = Schema.Literals(difficulties)
export type Difficulty = typeof DifficultySchema.Type
export const difficultyLabels = {
  Guided: "Easy", Easy: "Medium", Medium: "Hard", Hard: "Hardcore", Hardcore: "Singularity",
}
export function requiresDistance(difficulty: Difficulty) {
  return difficulty !== "Guided" && difficulty !== "Easy"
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
  Guided: { floor: 0.55, growth: 1.05, room: 1.9, scale: 5 / 2 },
  Easy: { floor: 3, growth: 4, room: 3.6, scale: 1.35 },
  Medium: { floor: 15, growth: 7, room: 4.2, scale: 1.2 },
  Hard: { floor: 45, growth: 8, room: 5, scale: 1.15 },
}
const footprintLimit = 0.9

export function searchCap({ difficulty, seed }: SkyDifficulty, roundId: string, target: Point, footprint: readonly Point[] = []): SkyCap | undefined {
  if (difficulty === "Hardcore") return
  const fieldRadius = footprint.reduce((furthest, corner) => Math.max(furthest, separation(target, corner)), 0)
  const { floor, growth, room, scale } = radiusPolicy[difficulty]
  const baseRadius = Math.max(floor + growth * Math.sqrt(fieldRadius), room * fieldRadius)
  const random = seeded(JSON.stringify([seed, roundId, difficulty]))
  const bearing = random() * 2 * Math.PI
  // Easy previously halved this base cap. Scaling the original draw keeps its bearing and relative offset.
  const maxOffset = Math.min(baseRadius * 0.78, baseRadius * footprintLimit - fieldRadius)
  const inner = Math.cos(baseRadius * rad * 0.2)
  const outer = Math.cos(maxOffset * rad)
  // The base offset reserves the entire field radius. Scaling both by at least one preserves that clearance.
  const radius = baseRadius * scale
  const center = skyPoint(target, bearing, Math.acos(inner + random() * (outer - inner)) * scale)
  return { center, radius, openingRadius: radius, at: fraction => skyPoint(center, fraction * 2 * Math.PI, radius * rad) }
}

export function capFov(radius: number, width: number, height: number) {
  // The projected cap is nearly circular, so fit the shorter viewport axis.
  const scale = Math.max(1, width / Math.max(1, height)) / 0.73
  return 8 * Math.asin(Math.min(Math.SQRT1_2, Math.sin(radius * rad / 4) * scale)) / rad
}

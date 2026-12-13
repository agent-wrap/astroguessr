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
  Guided: { floor: 0.55, growth: 1.05, room: 1.9 },
  Easy: { floor: 3, growth: 4, room: 3.6 },
  Medium: { floor: 15, growth: 7, room: 4.2 },
  Hard: { floor: 45, growth: 8, room: 5 },
}
const footprintLimit = 0.9

export function searchCap({ difficulty, seed }: SkyDifficulty, roundId: string, target: Point, footprint: readonly Point[] = []): SkyCap | undefined {
  if (difficulty === "Hardcore") return
  const fieldRadius = footprint.reduce((furthest, corner) => Math.max(furthest, separation(target, corner)), 0)
  const { floor, growth, room } = radiusPolicy[difficulty]
  const priorRadius = Math.max(floor + growth * Math.sqrt(fieldRadius), room * fieldRadius)
  const random = seeded(JSON.stringify([seed, roundId, difficulty]))
  const bearing = random() * 2 * Math.PI
  // Compute the legacy offset before shrinking Guided so replay keeps its bearing and relative offset.
  const maxOffset = Math.min(priorRadius * 0.78, priorRadius * footprintLimit - fieldRadius)
  const inner = Math.cos(priorRadius * rad * 0.2)
  const outer = Math.cos(maxOffset * rad)
  const distance = Math.acos(inner + random() * (outer - inner))
  let radius = priorRadius, offset = distance
  if (difficulty === "Guided") {
    radius /= 2
    offset /= 2
  }
  let center = skyPoint(target, bearing, offset)
  const fits = (origin: Point, size: number) => footprint.every(corner =>
    separation(origin, corner) <= size * footprintLimit)
  if (!fits(center, radius)) {
    const offsetFraction = offset / (radius * rad)
    const atRadius = (size: number) => skyPoint(target, bearing, size * rad * offsetFraction)
    // The triangle inequality gives a fitting upper bound. For these small caps,
    // fitting every corner also fits their great-circle edges and the interior.
    let low = radius, high = fieldRadius / (footprintLimit - offsetFraction) + 1e-9
    // The shifted center travels less per degree than the padded radius grows.
    // Keep the same seeded bearing and offset fraction while finding the first fit.
    for (let i = 0; i < 28; i++) {
      const mid = (low + high) / 2
      if (fits(atRadius(mid), mid)) high = mid
      else low = mid
    }
    radius = high
    center = atRadius(radius)
  }
  let openingRadius = radius
  if (difficulty === "Guided") openingRadius = Math.max(radius, priorRadius * 1.5)
  return { center, radius, openingRadius, at: fraction => skyPoint(center, fraction * 2 * Math.PI, radius * rad) }
}

export function capFov(radius: number, width: number, height: number) {
  // The projected cap is nearly circular, so fit the shorter viewport axis.
  const scale = Math.max(1, width / Math.max(1, height)) / 0.73
  return 8 * Math.asin(Math.min(Math.SQRT1_2, Math.sin(radius * rad / 4) * scale)) / rad
}

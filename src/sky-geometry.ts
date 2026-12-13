import { dot, offset, vector, wrap, type Vector } from "./astro.js"
import type { Point } from "./catalog.js"

const degrees = 180 / Math.PI
const antipodeTolerance = 1e-14

export type SkyProjectionId = "AIT" | "MOL" | "TAN" | "STG" | "SIN" | "ZEA" | "MER"
export const skyProjections = [
  { id: "AIT", label: "Hammer–Aitoff", maxFov: 360 },
  { id: "MOL", label: "Mollweide", maxFov: 360 },
  { id: "TAN", label: "Gnomonic", maxFov: 150 },
  { id: "STG", label: "Stereographic", maxFov: 360 },
  { id: "SIN", label: "Orthographic", maxFov: 180 },
  { id: "ZEA", label: "Zenithal equal-area", maxFov: 359.9 },
  { id: "MER", label: "Mercator", maxFov: 360 },
] satisfies ReadonlyArray<{ readonly id: SkyProjectionId; readonly label: string; readonly maxFov: number }>

export function projectionFov(id: SkyProjectionId, width: number) {
  return Math.min(skyProjections.find(projection => projection.id === id)?.maxFov ?? 360, Math.max(0.00015, width))
}

function point([x, y, z]: Vector): Point {
  return [wrap(Math.atan2(y, x) * degrees), Math.atan2(z, Math.hypot(x, y)) * degrees]
}

export function greatCircle(start: Point, end: Point) {
  const a = vector(start)
  const b = vector(end)
  const projection = dot(a, b)
  let tangent: Vector = [b[0] - projection * a[0], b[1] - projection * a[1], b[2] - projection * a[2]]
  const normal = Math.hypot(...tangent)
  let radians = Math.atan2(normal, projection)
  if (radians < antipodeTolerance) radians = 0
  if (projection < 0 && normal < antipodeTolerance) {
    // Exactly antipodal points have no unique shortest path. Pick a stable tangent.
    let axis: Vector = [0, 0, 1]
    if (Math.abs(a[2]) > 0.8) axis = [1, 0, 0]
    const along = dot(a, axis)
    tangent = [axis[0] - along * a[0], axis[1] - along * a[1], axis[2] - along * a[2]]
  }
  const magnitude = Math.hypot(...tangent)
  return {
    angle: radians * degrees,
    at(fraction: number): Point {
      if (fraction <= 0) return start
      if (fraction >= 1) return end
      if (!radians) return start
      const along = Math.cos(radians * fraction)
      const across = Math.sin(radians * fraction) / magnitude
      return point([
        a[0] * along + tangent[0] * across,
        a[1] * along + tangent[1] * across,
        a[2] * along + tangent[2] * across,
      ])
    },
  }
}

export function formatSeparation(angle: number) {
  if (angle < 1 / 60) return `${Number((angle * 3600).toPrecision(3))}″`
  if (angle < 1) return `${Number((angle * 60).toPrecision(3))}′`
  return `${Number(angle.toPrecision(4))}°`
}

export function signedRoll(angle: number) {
  return wrap(angle + 180) - 180
}

export function guessFramePoint(center: Point, size: Point, roll: number, u: number, v: number): Point {
  const rotation = -roll / degrees
  const east = (1 - 2 * u) * Math.tan(size[0] / (2 * degrees))
  const north = (1 - 2 * v) * Math.tan(size[1] / (2 * degrees))
  const cos = Math.cos(rotation), sin = Math.sin(rotation)
  return offset(center, Math.atan(east * cos + north * sin) * degrees, Math.atan(north * cos - east * sin) * degrees)
}

export function targetImageRoll(imageUpPositionAngleDeg: number | undefined) {
  if (imageUpPositionAngleDeg === undefined) return undefined
  // Aladin's ICRS roll has the opposite sign to an east-of-north position angle.
  return signedRoll(-imageUpPositionAngleDeg)
}

export function openingFov(width: number, height: number) {
  if (width <= 0 || height <= 0) return 70
  // Hammer-Aitoff is an ellipse with a 2:1 aspect. Its equatorial
  // x coordinate, in ellipse radii, is sqrt(2) * sin(longitude / 4).
  const corner = 0.95 / Math.hypot(1, 2 * height / width)
  return Math.min(300, 8 * Math.asin(corner / Math.SQRT2) * degrees)
}

import { dot, vector, wrap, type Vector } from "./astro.js"
import type { Point } from "./catalog.js"

const rad = Math.PI / 180
const day = 86_400_000
const j2000 = Date.UTC(2000, 0, 1, 12)

function direction([x, y, z]: Vector): Point {
  return [wrap(Math.atan2(y, x) / rad), Math.atan2(z, Math.hypot(x, y)) / rad]
}

function rotateZ([x, y, z]: Vector, angle: number): Vector {
  const cos = Math.cos(angle), sin = Math.sin(angle)
  return [x * cos - y * sin, x * sin + y * cos, z]
}

export function localZenith(latitude: number, longitude: number, utc: number): Point {
  const days = (utc - j2000) / day
  const t = days / 36525
  // UTC approximates UT1 here. The geometric view uses mean sidereal time, without refraction or nutation.
  const sidereal = 280.46061837 + 360.98564736629 * days + t * t * (0.000387933 - t / 38710000)
  const ofDate = vector([wrap(sidereal + longitude), latitude])
  // Undo the IAU 1976 precession from J2000 to the mean equator and equinox of date.
  const arcsec = rad / 3600
  const zeta = t * (2306.2181 + t * (0.30188 + t * 0.017998)) * arcsec
  const z = t * (2306.2181 + t * (1.09468 + t * 0.018203)) * arcsec
  const theta = t * (2004.3109 - t * (0.42665 + t * 0.041833)) * arcsec
  const [x, y, w] = rotateZ(ofDate, -z)
  const cos = Math.cos(theta), sin = Math.sin(theta)
  return direction(rotateZ([x * cos + w * sin, y, -x * sin + w * cos], -zeta))
}

export function localHorizon(zenith: Point) {
  const a = zenith[0] * rad, d = zenith[1] * rad
  const normal = vector(zenith)
  const east: Vector = [-Math.sin(a), Math.cos(a), 0]
  const north: Vector = [-Math.cos(a) * Math.sin(d), -Math.sin(a) * Math.sin(d), Math.cos(d)]
  return {
    zenith,
    at(fraction: number, altitude = 0): Point {
      const angle = 2 * Math.PI * fraction
      const e = Math.sin(angle) * Math.cos(altitude * rad)
      const n = Math.cos(angle) * Math.cos(altitude * rad)
      const up = Math.sin(altitude * rad)
      const axis = (i: 0 | 1 | 2) => east[i] * e + north[i] * n + normal[i] * up
      return direction([axis(0), axis(1), axis(2)])
    },
    above(point: Point) {
      return dot(vector(point), normal) > 0
    },
  }
}

export type LocalHorizon = ReturnType<typeof localHorizon>

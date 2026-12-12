import { separation, wrap } from "./astro.js"
import type { Point } from "./catalog.js"
import type { SkyProjectionId } from "./sky-geometry.js"

const width = 720, height = 361
const rad = Math.PI / 180
const mocDigest = "5909c06d511f1fcd239cea0e0100efe1a0af5e3fcb1c7fb7821ccd422ee1ff59"

export async function loadXmmCoverage(transport: typeof fetch, source: string, asset: string, signal: AbortSignal): Promise<Uint8Array | undefined> {
  try {
    const [moc, map] = await Promise.all([
      transport(`${source}/Moc.fits`, { signal, cache: "no-cache" }),
      transport(asset, { signal }),
    ])
    if (!moc.ok || !map.ok || !map.body) return
    const digest = await crypto.subtle.digest("SHA-256", await moc.arrayBuffer())
    if (Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("") !== mocDigest) return
    const bytes = await new Response(map.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    if (!signal.aborted && bytes.byteLength === width * height) return new Uint8Array(bytes)
  } catch {
    // Without a proof, keep rendering the native survey.
  }
  return undefined
}

export function xmmOutside(coverage: Uint8Array, center: Point, radius: number) {
  if (!center.every(Number.isFinite) || !Number.isFinite(radius) || radius < 0 || Math.abs(center[1]) > 90) return false
  const x = Math.round(wrap(center[0]) * 2) % width
  const y = Math.round((center[1] + 90) * 2)
  const clearance = coverage[y * width + x]
  return clearance !== undefined && clearance / 16 > radius + separation(center, [x / 2, y / 2 - 90])
}

export function coverageRadius(
  projection: SkyProjectionId, center: Point, [w, h]: Point, unproject: (x: number, y: number) => Point | undefined,
): number | undefined {
  function extent(edges: readonly Point[]): number | undefined {
    let max = 0
    for (const [x, y] of edges) {
      const point = unproject(x, y)
      if (!point) return
      max = Math.max(max, separation(center, point))
    }
    if (Number.isFinite(max)) return max
    return undefined
  }
  if (w <= 0 || h <= 0) return
  if (projection === "TAN") {
    // The gnomonic radius is monotone from the screen center to the farthest corner.
    const angle = extent([[0, 0], [w, 0], [w, h], [0, h]])
    if (angle !== undefined && angle < 45) return angle + .001
  }
  if (projection === "AIT") {
    // Edge midpoints bound the Hammer plane by |x| ≤ 4 sin(h/4), |y| ≤ 2 sin(v/2).
    // Bound both inverse coordinates throughout that rectangle, then their spherical distance.
    const horizontal = extent([[0, h / 2], [w, h / 2]])
    const vertical = extent([[w / 2, 0], [w / 2, h]])
    if (horizontal === undefined || vertical === undefined || horizontal > 20 || vertical > 20) return
    const x = 4 * Math.sin(horizontal * rad / 4)
    const y = 2 * Math.sin(vertical * rad / 2)
    const zSquared = 1 - x * x / 16 - y * y / 4
    const lon = 2 * Math.atan2(x, 2 * (2 * zSquared - 1))
    const lat = Math.asin(y)
    return Math.hypot(lon, lat) / rad + .001
  }
  return undefined
}

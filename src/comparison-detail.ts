import { mosaicTiles, type MosaicBoard, type MosaicTile } from "./mosaic.js"

type Rect = MosaicTile["bounds"]
export type ComparisonDetailStatus = "preview" | "loading" | "detail" | "native"
export type ComparisonDetail =
  | { readonly kind: "mosaic"; readonly board: MosaicBoard; readonly bounds?: Rect; readonly native?: true }
  | { readonly kind: "image"; readonly src: string; readonly width: number; readonly height: number; readonly bytes: number }
  | { readonly kind: "tiles"; readonly levels: readonly { readonly width: number; readonly height: number; readonly tiles: readonly MosaicTile[] }[] }

const full = { x: 0, y: 0, width: 1, height: 1 }
export const detailTileLimit = 24
export const detailByteLimit = 96 * 1024 * 1024
const wireLimit = 16 * 1024 * 1024
type Vertex = readonly [number, number, number, number]
const clipSides: readonly (0 | 1)[] = [0, 1]
const requestLimit = 4

function clip(vertices: readonly Vertex[], axis: 0 | 1 | 2 | 3, bound: number, direction: number) {
  const result: Vertex[] = []
  let previous = vertices.at(-1)
  if (!previous) return result
  for (const next of vertices) {
    const first = (previous[axis] - bound) * direction >= 0
    const second = (next[axis] - bound) * direction >= 0
    if (first !== second) {
      const t = (bound - previous[axis]) / (next[axis] - previous[axis])
      const a = previous
      const interpolate = (i: 0 | 1 | 2 | 3) => {
        if (i === axis) return bound
        return a[i] + (next[i] - a[i]) * t
      }
      result.push([interpolate(0), interpolate(1), interpolate(2), interpolate(3)])
    }
    if (second) result.push(next)
    previous = next
  }
  return result
}

function readTriangle(data: Float32Array, at: number): Vertex[] {
  const triangle: Vertex[] = []
  for (let i = at; i < at + 12; i += 4) {
    const [x, y, u, v] = data.subarray(i, i + 4)
    if (x !== undefined && y !== undefined && u !== undefined && v !== undefined) triangle.push([x, y, u, v])
  }
  return triangle
}

export function visibleComparison(data: Float32Array, width: number, height: number) {
  let minU = 1, minV = 1, maxU = 0, maxV = 0, xDensity = 0, yDensity = 0
  for (let at = 0; at < data.length; at += 12) {
    const triangle = readTriangle(data, at)
    let polygon: readonly Vertex[] = triangle
    for (const axis of clipSides) polygon = clip(clip(polygon, axis, -1, 1), axis, 1, -1)
    if (polygon.length < 3) continue
    for (const [, , u, v] of polygon) {
      minU = Math.min(minU, u); minV = Math.min(minV, v)
      maxU = Math.max(maxU, u); maxV = Math.max(maxV, v)
    }
    const [a, b, c] = triangle
    if (!a || !b || !c) continue
    const du = b[2] - a[2], dv = b[3] - a[3], eu = c[2] - a[2], ev = c[3] - a[3]
    const det = Math.abs(du * ev - eu * dv)
    if (det < 1e-14) continue
    const dx = (b[0] - a[0]) * width / 2, dy = (b[1] - a[1]) * height / 2
    const ex = (c[0] - a[0]) * width / 2, ey = (c[1] - a[1]) * height / 2
    xDensity = Math.max(xDensity, Math.hypot(dx * ev - ex * dv, dy * ev - ey * dv) / det)
    yDensity = Math.max(yDensity, Math.hypot(ex * du - dx * eu, ey * du - dy * eu) / det)
  }
  if (maxU <= minU || maxV <= minV) return
  return { bounds: { x: minU, y: minV, width: maxU - minU, height: maxV - minV }, xDensity, yDensity }
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width &&
  a.y < b.y + b.height && b.y < a.y + a.height

export function comparisonDetailTiles(detail: ComparisonDetail, view: NonNullable<ReturnType<typeof visibleComparison>>,
  preview: readonly [number, number], textureLimit: number): readonly MosaicTile[] {
  const { bounds, xDensity, yDensity } = view
  if (xDensity <= preview[0] && yDensity <= preview[1]) return []
  if (detail.kind === "image") {
    const { src, width, height, bytes } = detail
    if (width > textureLimit || height > textureLimit || width * height * 4 > detailByteLimit ||
        bytes <= 0 || bytes > wireLimit || width <= preview[0] || height <= preview[1]) return []
    return [{ id: src, url: src, bounds: full, width, height }]
  }
  if (detail.kind === "mosaic") {
    const crop = detail.bounds ?? full
    const area = { x: crop.x + bounds.x * crop.width, y: crop.y + bounds.y * crop.height,
      width: bounds.width * crop.width, height: bounds.height * crop.height }
    const density = Math.max(xDensity / crop.width, yDensity / crop.height * detail.board.width / detail.board.height)
    return mosaicTiles(detail.board, area, density).map(tile => ({
      ...tile, bounds: { x: (tile.bounds.x - crop.x) / crop.width, y: (tile.bounds.y - crop.y) / crop.height,
        width: tile.bounds.width / crop.width, height: tile.bounds.height / crop.height },
    })).filter(tile => tile.width <= textureLimit && tile.height <= textureLimit)
  }
  let level = detail.levels.findIndex(level => level.width >= xDensity && level.height >= yDensity)
  if (level < 0) level = detail.levels.length - 1
  for (; level >= 0; level--) {
    const selected = detail.levels[level]
    if (!selected || selected.width <= preview[0] || selected.height <= preview[1]) continue
    const tiles = selected.tiles.filter(tile => tile.width <= textureLimit && tile.height <= textureLimit && overlaps(tile.bounds, bounds))
    if (tiles.length > 0 && tiles.length <= detailTileLimit) return tiles
  }
  return []
}

export function comparisonTileMesh(data: Float32Array, bounds: Rect) {
  const endU = bounds.x + bounds.width, endV = bounds.y + bounds.height
  const vertices: number[] = []
  for (let at = 0; at < data.length; at += 12) {
    const au = data[at + 2], bu = data[at + 6], cu = data[at + 10]
    const av = data[at + 3], bv = data[at + 7], cv = data[at + 11]
    if (au === undefined || bu === undefined || cu === undefined || av === undefined || bv === undefined || cv === undefined ||
        Math.max(au, bu, cu) <= bounds.x || Math.min(au, bu, cu) >= endU ||
        Math.max(av, bv, cv) <= bounds.y || Math.min(av, bv, cv) >= endV) continue
    let polygon = readTriangle(data, at)
    if (Math.min(au, bu, cu) < bounds.x) polygon = clip(polygon, 2, bounds.x, 1)
    if (Math.max(au, bu, cu) > endU) polygon = clip(polygon, 2, endU, -1)
    if (Math.min(av, bv, cv) < bounds.y) polygon = clip(polygon, 3, bounds.y, 1)
    if (Math.max(av, bv, cv) > endV) polygon = clip(polygon, 3, endV, -1)
    if (polygon.some(p => Math.abs(p[0]) > 1 || Math.abs(p[1]) > 1)) {
      for (const axis of clipSides) polygon = clip(clip(polygon, axis, -1, 1), axis, 1, -1)
    }
    const first = polygon[0]
    if (!first) continue
    for (let i = 1; i + 1 < polygon.length; i++) {
      const b = polygon[i], c = polygon[i + 1]
      if (!b || !c) continue
      for (const [x, y, u, v] of [first, b, c]) vertices.push(x, y, (u - bounds.x) / bounds.width, (v - bounds.y) / bounds.height)
    }
  }
  return new Float32Array(vertices)
}

export function comparisonDetailCache<T, Tile extends MosaicTile = MosaicTile>(
  load: (tile: Tile, signal: AbortSignal) => Promise<T | undefined>,
  release: (texture: T) => void,
  changed: () => void,
) {
  const active = new Map<string, AbortController>()
  const cached = new Map<string, { readonly texture: T; readonly bytes: number }>()
  const failed = new Set<string>()
  let desired: readonly Tile[] = []
  let bytes = 0
  let wake: ReturnType<typeof setTimeout> | undefined

  function evict(required: number) {
    const wanted = new Set(desired.map(tile => tile.url))
    for (const [url, entry] of cached) {
      if (required + bytes <= detailByteLimit && cached.size < detailTileLimit) break
      if (wanted.has(url)) continue
      release(entry.texture)
      cached.delete(url)
      bytes -= entry.bytes
    }
    return required + bytes <= detailByteLimit && cached.size < detailTileLimit
  }

  function fill() {
    wake = undefined
    for (const tile of desired) {
      if (active.size >= requestLimit) break
      const key = tile.url
      if (cached.has(key) || active.has(key) || failed.has(key)) continue
      const controller = new AbortController()
      active.set(key, controller)
      load(tile, controller.signal).catch(() => undefined).then(texture => {
        active.delete(key)
        if (controller.signal.aborted) {
          if (texture !== undefined) release(texture)
        } else {
          const size = tile.width * tile.height * 4
          if (texture !== undefined && evict(size)) {
            bytes += size
            cached.set(key, { texture, bytes: size })
          } else {
            if (texture !== undefined) release(texture)
            failed.add(key)
            if (failed.size > 128) {
              const oldest = failed.values().next().value
              if (oldest !== undefined) failed.delete(oldest)
            }
          }
          changed()
        }
        schedule()
      }).catch(() => {
        active.delete(key)
        failed.add(key)
        schedule()
      })
    }
  }

  function schedule() {
    if (!wake && desired.length && active.size < requestLimit &&
        desired.some(tile => !cached.has(tile.url) && !active.has(tile.url) && !failed.has(tile.url))) {
      wake = setTimeout(fill, 70)
    }
  }

  function select(tiles: readonly Tile[]) {
    if (tiles.length !== desired.length || tiles.some((tile, i) => tile.url !== desired[i]?.url)) {
      clearTimeout(wake)
      wake = undefined
      desired = tiles
      const keep = new Set(tiles.map(tile => tile.url))
      for (const [key, controller] of active) if (!keep.has(key)) controller.abort()
    }
    schedule()
  }

  return {
    select,
    selected() {
      return desired.flatMap(tile => {
        const entry = cached.get(tile.url)
        if (!entry) return []
        cached.delete(tile.url)
        cached.set(tile.url, entry)
        return [{ tile, texture: entry.texture }]
      })
    },
    pending() { return desired.some(tile => !cached.has(tile.url) && !failed.has(tile.url)) },
    clear() {
      select([])
      for (const entry of cached.values()) release(entry.texture)
      cached.clear()
      failed.clear()
      bytes = 0
    },
  }
}

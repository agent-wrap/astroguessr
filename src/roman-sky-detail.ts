import { comparisonDetailCache, comparisonTileMesh, type visibleComparison } from "./comparison-detail.js"
import type { MosaicBoard } from "./mosaic.js"
import { planRomanDziTiles, romanDziSource, type RomanDziSource, type RomanDziTile } from "./roman-dzi.js"

type View = NonNullable<ReturnType<typeof visibleComparison>>
type Vertex = readonly [x: number, y: number, sx: number, sy: number]
type Pixel = readonly [x: number, y: number]
type Triangle = {
  readonly transform: readonly [number, number, number, number, number, number]
  readonly clip: readonly [Pixel, Pixel, Pixel]
}
const maxPixels = 2_500_000
const maxSide = 4096

export function romanCanvasSize(width: number, height: number): Pixel {
  const scale = Math.min(1, maxSide / Math.max(width, height), Math.sqrt(maxPixels / (width * height)))
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))]
}

export function romanSkyTiles(board: MosaicBoard, source: RomanDziSource, view: View, xScale: number, yScale: number) {
  const density = Math.max(view.xDensity * xScale, view.yDensity * yScale * source.width / source.height)
  const localLimit = board.width * 1.05
  if (density <= localLimit) return []
  return planRomanDziTiles(source, view.bounds, density)
    .filter(tile => source.width / 2 ** (source.maxLevel - tile.level) > localLimit)
}

function paddedVertex(p: Vertex, q: Vertex, r: Vertex, winding: number): Pixel {
  const qx = q[0] - p[0], qy = q[1] - p[1], rx = r[0] - p[0], ry = r[1] - p[1]
  const qd = Math.hypot(qx, qy), rd = Math.hypot(rx, ry)
  const nx = winding * (qy / qd - ry / rd), ny = winding * (rx / rd - qx / qd)
  const scale = Math.min(2 / Math.hypot(nx, ny), .8 / (1 - (qx * rx + qy * ry) / (qd * rd)))
  return [p[0] + nx * scale, p[1] + ny * scale]
}

export function romanTileTriangle(a: Vertex, b: Vertex, c: Vertex): Triangle | undefined {
  const ux = b[2] - a[2], uy = b[3] - a[3], vx = c[2] - a[2], vy = c[3] - a[3]
  const dstX = b[0] - a[0], dstY = b[1] - a[1], endX = c[0] - a[0], endY = c[1] - a[1]
  const det = ux * vy - uy * vx, area = dstX * endY - dstY * endX
  if (Math.abs(det) < 1e-14 || Math.abs(area) < 1e-5) return
  const m00 = (dstX * vy - endX * uy) / det, m01 = (endX * ux - dstX * vx) / det
  const m10 = (dstY * vy - endY * uy) / det, m11 = (endY * ux - dstY * vx) / det
  const winding = Math.sign(area)
  return {
    transform: [m00, m10, m01, m11, a[0] - m00 * a[2] - m01 * a[3], a[1] - m10 * a[2] - m11 * a[3]],
    // Clip a fraction beyond mesh edges so Canvas2D's antialiasing does not expose the lower level.
    clip: [paddedVertex(a, b, c, winding), paddedVertex(b, c, a, winding), paddedVertex(c, a, b, winding)],
  }
}

function paintTile(ctx: CanvasRenderingContext2D, image: HTMLImageElement, tile: RomanDziTile, mesh: Float32Array) {
  const { width, height } = ctx.canvas
  const rect = tile.sourceRect
  function vertex(i: number): Vertex | undefined {
    const x = mesh[i], y = mesh[i + 1], u = mesh[i + 2], v = mesh[i + 3]
    if (x !== undefined && y !== undefined && u !== undefined && v !== undefined) {
      return [(x + 1) * width / 2, (1 - y) * height / 2, rect.x + u * rect.width, rect.y + v * rect.height]
    }
    return undefined
  }
  for (let i = 0; i < mesh.length; i += 12) {
    const a = vertex(i), b = vertex(i + 4), c = vertex(i + 8)
    const triangle = a && b && c && romanTileTriangle(a, b, c)
    if (!triangle) continue
    const [p, q, r] = triangle.clip
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(...p)
    ctx.lineTo(...q)
    ctx.lineTo(...r)
    ctx.closePath()
    ctx.clip()
    ctx.setTransform(...triangle.transform)
    ctx.drawImage(image, 0, 0)
    ctx.restore()
  }
}

export function mountRomanSkyDetail(host: HTMLElement, board: MosaicBoard, changed: () => void) {
  const source = romanDziSource(board), doc = host.ownerDocument
  if (!source) return
  const canvas = doc.createElement("canvas")
  canvas.className = "roman-sky-detail"
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;visibility:hidden"
  const ctx = canvas.getContext("2d")
  if (!ctx) return
  host.append(canvas)
  const release = (image: HTMLImageElement) => image.removeAttribute("src")
  const cache = comparisonDetailCache<HTMLImageElement, RomanDziTile>(async (tile, abort) => {
    const image = doc.createElement("img")
    image.decoding = "async"
    image.referrerPolicy = "no-referrer"
    // Plain cross-origin images can display here, but must never reach WebGL or a pixel read.
    const signal = AbortSignal.any([abort, AbortSignal.timeout(8_000)])
    const cancel = () => release(image)
    signal.addEventListener("abort", cancel, { once: true })
    try {
      image.src = tile.url
      await image.decode()
      if (!signal.aborted && image.naturalWidth === tile.width && image.naturalHeight === tile.height) return image
    } catch {
      // The local registered pyramid remains visible.
    } finally {
      signal.removeEventListener("abort", cancel)
    }
    release(image)
    return undefined
  }, release, changed)

  function pause() {
    cache.select([])
    canvas.style.visibility = "hidden"
  }

  return {
    pause,
    paint(mesh: Float32Array, view: View, width: number, height: number) {
      const [w, h] = romanCanvasSize(width, height)
      const geometry = new Map<string, Float32Array>()
      const wanted = romanSkyTiles(board, source, view, w / width, h / height).filter(tile => {
        const vertices = comparisonTileMesh(mesh, tile.bounds)
        if (!vertices.length) return false
        geometry.set(tile.id, vertices)
        return true
      })
      cache.select(wanted)
      const selected = cache.selected()
      if (!selected.length) {
        canvas.style.visibility = "hidden"
        return false
      }
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      ctx.clearRect(0, 0, w, h)
      for (const { texture, tile } of selected) {
        const vertices = geometry.get(tile.id)
        if (vertices) paintTile(ctx, texture, tile, vertices)
      }
      canvas.style.visibility = "visible"
      return true
    },
    dispose() {
      cache.clear()
      canvas.remove()
    },
  }
}

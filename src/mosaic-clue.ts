import { Result } from "effect"
import { mosaicTiles, type MosaicBoard, type MosaicRound, type MosaicTile } from "./mosaic.js"
import type { OpticalView } from "./optics.js"

const tileLimit = 24
const tileConcurrency = 4
const clamp = (value: number) => Math.max(0, Math.min(1, value))

export function mountMosaicClue(canvas: HTMLCanvasElement, board: MosaicBoard, round: MosaicRound, image: HTMLImageElement) {
  const context = canvas.getContext("2d")
  if (!context) return Result.fail(new Error("Canvas is unavailable"))
  const ctx = context
  const b = round.bounds
  const decoded = new Map<string, ImageBitmap>()
  const loading = new Map<string, AbortController>()
  const failed = new Set<string>()
  let view: OpticalView | undefined
  let dead = false, frame = 0

  function schedule() {
    if (!dead && !frame) frame = requestAnimationFrame(() => {
      frame = 0
      paint()
    })
  }
  async function request(tile: MosaicTile, controller: AbortController) {
    try {
      const response = await fetch(tile.url, { signal: controller.signal })
      if (!response.ok) {
        if (!controller.signal.aborted) failed.add(tile.id)
        return
      }
      const bitmap = await createImageBitmap(await response.blob())
      if (dead || controller.signal.aborted) bitmap.close()
      else if (bitmap.width !== tile.width || bitmap.height !== tile.height) {
        bitmap.close()
        failed.add(tile.id)
      } else {
        decoded.set(tile.id, bitmap)
        if (decoded.size > tileLimit) {
          const oldest = decoded.entries().next().value
          if (oldest) {
            oldest[1].close()
            decoded.delete(oldest[0])
          }
        }
      }
    } catch {
      if (!controller.signal.aborted) failed.add(tile.id)
    } finally {
      loading.delete(tile.id)
      schedule()
    }
  }
  function paint() {
    if (!view) return
    const { w, h, width, height, left, top } = view
    const dpr = Math.min(2, window.devicePixelRatio)
    const px = Math.max(1, Math.round(w * dpr)), py = Math.max(1, Math.round(h * dpr))
    if (canvas.width !== px) canvas.width = px
    if (canvas.height !== py) canvas.height = py
    ctx.setTransform(px / w, 0, 0, py / h, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.drawImage(image, b.x * image.naturalWidth, b.y * image.naturalHeight,
      b.width * image.naturalWidth, b.height * image.naturalHeight, left, top, width, height)
    const x0 = clamp(-left / width), y0 = clamp(-top / height)
    const visible = { x: b.x + x0 * b.width, y: b.y + y0 * b.height,
      width: (clamp((w - left) / width) - x0) * b.width,
      height: (clamp((h - top) / height) - y0) * b.height }
    const iw = width / b.width, ih = height / b.height
    const tiles = mosaicTiles(board, visible, iw * dpr)
    const wanted = new Set(tiles.map(t => t.id))
    for (const [id, controller] of loading) if (!wanted.has(id)) controller.abort()
    for (const id of failed) if (!wanted.has(id)) failed.delete(id)
    ctx.save()
    ctx.beginPath()
    ctx.rect(left, top, width, height)
    ctx.clip()
    for (const tile of tiles) {
      const bitmap = decoded.get(tile.id)
      if (bitmap) {
        decoded.delete(tile.id)
        decoded.set(tile.id, bitmap)
        const t = tile.bounds
        ctx.drawImage(bitmap, left + (t.x - b.x) * iw, top + (t.y - b.y) * ih, t.width * iw, t.height * ih)
      } else if (loading.size < tileConcurrency && !loading.has(tile.id) && !failed.has(tile.id)) {
        const controller = new AbortController()
        loading.set(tile.id, controller)
        request(tile, controller).catch((error: unknown) => { console.error("Unexpected mosaic tile failure", error) })
      }
    }
    ctx.restore()
  }
  return Result.succeed({
    width: () => round.crop.width,
    height: () => round.crop.height,
    decodedCrop() {
      for (const level of [...board.levels].reverse()) {
        const width = Math.round(b.width * level.width), height = Math.round(b.height * level.height)
        if (width < 1 || height < 1 || width * height > 4_000_000) continue
        const tiles = mosaicTiles(board, b, level.width)
        const first = tiles[0]
        if (!first || Math.abs(first.width / first.bounds.width - level.width) > .5 ||
          tiles.some(tile => !decoded.has(tile.id))) continue
        const crop = canvas.ownerDocument.createElement("canvas")
        const target = crop.getContext("2d")
        if (!target) return
        crop.width = width
        crop.height = height
        for (const tile of tiles) {
          const bitmap = decoded.get(tile.id)
          if (!bitmap) return
          const { x, y, width: w, height: h } = tile.bounds
          target.drawImage(bitmap, (x - b.x) * width / b.width, (y - b.y) * height / b.height,
            w * width / b.width, h * height / b.height)
        }
        return crop
      }
      return undefined
    },
    draw(next: OpticalView) {
      view = next
      schedule()
    },
    destroy() {
      dead = true
      cancelAnimationFrame(frame)
      for (const controller of loading.values()) controller.abort()
      for (const bitmap of decoded.values()) bitmap.close()
      decoded.clear()
    },
  })
}

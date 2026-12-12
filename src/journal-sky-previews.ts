import { Context, Effect, Layer, Semaphore } from "effect"
import { offset, wrap } from "./astro.js"
import type { Point } from "./catalog.js"
import { dssMetadata, SurveyReader, surveyOrder } from "./survey.js"

export const journalSkyPreviewWidthDeg = 1
const size = 96
const tileSize = dssMetadata.tileSize
const tileOrder = surveyOrder(journalSkyPreviewWidthDeg, size)
const pixelNside = 2 ** tileOrder * tileSize
const maxTiles = 6
const maxPending = 32
const rad = Math.PI / 180
const halfExtent = Math.tan(journalSkyPreviewWidthDeg * rad / 2)
const offsets = Array.from({ length: size }, (_, i) => Math.atan((1 - (2 * i + 1) / size) * halfExtent) / rad)

export type JournalSkyPreview = Readonly<{ kind: "image"; blob: Blob }> | Readonly<{ kind: "unavailable" }>
export interface JournalSkyPair {
  readonly guess: JournalSkyPreview
  readonly target: JournalSkyPreview
}
interface PairPoints {
  readonly guess: Point
  readonly target: Point
}
const unavailable: JournalSkyPreview = { kind: "unavailable" }
const unavailablePair: JournalSkyPair = { guess: unavailable, target: unavailable }

function spreadBits(n: number) {
  n = (n | n << 8) & 0x00ff00ff
  n = (n | n << 4) & 0x0f0f0f0f
  n = (n | n << 2) & 0x33333333
  return (n | n << 1) & 0x55555555
}

export function journalDssPixel(point: Point) {
  const tt = wrap(point[0]) / 90
  const z = Math.sin(point[1] * rad)
  const za = Math.abs(z)
  let face: number, ix: number, iy: number
  if (za <= 2 / 3) {
    const jp = Math.floor(pixelNside * (.5 + tt - .75 * z))
    const jm = Math.floor(pixelNside * (.5 + tt + .75 * z))
    const a = Math.floor(jp / pixelNside)
    const b = Math.floor(jm / pixelNside)
    if (a === b) face = (a % 4) + 4
    else if (a < b) face = a
    else face = b + 8
    ix = jm % pixelNside
    iy = pixelNside - 1 - jp % pixelNside
  } else {
    const zone = Math.floor(tt)
    const fractional = tt - zone
    const slope = pixelNside * Math.sqrt(3 * (1 - za))
    const jp = Math.min(pixelNside - 1, Math.floor(fractional * slope))
    const jm = Math.min(pixelNside - 1, Math.floor((1 - fractional) * slope))
    face = zone
    ix = pixelNside - 1 - jm
    iy = pixelNside - 1 - jp
    if (z < 0) {
      face += 8
      ix = jp
      iy = jm
    }
  }
  const tileNside = 2 ** tileOrder
  const tile = face * tileNside ** 2 + spreadBits(Math.floor(ix / tileSize)) + 2 * spreadBits(Math.floor(iy / tileSize))
  // HiPS JPEG columns follow nested y, rows follow nested x.
  return { order: tileOrder, tile, x: iy % tileSize, y: ix % tileSize }
}

function skyGrid(center: Point) {
  const tiles = new Set<number>()
  const sourceTiles = new Uint16Array(size ** 2)
  const sourceOffsets = new Uint32Array(size ** 2)
  let index = 0
  for (const north of offsets) {
    for (const east of offsets) {
      const { tile, x, y } = journalDssPixel(offset(center, east, north))
      tiles.add(tile)
      sourceTiles[index] = tile
      sourceOffsets[index] = 4 * (y * tileSize + x)
      index++
    }
  }
  return { tiles, sourceTiles, sourceOffsets }
}

function lru<K, V>(limit: number) {
  const data = new Map<K, V>()
  function set(key: K, value: V) {
    data.delete(key)
    data.set(key, value)
    if (data.size > limit) {
      const oldest = data.keys().next()
      if (!oldest.done) data.delete(oldest.value)
    }
  }
  return {
    set,
    get(key: K) {
      const value = data.get(key)
      if (value !== undefined) set(key, value)
      return value
    },
    clear: () => data.clear(),
  }
}

interface RasterCodec {
  decode(jpeg: Blob): Promise<Uint8ClampedArray>
  encode(rgba: Uint8ClampedArray<ArrayBuffer>): Promise<Blob>
}

const browserRaster: RasterCodec = {
  async decode(jpeg) {
    const bitmap = await createImageBitmap(jpeg)
    try {
      if (bitmap.width !== tileSize || bitmap.height !== tileSize) throw new Error("Unexpected DSS2 tile dimensions.")
      const ctx = new OffscreenCanvas(tileSize, tileSize).getContext("2d", { willReadFrequently: true })
      if (!ctx) throw new Error("DSS2 raster decoding is unavailable.")
      ctx.drawImage(bitmap, 0, 0)
      return ctx.getImageData(0, 0, tileSize, tileSize).data
    } finally {
      bitmap.close()
    }
  },
  async encode(rgba) {
    const canvas = new OffscreenCanvas(size, size)
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("DSS2 raster encoding is unavailable.")
    ctx.putImageData(new ImageData(rgba, size), 0, 0)
    return canvas.convertToBlob({ type: "image/png" })
  },
}

function makePreviews(surveys: SurveyReader["Service"], raster: RasterCodec) {
  const lifetime = new AbortController()
  const queue = Semaphore.makeUnsafe(1)
  const blobs = lru<string, Blob>(48)
  const decoded = lru<number, Uint8ClampedArray>(12)
  let pending = 0

  async function getTile(root: string, tile: number, signal: AbortSignal) {
    const cached = decoded.get(tile)
    if (cached) return cached
    const dir = Math.floor(tile / 10000) * 10000
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(5000)])
    const response = await surveys.fetch(`${root}/Norder${tileOrder}/Dir${dir}/Npix${tile}.jpg`, {
      signal: timeout, credentials: "omit", referrerPolicy: "no-referrer",
    })
    if (!response.ok) throw new Error("DSS2 tile unavailable.")
    const bitmap = await raster.decode(await response.blob())
    timeout.throwIfAborted()
    if (bitmap.length !== tileSize ** 2 * 4) throw new Error("Invalid DSS2 tile.")
    decoded.set(tile, bitmap)
    return bitmap
  }

  async function render(center: Point, signal: AbortSignal): Promise<JournalSkyPreview> {
    if (!center.every(Number.isFinite) || Math.abs(center[1]) > 90 || signal.aborted) return unavailable
    const key = `${wrap(center[0])},${center[1]}`
    const cached = blobs.get(key)
    if (cached) return { kind: "image", blob: cached }
    try {
      const grid = skyGrid(center)
      if (grid.tiles.size > maxTiles) return unavailable
      const viewSignal = AbortSignal.any([signal, AbortSignal.timeout(6500)])
      const root = await surveys.prepareDss()
      viewSignal.throwIfAborted()
      const tiles = new Map<number, Uint8ClampedArray>()
      const ids = Array.from(grid.tiles)
      for (let i = 0; i < ids.length; i += 3) {
        viewSignal.throwIfAborted()
        const batch = await Promise.allSettled(ids.slice(i, i + 3).map(async tile => {
          tiles.set(tile, await getTile(root, tile, viewSignal))
        }))
        if (batch.some(value => value.status === "rejected")) return unavailable
      }
      const rgba = new Uint8ClampedArray(size ** 2 * 4)
      for (let i = 0; i < grid.sourceTiles.length; i++) {
        const tile = grid.sourceTiles[i], start = grid.sourceOffsets[i]
        if (tile === undefined || start === undefined) return unavailable
        const pixels = tiles.get(tile)
        if (!pixels) return unavailable
        rgba.set(pixels.subarray(start, start + 4), i * 4)
      }
      const blob = await raster.encode(rgba)
      viewSignal.throwIfAborted()
      blobs.set(key, blob)
      return { kind: "image", blob }
    } catch {
      return unavailable
    }
  }

  return {
    service: {
      async loadPair({ guess, target }: PairPoints, signal: AbortSignal): Promise<JournalSkyPair> {
        if (pending >= maxPending || signal.aborted || lifetime.signal.aborted) return unavailablePair
        pending++
        try {
          return await Effect.runPromise(queue.withPermit(Effect.promise(async active => {
            const left = await render(guess, active)
            const right = await render(target, active)
            return { guess: left, target: right }
          })), { signal: AbortSignal.any([signal, lifetime.signal]) })
        } catch {
          return unavailablePair
        } finally {
          pending--
        }
      },
    },
    dispose() {
      lifetime.abort()
      blobs.clear()
      decoded.clear()
    },
  }
}

export class JournalSkyPreviews extends Context.Service<JournalSkyPreviews, {
  loadPair(points: PairPoints, signal: AbortSignal): Promise<JournalSkyPair>
}>()("astraguessr/JournalSkyPreviews") {
  static layer(raster: RasterCodec = browserRaster) {
    return Layer.effect(JournalSkyPreviews, Effect.gen(function*() {
      const surveys = yield* SurveyReader
      const previews = yield* Effect.acquireRelease(
        Effect.sync(() => makePreviews(surveys, raster)), value => Effect.sync(() => value.dispose()),
      )
      return previews.service
    }))
  }
}

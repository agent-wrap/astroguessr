import { Result, Schema } from "effect"
import type { Difficulty } from "./sky-difficulty.js"

const Crop = Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.Int])
const Raster = Schema.Struct({ width: Schema.Int, height: Schema.Int })
const Board = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  source: Schema.String,
  credit: Schema.String,
  license: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
  imagePath: Schema.String,
  overview: Raster,
  levels: Schema.Array(Raster),
  sourcePixels: Raster,
  crops: Schema.Array(Crop),
})
const decodeManifest = Schema.decodeUnknownResult(Schema.Struct({
  version: Schema.Literal(2),
  boards: Schema.Array(Board),
}))

export type MosaicBoard = typeof Board.Type & { readonly imageUrl: string }
type Rect = Readonly<{ x: number; y: number; width: number; height: number }>
export type MosaicTile = Readonly<{ id: string; url: string; bounds: Rect; width: number; height: number }>
const tileSize = 512
const maxVisibleTiles = 24
type Point = readonly [number, number]
export type MosaicRound = Readonly<{
  id: string
  boardId: string
  crop: Rect
  bounds: Rect
  center: Point
  imageSize: Point
}>
export type MosaicScore = Readonly<{
  points: number
  inside: boolean
  missPixels: number
  missInCrops: number
}>

function assetUrl(path: string) {
  return `${import.meta.env?.BASE_URL ?? "/"}${path}`
}

export function decodeMosaicBoards(value: unknown, resolveAsset = assetUrl) {
  const decoded = decodeManifest(value)
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  const { boards } = decoded.success
  if (boards.length < 2 || new Set(boards.map(board => board.id)).size !== boards.length) {
    return Result.fail(new Error("The mosaic catalog needs at least two distinct boards."))
  }
  const verified: MosaicBoard[] = []
  for (const board of boards) {
    const { id, width, height, imagePath, crops, source, title, credit, license, overview, levels, sourcePixels } = board
    const [medium, detail] = levels
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
      imagePath !== `mosaics/${id}.webp` || source !== `https://science.nasa.gov/asset/roman/${id}/` ||
      !title.trim() || !credit.trim() || !license.trim() ||
      Math.min(width, height) < 4_096 || Math.max(width, height) > 16_384 ||
      sourcePixels.width < width || sourcePixels.height < height ||
      levels.length !== 2 || !medium || !detail || detail.width !== width || detail.height !== height ||
      medium.width !== Math.ceil(width / 2) || medium.height !== Math.ceil(height / 2) ||
      Math.min(overview.width, overview.height) < 500 || Math.max(overview.width, overview.height) > 1_536 ||
      Math.abs(overview.width * height / width - overview.height) > 1 ||
      crops.length < 45 || crops.length > 500 || new Set(crops.map(crop => crop.join(":"))).size !== crops.length ||
      crops.some(([x, y, w, h]) => x < 0 || y < 0 || w <= 0 || h <= 0 ||
        3 * w !== 4 * h || x + w > width || y + h > height)) {
      return Result.fail(new Error("A mosaic board failed its integrity check."))
    }
    verified.push({ ...board, imageUrl: resolveAsset(imagePath) })
  }
  return Result.succeed(verified)
}

export async function loadMosaicImage(board: MosaicBoard, signal: AbortSignal, retry = 0): Promise<Result.Result<HTMLImageElement, unknown>> {
  if (signal.aborted) return Result.fail(signal.reason)
  const image = new Image()
  image.decoding = "async"
  const url = new URL(board.imageUrl, document.baseURI)
  if (retry) url.searchParams.set("retry", String(retry))
  image.src = url.href
  const clear = () => image.removeAttribute("src")
  signal.addEventListener("abort", clear, { once: true })
  try {
    await image.decode()
    if (signal.aborted) return Result.fail(signal.reason)
  } catch (cause) {
    return Result.fail(cause)
  } finally {
    signal.removeEventListener("abort", clear)
  }
  if (image.naturalWidth !== board.overview.width || image.naturalHeight !== board.overview.height) {
    return Result.fail(new Error("The mosaic bitmap dimensions do not match its catalog."))
  }
  return Result.succeed(image)
}

export function mosaicTiles(board: MosaicBoard, bounds: Rect, pixelsPerImageWidth: number): readonly MosaicTile[] {
  if (![bounds.x, bounds.y, bounds.width, bounds.height, pixelsPerImageWidth].every(Number.isFinite) ||
    bounds.width <= 0 || bounds.height <= 0 || pixelsPerImageWidth <= board.overview.width) return []
  const requested = board.levels.findIndex(level => pixelsPerImageWidth <= level.width)
  let index = requested
  if (index < 0) index = board.levels.length - 1
  for (; index >= 0; index--) {
    const level = board.levels[index]
    if (!level) continue
    const start = (offset: number, size: number) => Math.max(0, Math.floor(offset * size / tileSize + 1e-9))
    const end = (edge: number, size: number) =>
      Math.min(Math.ceil(size / tileSize), Math.ceil(edge * size / tileSize - 1e-9))
    const left = start(bounds.x, level.width)
    const right = end(bounds.x + bounds.width, level.width)
    const top = start(bounds.y, level.height)
    const bottom = end(bounds.y + bounds.height, level.height)
    if (left >= right || top >= bottom) return []
    if ((right - left) * (bottom - top) > maxVisibleTiles) continue
    const tiles: MosaicTile[] = []
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) {
        const x = col * tileSize, y = row * tileSize
        const width = Math.min(tileSize, level.width - x), height = Math.min(tileSize, level.height - y)
        const path = `${board.id}/${index + 1}/${col}-${row}.webp`
        tiles.push({ id: path, url: assetUrl(`mosaics/tiles/${path}`),
          bounds: { x: x / level.width, y: y / level.height, width: width / level.width, height: height / level.height },
          width, height })
      }
    }
    return tiles
  }
  return []
}

function seededRandom(key: string) {
  let state = 2166136261
  for (let index = 0; index < key.length; index++) {
    state = Math.imul(state ^ key.charCodeAt(index), 16777619)
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ state >>> 15, state | 1)
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61)
    return ((mixed ^ mixed >>> 14) >>> 0) / 0x100000000
  }
}

const searchAreaScales = { Guided: 1.65, Easy: 2.4, Medium: 4, Hard: 6.5 }

export function mosaicSearchArea(round: MosaicRound, difficulty: Difficulty, seed: string): Rect {
  if (difficulty === "Hardcore") return { x: 0, y: 0, width: 1, height: 1 }
  const random = seededRandom(JSON.stringify(["mosaic-search", round.id, seed]))
  const scale = searchAreaScales[difficulty]
  const { x, y, width, height } = round.bounds
  const expandedWidth = Math.min(1, width * scale)
  const expandedHeight = Math.min(1, height * scale)
  const axis = (start: number, span: number, expanded: number) =>
    Math.min(1 - expanded, Math.max(0, start - (expanded - span) * (0.2 + 0.6 * random())))
  return { x: axis(x, width, expandedWidth), y: axis(y, height, expandedHeight),
    width: expandedWidth, height: expandedHeight }
}

function shuffledCrops(board: MosaicBoard, seed: string, cycle: number) {
  const random = seededRandom(JSON.stringify([1, board.id, seed, cycle]))
  const crops = board.crops.slice()
  for (let index = crops.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1))
    const current = crops[index]
    const selected = crops[other]
    if (current && selected) {
      crops[index] = selected
      crops[other] = current
    }
  }
  return crops
}

export function sampleMosaicRound(board: MosaicBoard, seed: string, roundIndex: number): Result.Result<MosaicRound, Error> {
  if (!Number.isSafeInteger(roundIndex) || roundIndex < 0) return Result.fail(new RangeError("Invalid mosaic round index."))
  const cycle = Math.floor(roundIndex / board.crops.length)
  const position = roundIndex % board.crops.length
  const crops = shuffledCrops(board, seed, cycle)
  // Swapping only the first two entries preserves the previous cycle's last entry.
  if (cycle > 0 && position < 2 && crops[0] === shuffledCrops(board, seed, cycle - 1).at(-1)) {
    const [first, second] = crops
    if (first && second) {
      crops[0] = second
      crops[1] = first
    }
  }
  const selected = crops[position]
  if (!selected) return Result.fail(new Error("No playable crop is available for this mosaic."))
  const [windowX, windowY, windowWidth, windowHeight] = selected
  const random = seededRandom(JSON.stringify([2, board.id, seed, cycle, selected]))
  // Scale in 4:3 units so rounding cannot change the aspect or leave the screened window.
  const minUnits = Math.ceil(windowWidth * 0.86 / 4)
  const maxUnits = Math.max(minUnits, Math.floor(windowWidth * 0.96 / 4))
  const units = minUnits + Math.floor(random() * (maxUnits - minUnits + 1))
  const width = units * 4
  const height = units * 3
  const x = windowX + Math.floor(random() * (windowWidth - width + 1))
  const y = windowY + Math.floor(random() * (windowHeight - height + 1))
  const round = reconstructMosaicRound(board, { x, y, width, height })
  if (!round) return Result.fail(new Error("The sampled crop is outside its mosaic."))
  return Result.succeed(round)
}

export function reconstructMosaicRound(board: MosaicBoard, crop: MosaicRound["crop"]): MosaicRound | undefined {
  const { x, y, width, height } = crop
  if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
      x + width > board.width || y + height > board.height) return undefined
  return {
    id: `v2:${board.id}:${x}:${y}:${width}:${height}`,
    boardId: board.id,
    crop,
    bounds: { x: x / board.width, y: y / board.height, width: width / board.width, height: height / board.height },
    center: [(x + width / 2) / board.width, (y + height / 2) / board.height],
    imageSize: [board.width, board.height],
  }
}

export function scoreMosaic(round: MosaicRound, guess: Point): Result.Result<MosaicScore, RangeError> {
  const [x, y] = guess
  if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
    return Result.fail(new RangeError("Mosaic guesses must be inside the image."))
  }
  const [boardWidth, boardHeight] = round.imageSize
  const crop = round.crop
  const inside = x >= round.bounds.x && y >= round.bounds.y &&
    x <= (crop.x + crop.width) / boardWidth && y <= (crop.y + crop.height) / boardHeight
  const missPixels = Math.hypot((x - round.center[0]) * boardWidth, (y - round.center[1]) * boardHeight)
  const missInCrops = missPixels / Math.sqrt(crop.width * crop.height)
  let points = Math.round(4_999 / (1 + missInCrops ** 2))
  if (inside) points = 5_000
  return Result.succeed({ points, inside, missPixels, missInCrops })
}

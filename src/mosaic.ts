import { Schema } from "effect"

const Crop = Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.Int])
const Board = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  source: Schema.String,
  credit: Schema.String,
  license: Schema.String,
  width: Schema.Int,
  height: Schema.Int,
  imagePath: Schema.String,
  crops: Schema.Array(Crop),
})
const decodeManifest = Schema.decodeUnknownSync(Schema.Struct({
  version: Schema.Literal(1),
  boards: Schema.Array(Board),
}))

export type MosaicBoard = typeof Board.Type & { readonly imageUrl: string }
type Rect = Readonly<{ x: number; y: number; width: number; height: number }>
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

export function decodeMosaicBoards(value: unknown): readonly MosaicBoard[] {
  const { boards } = decodeManifest(value)
  if (boards.length < 2 || new Set(boards.map(board => board.id)).size !== boards.length) {
    throw new Error("The mosaic catalog needs at least two distinct boards.")
  }
  return boards.map(board => {
    const { id, width, height, imagePath, crops, source, title, credit, license } = board
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
      imagePath !== `mosaics/${id}.webp` || source !== `https://science.nasa.gov/asset/roman/${id}/` ||
      !title.trim() || !credit.trim() || !license.trim() ||
      Math.min(width, height) < 2_000 || Math.max(width, height) > 4_096 ||
      crops.length < 45 || crops.length > 500 || new Set(crops.map(crop => crop.join(":"))).size !== crops.length ||
      crops.some(([x, y, w, h]) => x < 0 || y < 0 || w <= 0 || h <= 0 ||
        3 * w !== 4 * h || x + w > width || y + h > height)) {
      throw new Error("A mosaic board failed its integrity check.")
    }
    return { ...board, imageUrl: assetUrl(imagePath) }
  })
}

export async function loadMosaicBoards(): Promise<readonly MosaicBoard[]> {
  const response = await fetch(assetUrl("mosaics/boards.json"))
  if (!response.ok) throw new Error(`Unable to load mosaic catalog (HTTP ${response.status}).`)
  return decodeMosaicBoards(await response.json())
}

export async function loadMosaicImage(board: MosaicBoard): Promise<HTMLImageElement> {
  const image = new Image()
  image.decoding = "async"
  image.src = board.imageUrl
  await image.decode()
  if (image.naturalWidth !== board.width || image.naturalHeight !== board.height) {
    throw new Error("The mosaic bitmap dimensions do not match its catalog.")
  }
  return image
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

export function sampleMosaicRound(board: MosaicBoard, seed: string, roundIndex: number): MosaicRound {
  if (!Number.isSafeInteger(roundIndex) || roundIndex < 0) throw new RangeError("Invalid mosaic round index.")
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
  if (!selected) throw new Error("No playable crop is available for this mosaic.")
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
  return {
    id: `v2:${board.id}:${x}:${y}:${width}:${height}`,
    boardId: board.id,
    crop: { x, y, width, height },
    bounds: { x: x / board.width, y: y / board.height, width: width / board.width, height: height / board.height },
    center: [(x + width / 2) / board.width, (y + height / 2) / board.height],
    imageSize: [board.width, board.height],
  }
}

export function scoreMosaic(round: MosaicRound, guess: Point): MosaicScore {
  const [x, y] = guess
  if (![x, y].every(value => Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw new RangeError("Mosaic guesses must be inside the image.")
  }
  const [boardWidth, boardHeight] = round.imageSize
  const crop = round.crop
  const inside = x >= round.bounds.x && y >= round.bounds.y &&
    x <= (crop.x + crop.width) / boardWidth && y <= (crop.y + crop.height) / boardHeight
  const missPixels = Math.hypot((x - round.center[0]) * boardWidth, (y - round.center[1]) * boardHeight)
  const missInCrops = missPixels / Math.sqrt(crop.width * crop.height)
  let points = Math.round(4_999 / (1 + missInCrops ** 2))
  if (inside) points = 5_000
  return { points, inside, missPixels, missInCrops }
}

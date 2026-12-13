import type { MosaicBoard, MosaicRound } from "./mosaic.js"

type Rect = MosaicRound["bounds"]
export type RomanDziSource = Readonly<{
  id: string
  manifest: string
  width: number
  height: number
  maxLevel: number
  tileSize: 256
  overlap: 1
}>
export type RomanDziTile = Readonly<{
  id: string
  url: string
  level: number
  column: number
  row: number
  width: number
  height: number
  bounds: Rect
  sourceRect: Rect
}>

const releaseAssets = new Map([
  ["large-magellanic-cloud", {
    asset: "01M84PD57MCHYM3B4JF4878WPS", width: 52205, height: 31171, boardWidth: 13051, boardHeight: 7793,
    sourceWidth: 13051, sourceHeight: 7793,
  }],
  ["galactic-center", {
    asset: "01M8S7KHFSSGZG3Y26GBBRKDS8", width: 97501, height: 107819, boardWidth: 9260, boardHeight: 10240,
    sourceWidth: 12188, sourceHeight: 13478,
  }],
])
const maxVisibleTiles = 24

export function romanDziSource(board: MosaicBoard): RomanDziSource | undefined {
  const record = releaseAssets.get(board.id)
  if (!record || board.source !== `https://science.nasa.gov/asset/roman/${board.id}/` ||
    board.imagePath !== `mosaics/${board.id}.webp` || board.width !== record.boardWidth || board.height !== record.boardHeight ||
    board.sourcePixels.width !== record.sourceWidth || board.sourcePixels.height !== record.sourceHeight) return undefined
  const { asset, width, height } = record
  return {
    id: board.id, manifest: `https://stsci-opo.org/STScI-${asset}/manifest.dzi`, width, height,
    maxLevel: Math.ceil(Math.log2(Math.max(width, height))), tileSize: 256, overlap: 1,
  }
}

export function planRomanDziTiles(source: RomanDziSource, bounds: Rect, pixelsPerImageWidth: number): readonly RomanDziTile[] {
  const { x, y, width, height } = bounds
  if (![x, y, width, height, pixelsPerImageWidth].every(Number.isFinite) || width <= 0 || height <= 0 ||
    pixelsPerImageWidth <= 0) return []
  const leftUv = Math.max(0, x), topUv = Math.max(0, y)
  const rightUv = Math.min(1, x + width), bottomUv = Math.min(1, y + height)
  if (leftUv >= rightUv || topUv >= bottomUv) return []

  const { maxLevel, tileSize, overlap } = source
  const tileRoot = source.manifest.replace(/\.dzi$/, "_files")
  let startLevel = maxLevel
  while (startLevel > 0 && Math.ceil(source.width / 2 ** (maxLevel - startLevel + 1)) >= pixelsPerImageWidth) startLevel--
  for (let level = startLevel; level >= 0; level--) {
    const divisor = 2 ** (maxLevel - level)
    const exactWidth = source.width / divisor, exactHeight = source.height / divisor
    const w = Math.ceil(exactWidth), h = Math.ceil(exactHeight)
    const left = Math.floor(leftUv * exactWidth / tileSize + 1e-12)
    const top = Math.floor(topUv * exactHeight / tileSize + 1e-12)
    const right = Math.ceil(rightUv * exactWidth / tileSize - 1e-12)
    const bottom = Math.ceil(bottomUv * exactHeight / tileSize - 1e-12)
    if (left >= right || top >= bottom) return []
    if ((right - left) * (bottom - top) > maxVisibleTiles) continue
    const tiles: RomanDziTile[] = []
    for (let row = top; row < bottom; row++) {
      for (let column = left; column < right; column++) {
        const px = column * tileSize, py = row * tileSize
        const coreWidth = Math.min(tileSize, w - px), coreHeight = Math.min(tileSize, h - py)
        // Coarser DZI levels pad the last dyadic pixel rather than stretching the native image.
        const clipWidth = Math.min(coreWidth, exactWidth - px), clipHeight = Math.min(coreHeight, exactHeight - py)
        const leadingX = Math.min(overlap, px), leadingY = Math.min(overlap, py)
        const trailingX = Math.min(overlap, w - px - coreWidth), trailingY = Math.min(overlap, h - py - coreHeight)
        tiles.push({
          id: `${source.id}:${level}:${column}:${row}`,
          url: `${tileRoot}/${level}/${column}_${row}.jpg`,
          level, column, row, width: coreWidth + leadingX + trailingX, height: coreHeight + leadingY + trailingY,
          bounds: { x: px / exactWidth, y: py / exactHeight, width: clipWidth / exactWidth, height: clipHeight / exactHeight },
          sourceRect: { x: leadingX, y: leadingY, width: clipWidth, height: clipHeight },
        })
      }
    }
    return tiles
  }
  return []
}

import type { Observation } from "./catalog.js"
import { galleryDetailAssets } from "./gallery-detail-data.js"
import type { MosaicTile } from "./mosaic.js"

type Dimensions = Readonly<{ width: number; height: number }>
type ImageAsset = Dimensions & Readonly<{ kind: "image"; bytes: number }>
type TileAsset = Readonly<{ kind: "tiles"; levels: readonly Dimensions[] }>

export type GalleryDetailAsset = Readonly<{
  id: string
  source: string
  image: string
  imageWidth: number
  compactWidth: number
  telescope: string
}> & (ImageAsset | TileAsset)

export type GalleryDetail =
  | (ImageAsset & { readonly src: string })
  | { readonly kind: "tiles"; readonly levels: readonly (Dimensions & { readonly tiles: readonly MosaicTile[] })[] }

const assets = new Map<string, GalleryDetailAsset>(galleryDetailAssets.map(asset => [asset.id, asset]))
const tileSize = 512

export function galleryDetail(observation: Observation, base: string): GalleryDetail | undefined {
  const asset = assets.get(observation.id)
  if (!asset || observation.source !== asset.source || observation.image !== asset.image ||
      observation.imageWidth !== asset.imageWidth || observation.compactWidth !== asset.compactWidth ||
      observation.telescope !== asset.telescope) return undefined
  const folder = `gallery-detail/${asset.id}`
  if (asset.kind === "image") {
    return { kind: "image", src: `${base}${folder}.webp`, width: asset.width, height: asset.height, bytes: asset.bytes }
  }
  return {
    kind: "tiles",
    levels: asset.levels.map(({ width, height }) => {
      const tiles: MosaicTile[] = []
      for (let y = 0; y < height; y += tileSize) {
        for (let x = 0; x < width; x += tileSize) {
          const w = Math.min(tileSize, width - x), h = Math.min(tileSize, height - y)
          const id = `${folder}/${width}/${x / tileSize}-${y / tileSize}.webp`
          tiles.push({ id, url: `${base}${id}`, width: w, height: h, bounds: {
            x: x / width, y: y / height, width: w / width, height: h / height,
          } })
        }
      }
      return { width, height, tiles }
    }),
  }
}

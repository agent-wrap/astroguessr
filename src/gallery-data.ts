import { Result, Schema } from "effect"
import { Catalog, type Observation } from "./catalog.js"
import apodSkyObservations from "./apod-sky-observations.json" with { type: "json" }
import { telescopeSources, type FlightRound } from "./flight.js"
import { parseGalleryId, type GalleryId } from "./gallery-id.js"
import { mosaicSkyObservation } from "./mosaic-sky.js"
import { reconstructMosaicRound, type MosaicBoard, type MosaicRound } from "./mosaic.js"
import { journalThumbnail, type JournalThumbnail } from "./observation-journal.js"
import type { RevealRegistration } from "./observation-registration.js"

type ItemFields = Readonly<{ id: GalleryId; title: string; thumbnail: JournalThumbnail }>
type CatalogRound = Extract<FlightRound, { kind: "catalog" }>
type RomanRound = Extract<FlightRound, { kind: "mosaic" }>
export type GalleryItem = ItemFields & (
  | { readonly kind: "catalog"; readonly round: CatalogRound; readonly boardTitle?: never; readonly windowNumber?: never }
  | { readonly kind: "mosaic-board"; readonly round: RomanRound; readonly boardTitle: string; readonly windowNumber?: never }
  | { readonly kind: "mosaic-window"; readonly round: RomanRound; readonly boardTitle: string; readonly windowNumber: number }
)

export interface GalleryCollection {
  readonly items: readonly GalleryItem[]
  readonly featured: readonly GalleryItem[]
  select(id: string): GalleryItem | undefined
}

const featuredIds: readonly GalleryId[] = [
  "catalog:4c3c6aa26233", "roman:large-magellanic-cloud", "catalog:euclid-ic342",
  "catalog:703095ee9c26", "catalog:spitzer-m51", "roman:galactic-center",
]
const mosaicCatalogIds = new Map([
  ["a875e8e469f9", "large-magellanic-cloud"],
  ["de8cd1f63d53", "galactic-center"],
])

const sortId = (a: { readonly id: string }, b: { readonly id: string }) => a.id.localeCompare(b.id, "en")

function romanItem(board: MosaicBoard, bounds: MosaicRound["crop"], windowNumber?: number): GalleryItem | undefined {
  const { x, y, width, height } = bounds
  const id = parseGalleryId(windowNumber === undefined && `roman:${board.id}` || `roman:${board.id}:${x}:${y}:${width}:${height}`)
  if (!id) return undefined
  const crop = reconstructMosaicRound(board, bounds)
  if (!crop) return undefined
  const astrometry = mosaicSkyObservation(board, crop)
  if (Result.isFailure(astrometry)) return undefined
  const boardTitle = board.title
  const title = windowNumber === undefined && boardTitle || `${boardTitle} · Window ${windowNumber}`
  const round: RomanRound = { kind: "mosaic", source: "Roman", board, crop, observation: astrometry.success }
  const common = { id, title, boardTitle, round, thumbnail: journalThumbnail(round) }
  if (windowNumber === undefined) return { ...common, kind: "mosaic-board" }
  return { ...common, kind: "mosaic-window", windowNumber }
}

export function createGallery(catalog: readonly Observation[], boards: readonly MosaicBoard[]): GalleryCollection {
  const items = new Map<string, GalleryItem>()
  for (const observation of [...catalog].sort(sortId)) {
    const source = telescopeSources.find(candidate => candidate === observation.telescope)
    const id = parseGalleryId(`catalog:${observation.id}`)
    if (!source || !id) continue
    const round: CatalogRound = { kind: "catalog", source, observation }
    items.set(id, { id, kind: "catalog", title: observation.name, round, thumbnail: journalThumbnail(round) })
  }
  for (const board of [...boards].sort(sortId)) {
    const overview = romanItem(board, { x: 0, y: 0, width: board.width, height: board.height })
    if (!overview) continue
    items.set(overview.id, overview)
    const windows = [...board.crops].sort(([x, y, w, h], [a, b, c, d]) => y - b || x - a || w - c || h - d)
    windows.forEach(([x, y, width, height], index) => {
      const item = romanItem(board, { x, y, width, height }, index + 1)
      if (item) items.set(item.id, item)
    })
  }
  const featured = featuredIds.flatMap(id => {
    const item = items.get(id)
    return item && [item] || []
  })
  const listed = [...items.values()].filter(item => {
    if (item.kind === "mosaic-window") return false
    if (item.kind === "mosaic-board") return true
    return !items.has(`roman:${mosaicCatalogIds.get(item.round.observation.id)}`)
  })
  return { items: listed, featured, select: id => items.get(id) }
}

export function createGalleryWithApodSky(catalog: readonly Observation[], boards: readonly MosaicBoard[]): GalleryCollection {
  return createGallery([...catalog, ...Schema.decodeUnknownSync(Catalog)(apodSkyObservations)], boards)
}

export async function loadGalleryRegistration(item: GalleryItem): Promise<RevealRegistration> {
  const registration = await import("./observation-registration.js")
  return registration.revealObservationRegistration(item.round, "gallery")
}

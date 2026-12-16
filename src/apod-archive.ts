import { Effect, Result, Schema } from "effect"
import { decodeApodImages, decodeApodSky, readApodManifest, type ApodImage } from "./apod-media.js"
import type { GalleryCollection, GalleryItem } from "./gallery-data.js"

const ApodEntry = Schema.Struct({
  date: Schema.String,
  title: Schema.String,
  url: Schema.String,
  rights: Schema.Literals(["copyright-notice", "unverified"]),
  credit: Schema.optionalKey(Schema.String),
  photographer: Schema.optionalKey(Schema.String),
  telescopes: Schema.optionalKey(Schema.Array(Schema.String)),
  objectTypes: Schema.optionalKey(Schema.Array(Schema.String)),
})
const Archive = Schema.Struct({
  version: Schema.Literal(1),
  through: Schema.String,
  entries: Schema.Array(ApodEntry),
})
type Archive = typeof Archive.Type
type Entry = typeof ApodEntry.Type

export type ArchiveFilters = Readonly<{
  title: string
  date: string
  telescope: string
  objectType: string
  photographer: string
  viewableOnly?: boolean
}>
export type ArchiveField = Exclude<keyof ArchiveFilters, "viewableOnly">
export type ArchiveStatus = "idle" | "loading" | "ready" | "unavailable"

export const archivePageSize = 20
export const nasaArchiveUrl = "https://science.nasa.gov/apod/archive/"

function day(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value)
  return Number.isFinite(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === value
}

function canonicalUrl(value: string) {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.origin !== "https://science.nasa.gov" || url.username || url.password ||
    url.search || url.hash || !url.pathname.startsWith("/image-article/") || url.pathname.length <= 15) return undefined
  return url.pathname.replace(/\/+$/, "")
}

const decode = Schema.decodeUnknownResult(Archive)
export function decodeApodArchive(value: unknown): Result.Result<Archive, Error> {
  const result = decode(value)
  if (Result.isFailure(result)) return Result.fail(new Error("The NASA APOD archive format is not supported."))
  const archive = result.success
  if (!day(archive.through) || archive.through < "1995-06-16" || archive.entries.some((entry, i) => {
    const earlier = archive.entries[i - 1]
    return !day(entry.date) || entry.date < "1995-06-16" || entry.date > archive.through ||
      !entry.title.trim() || !canonicalUrl(entry.url) || !!earlier && earlier.date <= entry.date
  })) return Result.fail(new Error("The NASA APOD archive did not pass its integrity check."))
  return Result.succeed(archive)
}

type ApodLink = { readonly date: string; readonly url: string }
function apodLink(value: unknown): ApodLink | undefined {
  if (typeof value === "object" && value !== null && "apod" in value) {
    const apod = value.apod
    if (typeof apod === "object" && apod !== null && "date" in apod && "url" in apod &&
      typeof apod.date === "string" && typeof apod.url === "string" && canonicalUrl(apod.url)) {
      return { date: apod.date, url: apod.url }
    }
  }
  return undefined
}

export type BrowseImage =
  | (ApodImage & { readonly kind: "remote"; readonly title: string })
  | { readonly kind: "catalog"; readonly item: GalleryItem; readonly title: string; readonly apodUrl: string }
type Joined = { readonly entry: Entry; readonly playable: readonly GalleryItem[]; readonly original: BrowseImage | undefined }
const fold = (value: string) => value.normalize("NFD").replace(/\p{Mark}/gu, "").toLowerCase()

export function createApodSearch(archive: Archive, gallery: GalleryCollection,
  images = decodeApodImages(undefined), sky = decodeApodSky(undefined)) {
  const byDate = new Map<string, Array<{ readonly url: string; readonly item: GalleryItem }>>()
  for (const item of gallery.items) {
    if (item.kind !== "catalog") continue
    const apod = apodLink(item.round.observation)
    if (!apod) continue
    const linked = byDate.get(apod.date) ?? []
    linked.push({ url: apod.url, item })
    byDate.set(apod.date, linked)
  }
  const index = archive.entries.map(entry => {
    const url = canonicalUrl(entry.url)
    const playable = (byDate.get(entry.date) ?? [])
      .filter(candidate => url === canonicalUrl(candidate.url)).map(candidate => candidate.item)
    const skyMatch = sky.get(entry.date)
    const item = skyMatch && gallery.select(skyMatch.galleryId)
    if (item && skyMatch && item.round.observation.source.replace(/\/$/, "") === skyMatch.releaseUrl.replace(/\/$/, "") &&
      !playable.some(row => row.id === item.id)) playable.push(item)
    const image = images.get(entry.date)
    let original: BrowseImage | undefined
    if (image && canonicalUrl(image.apodUrl) === url) original = { ...image, kind: "remote", title: entry.title }
    else if (playable[0]) original = { kind: "catalog", item: playable[0], title: entry.title, apodUrl: entry.url }
    const telescopes = [...(entry.telescopes ?? []), ...playable.map(item => item.round.source)]
    return {
      entry, playable, original,
      date: entry.date,
      title: fold(entry.title),
      telescope: fold(telescopes.join(" ")),
      objectType: fold(entry.objectTypes?.join(" ") ?? ""),
      photographer: fold([entry.photographer, entry.credit].join(" ")),
    }
  })
  const originals = new Map<string, BrowseImage>()
  for (const row of index) if (row.original) originals.set(row.date, row.original)
  return {
    through: archive.through,
    count: index.length,
    viewableCount: originals.size,
    original: (date: string) => originals.get(date),
    find(filters: ArchiveFilters): readonly Joined[] {
      const title = fold(filters.title.trim())
      const date = filters.date.trim()
      const telescope = fold(filters.telescope.trim())
      const objectType = fold(filters.objectType.trim())
      const photographer = fold(filters.photographer.trim())
      return index.filter(row => (!filters.viewableOnly || row.original !== undefined) &&
        row.title.includes(title) && row.date.startsWith(date) &&
        row.telescope.includes(telescope) && row.objectType.includes(objectType) && row.photographer.includes(photographer))
    },
  }
}

export type ApodSearch = ReturnType<typeof createApodSearch>

export function loadApodSearch(base: string, gallery: GalleryCollection) {
  return Effect.gen(function*() {
    const response = yield* Effect.tryPromise(() => fetch(`${base}apod-archive.json`, { signal: AbortSignal.timeout(20_000) }))
    if (!response.ok) return yield* Effect.fail(new Error("The NASA APOD archive is unavailable."))
    const value = yield* Effect.tryPromise((): Promise<unknown> => response.json())
    const archive = yield* Effect.fromResult(decodeApodArchive(value))
    const [images, sky] = yield* Effect.all([
      readApodManifest(base, "apod-images.json"), readApodManifest(base, "apod-sky-matches.json"),
    ], { concurrency: 2 })
    return createApodSearch(archive, gallery, decodeApodImages(images), decodeApodSky(sky))
  })
}

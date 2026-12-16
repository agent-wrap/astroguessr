import { Effect, Result, Schema } from "effect"

const licenses = Schema.Literals(["NASA media usage", "CC BY 4.0"])
const Image = Schema.Struct({
  apodUrl: Schema.NonEmptyString,
  imageUrl: Schema.NonEmptyString,
  releaseUrl: Schema.NonEmptyString,
  credit: Schema.NonEmptyString,
  license: licenses,
  licenseUrl: Schema.NonEmptyString,
})
const Sky = Schema.Struct({
  galleryId: Schema.NonEmptyString, releaseUrl: Schema.NonEmptyString, credit: Schema.NonEmptyString, license: Schema.NonEmptyString,
})
export type ApodImage = typeof Image.Type
type Sky = typeof Sky.Type

const nasaTerms = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
const esaTerms = new Map([
  ["esahubble.org", "https://esahubble.org/copyright/"],
  ["esawebb.org", "https://esawebb.org/copyright/"],
  ["www.eso.org", "https://www.eso.org/public/copyright/"],
])

function https(value: string) {
  if (!URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash) return url
  return undefined
}

export function safeApodImage(image: ApodImage): boolean {
  const src = https(image.imageUrl), release = https(image.releaseUrl)
  if (!src || !release || release.search) return false
  if (image.license === "NASA media usage") {
    if (image.licenseUrl !== nasaTerms || release.hostname !== "science.nasa.gov" ||
      src.hostname !== "assets.science.nasa.gov" || src.search !== "?w=2048&h=2048&fit=clip") return false
    if (image.apodUrl === image.releaseUrl) return release.pathname.startsWith("/image-article/") &&
      /^\/dynamicimage\/assets\/science\/cds\/apod\/apod\/.+\.(?:jpe?g|png|webp)$/i.test(src.pathname)
    const pia = /^\/dynamicimage\/assets\/science\/psd\/photojournal\/pia\/pia(\d{2})\/pia(\d{5})\/PIA(\d{5})\.jpg$/
      .exec(src.pathname)
    return /^\/photojournal\/[^/]+\/$/.test(release.pathname) && !!pia &&
      pia[2] === pia[3] && pia[2]?.startsWith(pia[1] ?? "") === true
  }
  if (src.search) return false
  const terms = esaTerms.get(release.hostname)
  const releaseId = /\/images\/([a-z0-9_-]+)\/$/.exec(release.pathname)?.[1]
  if (!terms || image.licenseUrl !== terms || !releaseId) return false
  if (release.hostname === "www.eso.org") {
    return release.pathname.startsWith("/public/images/") && src.hostname === "cdn.eso.org" &&
      src.pathname === `/images/screen/${releaseId}.jpg`
  }
  return src.hostname === `cdn.${release.hostname}` && src.pathname === `/archives/images/screen/${releaseId}.jpg`
}

function byDate<T>(payload: unknown, decode: (value: unknown) => T | undefined) {
  const rows = new Map<string, T>()
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return rows
  for (const [date, raw] of Object.entries(payload)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue
    const row = decode(raw)
    if (row) rows.set(date, row)
  }
  return rows
}

const image = Schema.decodeUnknownResult(Image)
const sky = Schema.decodeUnknownResult(Sky)

export function decodeApodImages(payload: unknown): ReadonlyMap<string, ApodImage> {
  return byDate(payload, raw => {
    const result = image(raw)
    if (Result.isSuccess(result) && safeApodImage(result.success)) return result.success
    return undefined
  })
}

export function decodeApodSky(payload: unknown): ReadonlyMap<string, Sky> {
  return byDate(payload, raw => {
    const result = sky(raw)
    if (Result.isSuccess(result) && https(result.success.releaseUrl)) return result.success
    return undefined
  })
}

export function readApodManifest(base: string, file: "apod-images.json" | "apod-sky-matches.json") {
  return Effect.gen(function*() {
    const response = yield* Effect.tryPromise(() => fetch(`${base}${file}`, { signal: AbortSignal.timeout(10_000) }))
    if (!response.ok) return undefined
    return yield* Effect.tryPromise((): Promise<unknown> => response.json())
  }).pipe(Effect.catch(() => Effect.succeed(undefined)))
}

import type { Point } from "./catalog.js"
import type { FlightRound } from "./flight.js"
import { imageRegistrations, mosaicRegistrations } from "./observation-registration-data.js"
import { apodRegistrations } from "./apod-registration-data.js"
import { apodSkyRegistrations } from "./apod-sky-registration-data.js"

type Vector = readonly [number, number, number]
type SipTerm = readonly [uPower: number, vPower: number, coefficient: number]
type TanGrid = Readonly<{
  basisIcrs: readonly [tangentPoint: Vector, nativeEast: Vector, nativeNorth: Vector]
  referenceUV: Point
  cdDegPerUV: readonly [Point, Point]
}>

export type UvToIcrs =
  | (TanGrid & { readonly kind: "tan" })
  | (TanGrid & { readonly kind: "tan-sip"; readonly sipUV: readonly [readonly SipTerm[], readonly SipTerm[]] })

type Crop = readonly [x: number, y: number, width: number, height: number]
type Raster =
  | { readonly kind: "image"; readonly observationId: string; readonly image: string }
  | { readonly kind: "mosaic-crop"; readonly boardId: string; readonly crop: Crop }

export type RevealRegistration =
  | { readonly status: "verified"; readonly raster: Raster; readonly transform: UvToIcrs }
  | { readonly status: "unavailable"; readonly reason: "missing-wcs" | "unverified-raster" }

export type ImageRegistrationSource = Readonly<{
  id: string
  source: string
  telescope: FlightRound["source"]
  image: string
  widths: Point
  hashes: readonly [string, string]
  transform: UvToIcrs
}>

export type MosaicRegistrationSource = Readonly<{
  id: string
  source: string
  image: string
  size: Point
  sourcePixels: Point
  transform: TanGrid & { readonly kind: "tan" }
}>

const rad = Math.PI / 180
const images = new Map([...imageRegistrations, ...apodRegistrations].map(entry => [entry.id, entry]))
const galleryImages = new Map(apodSkyRegistrations.map(entry => [entry.id, entry]))
const mosaics = new Map(mosaicRegistrations.map(entry => [entry.id, entry]))

function correction(terms: readonly SipTerm[], u: number, v: number) {
  let sum = 0
  for (const [a, b, coefficient] of terms) sum += coefficient * u ** a * v ** b
  return sum
}

export function projectObservationUv(transform: UvToIcrs, u: number, v: number): Point | undefined {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return undefined
  const du = u - transform.referenceUV[0], dv = v - transform.referenceUV[1]
  let x = du, y = dv
  if (transform.kind === "tan-sip") {
    x += correction(transform.sipUV[0], du, dv)
    y += correction(transform.sipUV[1], du, dv)
  }
  const [eastRow, northRow] = transform.cdDegPerUV
  const east = (eastRow[0] * x + eastRow[1] * y) * rad
  const north = (northRow[0] * x + northRow[1] * y) * rad
  const [p, e, n] = transform.basisIcrs
  const a = p[0] + east * e[0] + north * n[0]
  const b = p[1] + east * e[1] + north * n[1]
  const c = p[2] + east * e[2] + north * n[2]
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c) || (!a && !b && !c)) return undefined
  return [(Math.atan2(b, a) / rad + 360) % 360, Math.atan2(c, Math.hypot(a, b)) / rad]
}

function cropTransform(parent: MosaicRegistrationSource, [x, y, width, height]: Crop): UvToIcrs {
  const { referenceUV, cdDegPerUV, basisIcrs } = parent.transform
  const [boardWidth, boardHeight] = parent.size
  const dx = width / boardWidth, dy = height / boardHeight
  return {
    kind: "tan",
    basisIcrs,
    referenceUV: [(referenceUV[0] * boardWidth - x) / width, (referenceUV[1] * boardHeight - y) / height],
    cdDegPerUV: [
      [cdDegPerUV[0][0] * dx, cdDegPerUV[0][1] * dy],
      [cdDegPerUV[1][0] * dx, cdDegPerUV[1][1] * dy],
    ],
  }
}

export function revealObservationRegistration(round: FlightRound, scope: "flight" | "gallery" = "flight"): RevealRegistration {
  const { observation } = round
  if (round.kind === "catalog") {
    let source = images.get(observation.id)
    if (scope === "gallery") source = galleryImages.get(observation.id) ?? source
    if (!source) return { status: "unavailable", reason: "missing-wcs" }
    if (source.source !== observation.source || source.telescope !== observation.telescope || source.telescope !== round.source ||
        source.image !== observation.image || source.widths[0] !== observation.imageWidth ||
        source.widths[1] !== observation.compactWidth) return { status: "unavailable", reason: "unverified-raster" }
    return {
      status: "verified", transform: source.transform,
      raster: { kind: "image", observationId: observation.id, image: observation.image },
    }
  }

  const { board, crop } = round
  const source = mosaics.get(board.id)
  if (!source) return { status: "unavailable", reason: "missing-wcs" }
  const { x, y, width, height } = crop.crop
  const [boardWidth, boardHeight] = source.size
  const bounds = crop.bounds
  if (board.source !== source.source || board.imagePath !== source.image || observation.image !== source.image ||
      observation.telescope !== "Roman" || observation.source !== source.source ||
      board.width !== boardWidth || board.height !== boardHeight ||
      board.sourcePixels.width !== source.sourcePixels[0] || board.sourcePixels.height !== source.sourcePixels[1] ||
      crop.boardId !== board.id || crop.imageSize[0] !== boardWidth || crop.imageSize[1] !== boardHeight ||
      ![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
      x + width > boardWidth || y + height > boardHeight ||
      bounds.x !== x / boardWidth || bounds.y !== y / boardHeight ||
      bounds.width !== width / boardWidth || bounds.height !== height / boardHeight) {
    return { status: "unavailable", reason: "unverified-raster" }
  }

  const window: Crop = [x, y, width, height]
  return {
    status: "verified", transform: cropTransform(source, window),
    raster: { kind: "mosaic-crop", boardId: board.id, crop: window },
  }
}

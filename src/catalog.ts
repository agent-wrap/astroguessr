import { Result, Schema } from "effect"

export const Coordinate = Schema.Tuple([Schema.Number, Schema.Number])
export type Point = typeof Coordinate.Type
export const ApodDate = Schema.String.check(Schema.makeFilter(value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const day = new Date(value)
  return Number.isFinite(day.valueOf()) && day.toISOString().slice(0, 10) === value
}))
export const ApodCredit = Schema.Struct({
  url: Schema.String.check(Schema.isPattern(/^https:\/\/science\.nasa\.gov\/image-article\/apod-(?:apod-)?[a-z0-9-]+\/$/)),
  date: ApodDate,
  credit: Schema.NonEmptyString,
})
export const Round = Schema.Struct({
  id: Schema.String, name: Schema.String, image: Schema.String,
  imageWidth: Schema.Int, compactWidth: Schema.Int,
  telescope: Schema.String, instrument: Schema.String,
  center: Coordinate, footprint: Schema.Array(Coordinate), fovDeg: Coordinate,
  imageUpPositionAngleDeg: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(360))),
  distanceLy: Schema.Number, uncertaintyLy: Schema.Number, distanceSource: Schema.String,
  distanceCitation: Schema.String, difficultyDeg: Schema.Number,
  filters: Schema.Array(Schema.String), colors: Schema.Array(Schema.String),
  credit: Schema.String, license: Schema.String, source: Schema.String,
  hint: Schema.String, constellation: Schema.String, explanation: Schema.String,
  astrometry: Schema.String,
  apod: Schema.optionalKey(ApodCredit),
})
export type Observation = typeof Round.Type
export const Catalog = Schema.Array(Round)
const decode = Schema.decodeUnknownResult(Catalog)
export function decodeCatalog(value: unknown) {
  const decoded = decode(value)
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  const rounds = decoded.success
  const validPoint = ([ra, dec]: Point) => Number.isFinite(ra) && ra >= 0 && ra < 360 &&
    Number.isFinite(dec) && Math.abs(dec) <= 90
  if (rounds.length < 5 || new Set(rounds.map(r => r.id)).size !== rounds.length ||
    rounds.some(r => !/^frames\/[0-9a-f]{12}\.webp$/.test(r.image) ||
      r.compactWidth <= 0 || r.imageWidth <= r.compactWidth ||
      !validPoint(r.center) || r.footprint.length < 3 || r.footprint.some(p => !validPoint(p)) ||
      [...r.fovDeg, r.difficultyDeg, r.distanceLy, r.uncertaintyLy].some(v => !Number.isFinite(v) || v <= 0))) {
    return Result.fail(new Error("The mission catalog failed its integrity check."))
  }
  return Result.succeed(rounds)
}

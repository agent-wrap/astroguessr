import { Schema } from "effect"

export const Coordinate = Schema.Tuple([Schema.Number, Schema.Number])
const Round = Schema.Struct({
  id: Schema.String, name: Schema.String, image: Schema.String,
  telescope: Schema.String, instrument: Schema.String,
  center: Coordinate, footprint: Schema.Array(Coordinate), fovDeg: Coordinate,
  distanceLy: Schema.Number, uncertaintyLy: Schema.Number, distanceSource: Schema.String,
  distanceCitation: Schema.String, difficultyDeg: Schema.Number,
  filters: Schema.Array(Schema.String), colors: Schema.Array(Schema.String),
  credit: Schema.String, license: Schema.String, source: Schema.String,
  hint: Schema.String, constellation: Schema.String, explanation: Schema.String,
  astrometry: Schema.String,
})
const decode = Schema.decodeUnknownSync(Schema.Array(Round))
export function decodeCatalog(value) {
  const rounds = decode(value)
  const validPoint = ([ra, dec]) => Number.isFinite(ra) && ra >= 0 && ra < 360 &&
    Number.isFinite(dec) && Math.abs(dec) <= 90
  if (rounds.length < 5 || new Set(rounds.map(r => r.id)).size !== rounds.length ||
    rounds.some(r => !/^frames\/[0-9a-f]{12}\.webp$/.test(r.image) ||
      !validPoint(r.center) || r.footprint.length < 3 || r.footprint.some(p => !validPoint(p)) ||
      [...r.fovDeg, r.difficultyDeg, r.distanceLy, r.uncertaintyLy].some(v => !Number.isFinite(v) || v <= 0))) {
    throw new Error("The mission catalog failed its integrity check.")
  }
  return rounds
}

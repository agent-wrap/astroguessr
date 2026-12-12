import { Schema } from "effect"
import { dot, vector } from "./astro.js"
import type { Point } from "./catalog.js"
import table from "./constellation-boundaries.json" with { type: "json" }

const Vector = Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])
const Boundaries = Schema.Struct({
  matrix: Schema.Tuple([Vector, Vector, Vector]),
  rows: Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.String])),
  names: Schema.Record(Schema.String, Schema.String),
})
export const constellationBoundaries = Schema.decodeUnknownSync(Boundaries)(table)

export function constellationAt(point: Point, boundary = constellationBoundaries) {
  const v = vector(point)
  const [a, b, c] = boundary.matrix
  const x = dot(a, v), y = dot(b, v), z = dot(c, v)
  const hours = ((Math.atan2(y, x) * 12 / Math.PI) + 24) % 24
  const decl = Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI
  const row = boundary.rows.find(([west, east, south]) => hours >= west && hours < east && decl >= south)
  if (!row) return "—"
  return boundary.names[row[3]] ?? "—"
}

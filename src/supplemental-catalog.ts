import { Schema } from "effect"
import { Catalog, decodeCatalog, type Observation } from "./catalog.js"

const decodeSupplement = Schema.decodeUnknownSync(Catalog)

export function mergeSupplementalCatalog(value: unknown, canonical: readonly Observation[]): readonly Observation[] {
  const supplemental = decodeSupplement(value)
  if (supplemental.some(round => round.telescope !== "Spitzer" && round.telescope !== "Euclid")) {
    throw new Error("Unknown supplemental telescope.")
  }
  return decodeCatalog([...canonical, ...supplemental])
}

import { Result, Schema } from "effect"
import { Catalog, decodeCatalog, type Observation } from "./catalog.js"

const decodeSupplement = Schema.decodeUnknownResult(Catalog)

export function mergeSupplementalCatalog(value: unknown, canonical: readonly Observation[]) {
  const decoded = decodeSupplement(value)
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  const supplemental = decoded.success
  if (supplemental.some(round => round.telescope !== "Spitzer" && round.telescope !== "Euclid")) {
    return Result.fail(new Error("Unknown supplemental telescope."))
  }
  return decodeCatalog([...canonical, ...supplemental])
}

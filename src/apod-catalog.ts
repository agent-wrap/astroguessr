import { Result, Schema } from "effect"
import { Catalog, decodeCatalog, type Observation } from "./catalog.js"

const decode = Schema.decodeUnknownResult(Catalog)

export function mergeApodCatalog(input: unknown, catalog: readonly Observation[]) {
  const decoded = decode(input)
  if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
  const featured = decoded.success
  if (featured.some(row => !row.apod || row.telescope !== "Hubble" && row.telescope !== "Webb") ||
      new Set(featured.map(row => row.apod?.url)).size !== featured.length ||
      new Set([...catalog, ...featured].map(row => row.image)).size !== catalog.length + featured.length) {
    return Result.fail(new Error("The APOD catalog failed its integrity check."))
  }
  return decodeCatalog([...catalog, ...featured])
}

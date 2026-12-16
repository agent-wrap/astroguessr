import { Context, Effect, Layer, Schema } from "effect"
import { decodeCatalog, type Observation } from "./catalog.js"
import { decodeMosaicBoards, type MosaicBoard } from "./mosaic.js"
import { mergeSupplementalCatalog } from "./supplemental-catalog.js"
import { mergeApodCatalog } from "./apod-catalog.js"

type CatalogFile = "rounds.json" | "supplemental-rounds.json" | "apod-rounds.json" | "mosaics/boards.json"
type Contents = { readonly observations: readonly Observation[]; readonly boards: readonly MosaicBoard[] }
const catalogFailure = (cause: unknown) =>
  new CatalogReadError({ message: "The observation catalog could not load. Reload to try again.", cause })
export class CatalogReadError extends Schema.TaggedError<CatalogReadError>()("CatalogReadError", {
  message: Schema.String, cause: Schema.Defect(),
}) {}

export class CatalogReader extends Context.Service<CatalogReader, {
  readonly load: Effect.Effect<Contents, CatalogReadError>
}>()("astroguessr/CatalogReader") {
  static layer(read: (file: CatalogFile, signal: AbortSignal) => Promise<unknown>, resolveAsset?: (path: string) => string) {
    return CatalogReader.reader(file => Effect.tryPromise({ try: signal => read(file, signal), catch: catalogFailure }), resolveAsset)
  }

  private static reader(read: (file: CatalogFile) => Effect.Effect<unknown, CatalogReadError>, resolveAsset?: (path: string) => string) {
    return Layer.succeed(CatalogReader, {
      load: Effect.gen(function*() {
        const [canonical, supplemental, apod, mosaics] = yield* Effect.all([
          read("rounds.json"), read("supplemental-rounds.json"), read("apod-rounds.json"), read("mosaics/boards.json"),
        ], { concurrency: "unbounded" })
        const rounds = yield* Effect.fromResult(decodeCatalog(canonical)).pipe(Effect.mapError(catalogFailure))
        const expanded = yield* Effect.fromResult(mergeSupplementalCatalog(supplemental, rounds)).pipe(Effect.mapError(catalogFailure))
        const observations = yield* Effect.fromResult(mergeApodCatalog(apod, expanded)).pipe(Effect.mapError(catalogFailure))
        const boards = yield* Effect.fromResult(decodeMosaicBoards(mosaics, resolveAsset)).pipe(Effect.mapError(catalogFailure))
        return { observations, boards }
      }),
    })
  }

  static browser(base: string) {
    return CatalogReader.reader(file => Effect.gen(function*() {
      const response = yield* Effect.tryPromise({ try: signal => fetch(`${base}${file}`, { signal }), catch: catalogFailure })
      if (!response.ok) return yield* catalogFailure(new Error(`${file} returned HTTP ${response.status}`))
      return yield* Effect.tryPromise({
        try: async () => {
          const value: unknown = await response.json()
          return value
        },
        catch: catalogFailure,
      })
    }), path => `${base}${path}`)
  }
}

import { Context, Effect, Layer, Schema } from "effect"
import { decodeCatalog, type Observation } from "./catalog.js"
import { decodeMosaicBoards, type MosaicBoard } from "./mosaic.js"
import { mergeSupplementalCatalog } from "./supplemental-catalog.js"

type CatalogFile = "rounds.json" | "supplemental-rounds.json" | "mosaics/boards.json"
type Contents = { readonly observations: readonly Observation[]; readonly boards: readonly MosaicBoard[] }
export class CatalogReadError extends Schema.TaggedError<CatalogReadError>()("CatalogReadError", {
  message: Schema.String, cause: Schema.Defect(),
}) {}

export class CatalogReader extends Context.Service<CatalogReader, {
  readonly load: Effect.Effect<Contents, CatalogReadError>
}>()("astraguessr/CatalogReader") {
  static layer(read: (file: CatalogFile, signal: AbortSignal) => Promise<unknown>, resolveAsset?: (path: string) => string) {
    return Layer.succeed(CatalogReader, {
      load: Effect.tryPromise({
        try: async signal => {
          const [canonical, supplemental, mosaics] = await Promise.all([
            read("rounds.json", signal), read("supplemental-rounds.json", signal), read("mosaics/boards.json", signal),
          ])
          return { observations: mergeSupplementalCatalog(supplemental, decodeCatalog(canonical)), boards: decodeMosaicBoards(mosaics, resolveAsset) }
        },
        catch: cause => new CatalogReadError({ message: "The observation catalog could not load. Reload to try again.", cause }),
      }),
    })
  }

  static browser(base: string) {
    return CatalogReader.layer(async (file, signal) => {
      const response = await fetch(`${base}${file}`, { signal })
      if (!response.ok) throw new Error(`${file} returned HTTP ${response.status}`)
      const value: unknown = await response.json()
      return value
    }, path => `${base}${path}`)
  }
}

import type { HiPSMetadata } from "aladin-lite"
import { Context, Effect, Layer } from "effect"

const irsa = "https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color"
const cds = "https://alasky.cds.unistra.fr/DSS/DSSColor"
const maxOrder = 9
const tileSize = 512
const creatorDid = "ivo://CDS/P/DSS2/color"
export const dssMetadata = {
  name: "DSS2 Color", maxOrder, tileSize, creatorDid, skyFraction: 1, cooFrame: "equatorial", imgFormat: "jpeg",
} satisfies HiPSMetadata

export type SurveySampling = { readonly maxOrder: number; readonly tileSize: number }

export function nativeSurveyFov(width: number, sampling: SurveySampling = dssMetadata) {
  return width * (180 / Math.PI) * Math.sqrt(Math.PI / 3) / (2 ** sampling.maxOrder * sampling.tileSize)
}

export function surveyOrder(fov: number, width: number, sampling: SurveySampling = dssMetadata) {
  const order = sampling.maxOrder + Math.ceil(Math.log2(nativeSurveyFov(width, sampling) / fov))
  return Math.max(0, Math.min(sampling.maxOrder, order))
}

export function fieldFraming(field: readonly [number, number], width: number, height: number, sampling: SurveySampling = dssMetadata) {
  const context = Math.hypot(...field) * 3 * Math.max(1, width / Math.max(1, height))
  return Math.min(360, Math.max(context, nativeSurveyFov(width, sampling)))
}

const findDssSurvey = Effect.fnUntraced(function* <E>(probe: (root: string) => Effect.Effect<boolean, E>) {
  for (const root of [irsa, cds]) {
    if (yield* probe(root)) return root
  }
  return yield* Effect.fail(new Error("Neither DSS2 mirror is available."))
})

export function selectDssSurvey(probe: (root: string) => Promise<boolean>) {
  return Effect.runPromise(findDssSurvey(root => Effect.tryPromise({ try: () => probe(root), catch: cause => cause })))
}

export function surveyReader(transport: typeof fetch = fetch, lifetime?: AbortSignal) {
  let warmed: Promise<string> | undefined
  const probe = Effect.fnUntraced(function* (root: string) {
    if (lifetime?.aborted) {
      const reason: unknown = lifetime.reason
      return yield* Effect.fail(reason)
    }
    const timeout = AbortSignal.timeout(2200)
    const available = yield* Effect.tryPromise({
      try: async () => {
        const response = await transport(`${root}/properties`, {
          signal: lifetime && AbortSignal.any([lifetime, timeout]) || timeout,
        })
        if (!response.ok) return false
        const properties = await response.text()
        return /^creator_did\s*=\s*ivo:\/\/CDS\/P\/DSS2\/color\s*$/m.test(properties) &&
          /^hips_order\s*=\s*9\s*$/m.test(properties) && /^hips_tile_width\s*=\s*512\s*$/m.test(properties)
      },
      catch: cause => cause,
    }).pipe(Effect.orElseSucceed(() => false))
    if (lifetime?.aborted) {
      const reason: unknown = lifetime.reason
      return yield* Effect.fail(reason)
    }
    return available
  })
  return {
    fetch(input: RequestInfo | URL, init?: RequestInit) {
      return transport(input, init)
    },
    prepareDss() {
      // Install the shared promise before a closed scope can fail the probe synchronously.
      warmed ??= Promise.resolve().then(() => Effect.runPromise(findDssSurvey(probe).pipe(Effect.tapError(() => Effect.sync(() => {
        warmed = undefined
      })))))
      return warmed
    },
  }
}

export class SurveyReader extends Context.Service<SurveyReader, ReturnType<typeof surveyReader>>()("astroguessr/SurveyReader") {
  static layer(transport: typeof fetch = fetch) {
    return Layer.effect(SurveyReader, Effect.gen(function*() {
      const session = yield* Effect.acquireRelease(
        Effect.sync(() => new AbortController()), controller => Effect.sync(() => controller.abort()),
      )
      return surveyReader(transport, session.signal)
    }))
  }
}

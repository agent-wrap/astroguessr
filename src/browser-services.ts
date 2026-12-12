import { Context, Effect, Layer, Schema } from "effect"
import type { Atlas, startAtlas, prepareAtlas } from "./atlas.js"
import { BrowserPreferences } from "./browser-preferences.js"
import type { FlightRound } from "./flight.js"
import { mountMosaicClue } from "./mosaic-clue.js"
import { loadMosaicImage } from "./mosaic.js"
import { bindMusic } from "./music.js"
import { drawOpticBackdrop, imageOpticalSource, mountOptics } from "./optics.js"
import type { mountSkyLabels } from "./sky-labels.js"
import { SurveyReader } from "./survey.js"

type SkyDriver = {
  readonly startAtlas: typeof startAtlas
  readonly boundary: Awaited<ReturnType<typeof prepareAtlas>>
  readonly mountLabels: typeof mountSkyLabels
}
export class BrowserResourceError extends Schema.TaggedError<BrowserResourceError>()("BrowserResourceError", {
  resource: Schema.Literals(["sky", "clue"]), cause: Schema.Defect(),
}) {}

async function prepareSky(signal: AbortSignal, surveys: SurveyReader["Service"]): Promise<SkyDriver> {
  surveys.prepareDss().catch(() => undefined)
  const [{ startAtlas: start, prepareAtlas: prepare }, { mountSkyLabels: mountLabels }] = await Promise.all([
    import("./atlas.js"), import("./sky-labels.js"),
  ])
  signal.throwIfAborted()
  const boundary = await prepare()
  signal.throwIfAborted()
  return {
    startAtlas: (host, boundary, cursor, pin, roll, fov) => start(host, boundary, cursor, pin, roll, fov, surveys),
    boundary, mountLabels,
  }
}

function frame(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("The browser session ended."))
      return
    }
    const id = requestAnimationFrame(() => {
      signal.removeEventListener("abort", stop)
      resolve()
    })
    function stop() {
      cancelAnimationFrame(id)
      reject(new Error("The browser session ended."))
    }
    signal.addEventListener("abort", stop, { once: true })
  })
}

export const nextBrowserFrame = Effect.promise(frame)

function makeSky(prepare: (signal: AbortSignal) => Promise<SkyDriver>, nextFrame: typeof frame) {
  const session = new AbortController()
  let preparation: Promise<SkyDriver> | undefined
  let mounting: symbol | undefined
  let active: { atlas: Atlas; dispose: () => void } | undefined
  function warm() {
    preparation ??= prepare(session.signal).catch((error: unknown) => {
      preparation = undefined
      throw error
    })
    return preparation
  }
  return {
    dispose() {
      session.abort()
      const previous = active
      active = undefined
      previous?.dispose()
    },
    current: () => active?.atlas,
    warm: Effect.tryPromise({ try: warm, catch: cause => new BrowserResourceError({ resource: "sky", cause }) }),
    mount: (install: (driver: SkyDriver) => { atlas: Atlas; dispose: () => void }) => Effect.tryPromise({
      try: async caller => {
        const signal = AbortSignal.any([session.signal, caller])
        const token = Symbol()
        mounting = token
        await nextFrame(signal)
        await nextFrame(signal)
        const driver = await warm()
        signal.throwIfAborted()
        if (mounting !== token) return false
        const previous = active
        active = undefined
        previous?.dispose()
        active = install(driver)
        return true
      },
      catch: cause => new BrowserResourceError({ resource: "sky", cause }),
    }),
  }
}

export class SkySession extends Context.Service<SkySession, ReturnType<typeof makeSky>>()("astraguessr/SkySession") {
  static layer(prepare: (signal: AbortSignal, surveys: SurveyReader["Service"]) => Promise<SkyDriver> = prepareSky, nextFrame = frame) {
    return Layer.effect(SkySession, Effect.gen(function*() {
      const surveys = yield* SurveyReader
      return yield* Effect.acquireRelease(
        Effect.sync(() => makeSky(signal => prepare(signal, surveys), nextFrame)), sky => Effect.sync(sky.dispose),
      )
    }))
  }
}

function makeClue() {
  const session = new AbortController()
  let mounted: ReturnType<typeof mountOptics> | undefined
  let disposeClue: (() => void) | undefined
  let active: HTMLElement | undefined
  let current = new AbortController()
  let latest = 0
  function dispose() {
    mounted?.destroy()
    disposeClue?.()
    mounted = undefined
    disposeClue = undefined
    active = undefined
  }
  function discard() {
    current.abort()
    dispose()
  }
  return {
    close() {
      session.abort()
      discard()
    },
    discard,
    fit: (fill?: boolean) => mounted?.fit(fill),
    magnify: (amount: number) => mounted?.magnify(amount),
    stop: () => mounted?.stop(),
    show: (request: number, round: () => FlightRound) => Effect.tryPromise({
      try: async caller => {
        if (request < latest || session.signal.aborted) return false
        latest = request
        current.abort()
        current = new AbortController()
        const signal = AbortSignal.any([caller, current.signal, session.signal])
        try {
          await frame(signal)
          const port = document.getElementById("optics"), surface = document.getElementById("observation-image")
          const backdrop = document.getElementById("observation-backdrop")
          if (!port) throw new Error("Missing observation mount.")
          const entry = round()
          if (entry.kind === "mosaic" && surface instanceof HTMLCanvasElement) {
            dispose()
            const image = await loadMosaicImage(entry.board, signal)
            signal.throwIfAborted()
            if (!surface.isConnected) return false
            if (backdrop instanceof HTMLCanvasElement) drawOpticBackdrop(backdrop, image, entry.crop.bounds)
            const clue = mountMosaicClue(surface, entry.board, entry.crop, image)
            disposeClue = clue.destroy
            mounted = mountOptics(port, clue)
          } else if (entry.kind === "catalog" && surface instanceof HTMLImageElement) {
            if (active !== surface) dispose()
            await surface.decode()
            signal.throwIfAborted()
            if (!surface.isConnected) return false
            if (backdrop instanceof HTMLCanvasElement) drawOpticBackdrop(backdrop, surface)
            if (active !== surface) mounted = mountOptics(port, imageOpticalSource(surface))
            else mounted?.fit()
          } else throw new Error("Observation clue and mount do not match.")
          active = surface
          return true
        } catch (cause) {
          if (signal.aborted) return false
          dispose()
          throw cause
        }
      },
      catch: cause => new BrowserResourceError({ resource: "clue", cause }),
    }),
  }
}

export class ClueView extends Context.Service<ClueView, ReturnType<typeof makeClue>>()("astraguessr/ClueView") {
  static readonly live = Layer.effect(ClueView, Effect.acquireRelease(
    Effect.sync(makeClue), clue => Effect.sync(clue.close),
  ))
}

export class AudioBinding extends Context.Service<AudioBinding, {
  readonly bind: (root: HTMLElement, source: string, notify: Parameters<typeof bindMusic>[2]) => Effect.Effect<void, never, import("effect").Scope.Scope>
}>()("astraguessr/AudioBinding") {
  static readonly live = Layer.effect(AudioBinding, Effect.map(BrowserPreferences, preferences => ({
    bind: (root, source, notify) => Effect.acquireRelease(
      Effect.sync(() => bindMusic(root, source, notify, preferences)), stop => Effect.sync(stop),
    ).pipe(Effect.asVoid),
  })))
}

import { Context, Effect, Layer, Result, Schema } from "effect"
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

type PreparedSky = Result.Result<SkyDriver, unknown>
async function prepareSky(signal: AbortSignal, surveys: SurveyReader["Service"]): Promise<PreparedSky> {
  if (signal.aborted) return Result.fail(signal.reason)
  // Aladin 3.9.5 caches its WebGL check at import time, including failure.
  const probe = document.createElement("canvas").getContext("webgl2")
  if (!probe) return Result.fail(new Error("WebGL 2 is not currently available."))
  probe.getExtension("WEBGL_lose_context")?.loseContext()
  surveys.prepareDss().catch(() => undefined)
  const [{ startAtlas: start, prepareAtlas: prepare }, { mountSkyLabels: mountLabels }] = await Promise.all([
    import("./atlas.js"), import("./sky-labels.js"),
  ])
  if (signal.aborted) return Result.fail(signal.reason)
  const boundary = await prepare()
  if (signal.aborted) return Result.fail(signal.reason)
  return Result.succeed({
    startAtlas: (host, boundary, cursor, pin, roll, fov) => start(host, boundary, cursor, pin, roll, fov, surveys),
    boundary, mountLabels,
  })
}

function frame(signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    if (signal.aborted) {
      resolve(false)
      return
    }
    const id = requestAnimationFrame(() => {
      signal.removeEventListener("abort", stop)
      resolve(true)
    })
    function stop() {
      cancelAnimationFrame(id)
      resolve(false)
    }
    signal.addEventListener("abort", stop, { once: true })
  })
}

export const nextBrowserFrame = Effect.promise(frame).pipe(Effect.asVoid)

type NextFrame = (signal: AbortSignal) => Promise<boolean | void>
function makeSky(prepare: (signal: AbortSignal) => Promise<PreparedSky>, nextFrame: NextFrame) {
  const session = new AbortController()
  let preparation: Promise<PreparedSky> | undefined
  let mounting: symbol | undefined
  let active: { atlas: Atlas; dispose: () => void } | undefined
  function warm() {
    preparation ??= prepare(session.signal).then(result => {
      if (Result.isFailure(result)) preparation = undefined
      return result
    }, (cause: unknown) => {
      preparation = undefined
      return Result.fail(cause)
    })
    return preparation
  }
  function clear() {
    mounting = undefined
    const previous = active
    active = undefined
    previous?.dispose()
  }
  return {
    clear,
    dispose() {
      session.abort()
      clear()
    },
    current: () => active?.atlas,
    warm: Effect.tryPromise({ try: warm, catch: cause => new BrowserResourceError({ resource: "sky", cause }) }).pipe(
      Effect.flatMap(result => Effect.fromResult(result).pipe(
        Effect.mapError(cause => new BrowserResourceError({ resource: "sky", cause })),
      )),
    ),
    mount: (install: (driver: SkyDriver) => Result.Result<{ atlas: Atlas; dispose: () => void }, unknown>) => Effect.tryPromise({
      try: async caller => {
        const signal = AbortSignal.any([session.signal, caller])
        if (signal.aborted) return Result.succeed(false)
        const token = Symbol()
        mounting = token
        const prepared = warm()
        if (await nextFrame(signal) === false || await nextFrame(signal) === false) return Result.succeed(false)
        const driver = await prepared
        if (signal.aborted || mounting !== token) return Result.succeed(false)
        if (Result.isFailure(driver)) return Result.fail(driver.failure)
        const previous = active
        active = undefined
        previous?.dispose()
        const installed = install(driver.success)
        if (Result.isFailure(installed)) return Result.fail(installed.failure)
        active = installed.success
        return Result.succeed(true)
      },
      catch: cause => new BrowserResourceError({ resource: "sky", cause }),
    }).pipe(Effect.flatMap(result => Effect.fromResult(result).pipe(
      Effect.mapError(cause => new BrowserResourceError({ resource: "sky", cause })),
    ))),
  }
}

export class SkySession extends Context.Service<SkySession, ReturnType<typeof makeSky>>()("astroguessr/SkySession") {
  static layer(prepare?: (signal: AbortSignal, surveys: SurveyReader["Service"]) => Promise<SkyDriver>, nextFrame: NextFrame = frame) {
    return Layer.effect(SkySession, Effect.gen(function*() {
      const surveys = yield* SurveyReader
      async function load(signal: AbortSignal): Promise<PreparedSky> {
        if (prepare) return Result.succeed(await prepare(signal, surveys))
        return prepareSky(signal, surveys)
      }
      return yield* Effect.acquireRelease(
        Effect.sync(() => makeSky(load, nextFrame)), sky => Effect.sync(sky.dispose),
      )
    }))
  }
}

function makeClue() {
  const session = new AbortController()
  let mounted: ReturnType<typeof mountOptics> | undefined
  let disposeClue: (() => void) | undefined
  let active: HTMLElement | undefined
  let decoded: { request: number; round: FlightRound; image: HTMLImageElement; detailedCrop?: () => HTMLCanvasElement | undefined } | undefined
  let current = new AbortController()
  let latest = 0
  function dispose() {
    mounted?.destroy()
    disposeClue?.()
    mounted = undefined
    disposeClue = undefined
    active = undefined
    decoded = undefined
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
    decodedClue: (request: number) => decoded?.request === request && decoded || undefined,
    show: (request: number, round: () => Result.Result<FlightRound, unknown>, retry: number) => Effect.tryPromise({
      try: async caller => {
        if (request < latest || session.signal.aborted) return Result.succeed(false)
        latest = request
        current.abort()
        current = new AbortController()
        const signal = AbortSignal.any([caller, current.signal, session.signal])
        try {
          if (!(await frame(signal))) return Result.succeed(false)
          const port = document.getElementById("optics"), surface = document.getElementById("observation-image")
          const backdrop = document.getElementById("observation-backdrop")
          const fail = (cause: unknown) => {
            dispose()
            return Result.fail(cause)
          }
          if (!port) return fail(new Error("Missing observation mount."))
          const selected = round()
          if (Result.isFailure(selected)) return fail(selected.failure)
          const entry = selected.success
          if (entry.kind === "mosaic" && surface instanceof HTMLCanvasElement) {
            dispose()
            const image = await loadMosaicImage(entry.board, signal, retry)
            if (signal.aborted || !surface.isConnected) return Result.succeed(false)
            if (Result.isFailure(image)) return fail(image.failure)
            if (backdrop instanceof HTMLCanvasElement) drawOpticBackdrop(backdrop, image.success, entry.crop.bounds)
            const clue = mountMosaicClue(surface, entry.board, entry.crop, image.success)
            if (Result.isFailure(clue)) return fail(clue.failure)
            disposeClue = clue.success.destroy
            mounted = mountOptics(port, clue.success)
            decoded = { request, round: entry, image: image.success, detailedCrop: clue.success.decodedCrop }
          } else if (entry.kind === "catalog" && surface instanceof HTMLImageElement) {
            if (active !== surface) dispose()
            await surface.decode()
            if (signal.aborted || !surface.isConnected) return Result.succeed(false)
            if (backdrop instanceof HTMLCanvasElement) drawOpticBackdrop(backdrop, surface)
            if (active !== surface) mounted = mountOptics(port, imageOpticalSource(surface))
            else mounted?.fit()
            decoded = { request, round: entry, image: surface }
          } else return fail(new Error("Observation clue and mount do not match."))
          active = surface
          return Result.succeed(true)
        } catch (cause) {
          if (signal.aborted) return Result.succeed(false)
          dispose()
          return Result.fail(cause)
        }
      },
      catch: cause => new BrowserResourceError({ resource: "clue", cause }),
    }).pipe(Effect.flatMap(result => Effect.fromResult(result).pipe(
      Effect.mapError(cause => new BrowserResourceError({ resource: "clue", cause })),
    ))),
  }
}

export class ClueView extends Context.Service<ClueView, ReturnType<typeof makeClue>>()("astroguessr/ClueView") {
  static readonly live = Layer.effect(ClueView, Effect.acquireRelease(
    Effect.sync(makeClue), clue => Effect.sync(clue.close),
  ))
}

export class AudioBinding extends Context.Service<AudioBinding, {
  readonly bind: (root: HTMLElement, source: string, notify: Parameters<typeof bindMusic>[2]) => Effect.Effect<void, never, import("effect").Scope.Scope>
}>()("astroguessr/AudioBinding") {
  static readonly live = Layer.effect(AudioBinding, Effect.map(BrowserPreferences, preferences => ({
    bind: (root, source, notify) => Effect.acquireRelease(
      Effect.sync(() => bindMusic(root, source, notify, preferences)), stop => Effect.sync(stop),
    ).pipe(Effect.asVoid),
  })))
}

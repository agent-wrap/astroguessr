import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Deferred, Effect, Layer, Result } from "effect"
import type { Atlas } from "../src/atlas.js"
import { SkySession } from "../src/browser-services.js"
import { CatalogReader } from "../src/catalog-reader.js"
import { SurveyReader } from "../src/survey.js"

const fixtureCatalog = CatalogReader.layer(async file => {
  const json: unknown = JSON.parse(await readFile(new URL(`../public/${file}`, import.meta.url), "utf8"))
  return json
})

await test("catalog loading merges the file adapter's real supplemental and mosaic manifests", async () => {
  const { observations, boards } = await Effect.runPromise(CatalogReader.use(reader => reader.load).pipe(Effect.provide(fixtureCatalog)))
  assert.ok(observations.some(observation => observation.telescope === "Spitzer"))
  assert.ok(observations.some(observation => observation.telescope === "Euclid"))
  assert.equal(boards.length, 2)

  const failed = await Effect.runPromise(CatalogReader.use(reader => reader.load).pipe(
    Effect.provide(CatalogReader.layer(() => Promise.resolve({}))), Effect.result,
  ))
  assert.ok(Result.isFailure(failed))
  assert.equal(failed.failure._tag, "CatalogReadError")
})

await test("closing the survey scope aborts a warm probe and never requests the fallback mirror", async () => {
  let observed: AbortSignal | null | undefined
  const requested: unknown[] = []
  await Effect.runPromise(Effect.gen(function*() {
    const started = yield* Deferred.make<void>()
    const transport: typeof fetch = (url, init) => new Promise((_, reject) => {
      requested.push(url)
      observed = init?.signal
      observed?.addEventListener("abort", () => reject(new Error("request aborted")), { once: true })
      Effect.runSync(Deferred.succeed(started, undefined))
    })
    yield* Effect.gen(function*() {
      const reader = yield* SurveyReader
      reader.prepareDss().catch(() => undefined)
      yield* Deferred.await(started)
    }).pipe(Effect.provide(SurveyReader.layer(transport)))
  }).pipe(Effect.timeout("1 second")))
  assert.ok(observed?.aborted)
  assert.equal(requested.length, 1)
})
const noop = () => {}
const atlas: Atlas = {
  zoom: noop, reset: noop, target: noop, pan: noop, roll: noop, resetOrientation: noop, pinCenter: noop,
  setProjection: noop, beginMotion: noop, stopMotion: noop, endMotion: noop, stepMotion: noop,
  setFrameVisible: noop, observationFrame: () => undefined,
  mountRegistered: () => undefined, mountGuessed: () => undefined,
  subscribeProjection: () => noop, subscribeDetailStatus: () => noop, subscribeSimbadStatus: () => noop,
  subscribeImageryLayersStatus: () => noop, subscribeImageryBackdropStatus: () => noop, subscribeSurveyHints: () => noop,
  retryImageryLayer: noop, setImageryLayers: noop, setGrid: noop, setSimbadVisible: noop,
  readExploreCamera: () => undefined, restoreExploreCamera: noop, subscribeExploreCamera: () => noop, setExploreMarker: noop, setLocalHorizon: noop,
  readCameraPose: () => undefined, restoreCameraPose: noop, subscribeCameraPose: () => noop,
  dispose: noop, refreshReadings: noop, round: noop, place: noop, reveal: noop, guess: noop, field: noop,
}

const fakeSky = SkySession.layer(() => Promise.resolve({
  startAtlas: () => atlas, boundary: { matrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], rows: [], names: {} },
  mountLabels: () => assert.fail("labels are not requested by this installer"),
}), () => Promise.resolve()).pipe(Layer.provide(SurveyReader.layer()))

await test("the sky layer replaces the last mount, and every acquired mount is released exactly once", async () => {
  const history: string[] = []
  for (const count of [1, 4, 2, 7]) {
    await Effect.runPromise(Effect.gen(function*() {
      const sky = yield* SkySession
      assert.equal(sky.current(), undefined)
      for (let i = 0; i < count; i++) {
        const id = `${count}/${i}`
        assert.equal(yield* sky.mount(() => {
          history.push(`mount ${id}`)
          return Result.succeed({ atlas, dispose: () => { history.push(`release ${id}`) } })
        }), true)
        assert.equal(sky.current(), atlas)
      }
    }).pipe(Effect.provide(fakeSky)))
  }
  assert.deepEqual(history, [1, 4, 2, 7].flatMap(count =>
    Array.from({ length: count }, (_, i) => [`mount ${count}/${i}`, `release ${count}/${i}`]).flat(),
  ))
})

await test("two pending sky mounts only install the current request", async () => {
  const mounted: string[] = []
  const result = await Effect.runPromise(Effect.gen(function*() {
    const sky = yield* SkySession
    const install = (name: string) => sky.mount(() => {
      mounted.push(name)
      return Result.succeed({ atlas, dispose: noop })
    })
    return yield* Effect.all([install("older"), install("newer")], { concurrency: "unbounded" })
  }).pipe(Effect.provide(fakeSky)))
  assert.deepEqual(result, [false, true])
  assert.deepEqual(mounted, ["newer"])
})

await test("sky preparation starts before the view mount frames finish", async () => {
  const steps: string[] = []
  const skyLayer = SkySession.layer(() => {
    steps.push("prepare")
    return Promise.resolve({
      startAtlas: () => atlas, boundary: { matrix: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], rows: [], names: {} },
      mountLabels: () => assert.fail("labels are not requested by this installer"),
    })
  }, () => {
    steps.push("frame")
    return Promise.resolve()
  }).pipe(Layer.provide(SurveyReader.layer()))
  await Effect.runPromise(Effect.gen(function*() {
    const sky = yield* SkySession
    yield* sky.mount(() => {
      steps.push("install")
      return Result.succeed({ atlas, dispose: noop })
    })
  }).pipe(Effect.provide(skyLayer)))
  assert.deepEqual(steps, ["prepare", "frame", "frame", "install"])
})

await test("a failed sky installer returns its cause and can be retried", async () => {
  await Effect.runPromise(Effect.gen(function*() {
    const sky = yield* SkySession
    const cause = new Error("Missing sky mount.")
    const failed = yield* Effect.result(sky.mount(() => Result.fail(cause)))
    assert.ok(Result.isFailure(failed))
    assert.equal(failed.failure.resource, "sky")
    assert.equal(failed.failure.cause, cause)
    assert.equal(sky.current(), undefined)
    assert.equal(yield* sky.mount(() => Result.succeed({ atlas, dispose: noop })), true)
    assert.equal(sky.current(), atlas)
  }).pipe(Effect.provide(fakeSky)))
})

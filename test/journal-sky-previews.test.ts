import assert from "node:assert/strict"
import test from "node:test"
import { Effect, Layer, ManagedRuntime, Result } from "effect"
import type { Point } from "../src/catalog.js"
import { journalDssPixel, JournalSkyPreviews, type JournalSkyPair, type JournalSkyPreview } from "../src/journal-sky-previews.js"
import { SurveyReader } from "../src/survey.js"

const m42: Point = [83.8221, -5.3911]
const wrap: Point = [359.997, .04]
const north: Point = [10, 89.999]
const south: Point = [320, -89.999]

function testRuntime(transport: typeof fetch, {
  malformed = (): boolean => false, encodingUnavailable = (): boolean => false,
} = {}) {
  return ManagedRuntime.make(JournalSkyPreviews.layer({
    async decode(blob) {
      const tile = Number(await blob.text())
      if (malformed()) return Result.succeed(new Uint8ClampedArray(4))
      const id = tile % 251
      const data = new Uint8ClampedArray(512 * 512 * 4)
      for (let y = 0; y < 512; y++) {
        for (let x = 0; x < 512; x++) {
          const i = 4 * (y * 512 + x)
          data[i] = id
          data[i + 1] = x % 251
          data[i + 2] = y % 251
          data[i + 3] = 255
        }
      }
      return Result.succeed(data)
    },
    async encode(rgba) {
      if (encodingUnavailable()) return Result.fail(new Error("DSS2 raster encoding is unavailable."))
      return Result.succeed(new Blob([rgba]))
    },
  }).pipe(Layer.provide(Layer.succeed(SurveyReader, {
    fetch: transport, prepareDss: () => Promise.resolve("https://survey.example"),
  }))))
}

function tileResponse(input: RequestInfo | URL) {
  const nd = /\/Norder4\/Dir0\/Npix(\d+)\.jpg$/.exec(String(input))
  assert.ok(nd?.[1], "Unexpected tile request")
  return new Response(nd[1])
}

async function pixels(preview: JournalSkyPreview) {
  assert.ok(preview.kind === "image")
  const bytes = new Uint8Array(await preview.blob.arrayBuffer())
  const at = (x: number, y: number) => Array.from(bytes.slice(4 * (96 * y + x), 4 * (96 * y + x + 1)))
  return [at(0, 0), at(95, 95), at(48, 48), at(48, 47)]
}

await test("DSS2 tile and texel mapping matches independent nested HEALPix values", () => {
  const witnesses: ReadonlyArray<readonly [Point, number, number, number]> = [
    [m42, 1339, 497, 396], [[187.2779, 2.0524], 1643, 69, 370],
    [wrap, 1216, 4, 4], [[.003, .04], 1216, 4, 4],
    [north, 255, 511, 511], [south, 2816, 0, 0],
    [[1, 41.8104], 170, 420, 91], [[220, -40], 2711, 89, 203],
  ]
  for (const [point, tile, x, y] of witnesses) assert.deepEqual(journalDssPixel(point), { order: 4, tile, x, y })
})

await test("both preview slots use the same TAN scale and correct raster axes across wrap and poles", async () => {
  const runtime = testRuntime(input => Promise.resolve(tileResponse(input)))
  try {
    const service = await runtime.runPromise(Effect.gen(function*() { return yield* JournalSkyPreviews }))
    const s = new AbortController().signal
    const a = await service.loadPair({ guess: m42, target: wrap }, s)
    const b = await service.loadPair({ guess: north, target: south }, s)
    const scenarios: ReadonlyArray<readonly [JournalSkyPreview, readonly (readonly number[])[]]> = [
      [a.guess, [[1339, 504, 494], [1339, 489, 298], [1339, 496, 395], [1339, 498, 396]]],
      [a.target, [[1216, 12, 102], [1087, 508, 417], [1216, 4, 2], [1216, 5, 4]]],
      [b.guess, [[511, 437, 464], [1023, 436, 464], [1023, 511, 511], [767, 511, 511]]],
      [b.target, [[2048, 115, 6], [2560, 115, 6], [2560, 1, 0], [2816, 1, 0]]],
    ]
    for (const [preview, values] of scenarios) assert.deepEqual(await pixels(preview), values.map(v => [...v.map(n => n % 251), 255]))
  } finally {
    await runtime.dispose()
  }
})

await test("reordered repeated entries reuse results, and concurrent calls fetch each tile only once", async () => {
  const requests: string[] = []
  const runtime = testRuntime((input, init) => {
    requests.push(String(input))
    assert.equal(init?.credentials, "omit")
    assert.equal(init?.referrerPolicy, "no-referrer")
    return Promise.resolve(tileResponse(input))
  })
  try {
    const service = await runtime.runPromise(Effect.gen(function*() { return yield* JournalSkyPreviews }))
    const signal = new AbortController().signal
    const a = { guess: m42, target: wrap }
    const b = { guess: wrap, target: m42 }
    const [original, reversed] = await Promise.all([service.loadPair(a, signal), service.loadPair(b, signal)])
    assert.ok(original.guess.kind === "image" && original.target.kind === "image")
    assert.deepEqual(reversed, { guess: original.target, target: original.guess })
    assert.ok(requests.length > 1)
    assert.equal(new Set(requests).size, requests.length)
    const seen = requests.length
    for (let i = 0; i < 24; i++) {
      const reverse = (i * 17 % 23) < 11
      const points = (reverse && b) || a
      const expected: JournalSkyPair = (reverse && reversed) || original
      assert.deepEqual(await service.loadPair(points, signal), expected)
    }
    assert.equal(requests.length, seen)
  } finally {
    await runtime.dispose()
  }
})

function latch() {
  let release = () => {}
  const promise = new Promise<void>(resolve => { release = resolve })
  return { promise, release }
}

await test("aborted callers and scope release do not decode or pin outstanding tiles", async () => {
  let requests = 0
  let canceledCount = 0
  const started = latch()
  const canceled = latch()
  const runtime = testRuntime((_input, init) => {
    requests++
    started.release()
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        canceledCount++
        canceled.release()
        reject(init.signal?.reason)
      }, { once: true })
    })
  })
  try {
    const service = await runtime.runPromise(Effect.gen(function*() { return yield* JournalSkyPreviews }))
    const current = service.loadPair({ guess: m42, target: m42 }, new AbortController().signal)
    await started.promise
    const activeRequests = requests
    assert.ok(activeRequests > 0 && activeRequests <= 3)
    const abort = new AbortController()
    const queued = service.loadPair({ guess: south, target: north }, abort.signal)
    abort.abort()
    const unavailable = { guess: { kind: "unavailable" }, target: { kind: "unavailable" } }
    assert.deepEqual(await queued, unavailable)
    assert.equal(requests, activeRequests)
    await runtime.dispose()
    await canceled.promise
    assert.deepEqual(await current, unavailable)
    assert.equal(requests, activeRequests)
    assert.equal(canceledCount, activeRequests)
  } finally {
    await runtime.dispose()
  }
})

await test("missing tile produces an honest per-slot fallback and a later visit can recover", async () => {
  let missing = true
  const runtime = testRuntime(input => {
    if (missing && String(input).includes("Npix1339")) return Promise.resolve(new Response(null, { status: 404 }))
    return Promise.resolve(tileResponse(input))
  })
  try {
    const service = await runtime.runPromise(Effect.gen(function*() { return yield* JournalSkyPreviews }))
    const signal = new AbortController().signal
    const a = await service.loadPair({ guess: m42, target: wrap }, signal)
    assert.equal(a.guess.kind, "unavailable")
    assert.equal(a.target.kind, "image")
    missing = false
    const b = await service.loadPair({ guess: m42, target: wrap }, signal)
    assert.equal(b.guess.kind, "image")
    assert.deepEqual(b.target, a.target)
  } finally {
    await runtime.dispose()
  }
})

await test("malformed raster data and an unavailable encoder never cache a failed preview", async () => {
  let malformed = true, encodingUnavailable = true, requests = 0
  const runtime = testRuntime(input => {
    requests++
    return Promise.resolve(tileResponse(input))
  }, { malformed: () => malformed, encodingUnavailable: () => encodingUnavailable })
  try {
    const service = await runtime.runPromise(Effect.gen(function*() { return yield* JournalSkyPreviews }))
    const points = { guess: m42, target: m42 }
    const signal = new AbortController().signal
    const unavailable = { guess: { kind: "unavailable" }, target: { kind: "unavailable" } }
    assert.deepEqual(await service.loadPair(points, signal), unavailable)
    const malformedRequests = requests
    assert.ok(malformedRequests > 0)
    malformed = false
    assert.deepEqual(await service.loadPair(points, signal), unavailable)
    const validRequests = requests
    assert.ok(validRequests > malformedRequests)
    encodingUnavailable = false
    const completed = await service.loadPair(points, signal)
    assert.ok(completed.guess.kind === "image" && completed.target.kind === "image")
    assert.equal(requests, validRequests)
  } finally {
    await runtime.dispose()
  }
})

import assert from "node:assert/strict"
import test from "node:test"
import { Effect, ManagedRuntime, Result } from "effect"
import { BrowserRouter } from "../src/browser-router.js"
import { defaultExploreView, encodeExploreView } from "../src/explore-view.js"
import { parseGalleryId } from "../src/gallery-id.js"
import { parseRouteHash, routeHash, type Route, type RouteLocation } from "../src/routes.js"

const location = (route: Route): RouteLocation => ({ kind: "route", route })
const home: Route = { kind: "home" }
const guess: Route = { kind: "play", flightId: "abc-123", roundIndex: 2, view: "guess" }
const report: Route = { kind: "report", flightId: "abc-123" }
const journal: Route = { kind: "astrodex", sort: "best-sky", grouped: true }

await test("Gallery links preserve item identity, explicit zero and a versioned sky view", () => {
  assert.equal(routeHash({ kind: "gallery" }), "#/gallery")
  assert.deepEqual(parseRouteHash("#/gallery"), location({ kind: "gallery" }))
  for (const id of ["catalog:spitzer-m51", "roman:large-magellanic-cloud", "roman:large-magellanic-cloud:5264:373:1248:936"]) {
    const itemId = parseGalleryId(id)
    assert.ok(itemId)
    const route: Route = { kind: "gallery", itemId }
    assert.equal(routeHash(route), `#/gallery/${id}`)
    assert.deepEqual(parseRouteHash(`#/gallery/${encodeURIComponent(id)}`), location(route))
  }
  const itemId = parseGalleryId("catalog:spitzer-m51")
  assert.ok(itemId)
  const base = "#/gallery/catalog:spitzer-m51"
  const view = { ...defaultExploreView, solo: "dss2" } satisfies typeof defaultExploreView
  const query = encodeExploreView(view)
  const route: Route = { kind: "gallery", itemId, opacity: 0, view }
  assert.equal(routeHash(route), `${base}?opacity=0&${query}`)
  assert.deepEqual(parseRouteHash(`${base}?${query}&opacity=0`), location(route))
  assert.deepEqual(parseRouteHash(`${base}?opacity=100`), location({ kind: "gallery", itemId, opacity: 100 }))
  assert.deepEqual(parseRouteHash(`${base}?${encodeExploreView(defaultExploreView)}`),
    location({ kind: "gallery", itemId, view: defaultExploreView }))
})

await test("Gallery rejects malformed identifiers, opacity and untrusted queries", () => {
  const gallery = "#/gallery/catalog:spitzer-m51"
  const query = encodeExploreView(defaultExploreView)
  const invalid = [
    "#/gallery?opacity=50", "#/gallery/", "#/gallery/unknown", "#/gallery/catalog:m51/extra",
    "#/gallery/catalog:m%2F51", "#/gallery/catalog:%C3", "#/gallery/roman:large-magellanic-cloud:5264",
    ...["opacity=", "opacity=00", "opacity=-1", "opacity=101", "opacity=22.5", "opacity=0&opacity=1",
      "opacity=%30", "opacity=0&", "v=1", "v=2&s=%7B%7D", "s=%7B%7D", "url=https://example.com", "flightId=local"].map(
      value => `${gallery}?${value}`),
    `${gallery}?${query}&v=1`, `${gallery}?s=${"x".repeat(4096)}`,
  ]
  for (const hash of invalid) assert.deepEqual(parseRouteHash(hash), { kind: "invalid" }, hash)
  const itemId = parseGalleryId("catalog:spitzer-m51")
  assert.ok(itemId)
  assert.equal(routeHash({ kind: "gallery", opacity: 50 }), undefined)
  assert.equal(routeHash({ kind: "gallery", itemId, opacity: NaN }), undefined)
  assert.equal(routeHash({ kind: "gallery", itemId, view: { ...defaultExploreView, expandedSurveys: ["dss2", "dss2"] } }), undefined)
})

await test("Gallery edits replace their entry and Credits traversal restores the last edit without writes", async () => {
  const first = parseGalleryId("catalog:spitzer-m51")
  const second = parseGalleryId("roman:large-magellanic-cloud")
  assert.ok(first && second)
  const entries = ["#/"]
  let index = 0
  let refresh = () => {}
  let writes = 0
  const runtime = ManagedRuntime.make(BrowserRouter.layer({
    hash: () => entries[index] ?? "",
    write(hash, mode) {
      writes++
      if (mode === "push") index++
      entries[index] = hash
    },
    listen(notify) {
      refresh = notify
      return () => {}
    },
  }))
  try {
    const router = await runtime.runPromise(BrowserRouter)
    const observed: RouteLocation[] = []
    router.subscribe(next => observed.push(next))
    await runtime.runPromise(router.navigate({ kind: "gallery" }))
    await runtime.runPromise(router.navigate({ kind: "gallery", itemId: first }, "replace"))
    for (const opacity of [100, 33, 1, 0]) {
      await runtime.runPromise(router.navigate({ kind: "gallery", itemId: second, opacity }, "replace"))
    }
    await runtime.runPromise(router.navigate({ kind: "credits" }))
    assert.deepEqual(entries, ["#/", "#/gallery/roman:large-magellanic-cloud?opacity=0", "#/credits"])
    assert.deepEqual(observed, [])
    const writesBeforeTraversal = writes
    index--
    refresh()
    refresh()
    index++
    refresh()
    assert.equal(writes, writesBeforeTraversal)
    assert.deepEqual(observed, [location({ kind: "gallery", itemId: second, opacity: 0 }), location({ kind: "credits" })])
  } finally {
    await runtime.dispose()
  }
})

await test("routes round-trip without putting local gameplay or journal contents in the URL", () => {
  const cases: ReadonlyArray<readonly [Route, string]> = [
    [home, "#/"],
    [{ kind: "credits" }, "#/credits"],
    [{ kind: "play", flightId: "abc-123", roundIndex: 0, view: "observation" }, "#/play/abc-123/0/observation"],
    [guess, "#/play/abc-123/2/guess"],
    [{ kind: "play", flightId: "abc-123", roundIndex: 2, view: "reveal" }, "#/play/abc-123/2/reveal"],
    [report, "#/play/abc-123/report"],
    [{ kind: "play", flightId: "a".repeat(80), roundIndex: Number.MAX_SAFE_INTEGER, view: "observation" },
      `#/play/${"a".repeat(80)}/9007199254740991/observation`],
    [journal, "#/astrodex?sort=best-sky&group=constellation"],
    [{ kind: "attempt", attemptId: "local_1", sort: "oldest", grouped: true, returnFlightId: "abc-123" },
      "#/astrodex/attempt/local_1?sort=oldest&group=constellation&return=abc-123"],
    [{ kind: "score", summary: { totalScore: 150, possibleScore: 10_000, attempts: 1, discoveries: 1 } },
      "#/score?v=1&t=150&p=10000&a=1&d=1"],
  ]
  for (const [route, hash] of cases) {
    assert.equal(routeHash(route), hash)
    assert.deepEqual(parseRouteHash(hash), location(route))
  }
  assert.deepEqual(parseRouteHash(""), location(home))
  assert.deepEqual(parseRouteHash("#/astrodex"), location({ kind: "astrodex", sort: "newest", grouped: false }))
  const defaultExplore: Route = { kind: "explore", view: defaultExploreView }
  assert.equal(routeHash(defaultExplore), "#/explore")
  assert.deepEqual(parseRouteHash("#/explore"), location(defaultExplore))
  assert.deepEqual(parseRouteHash(`#/explore?${encodeExploreView(defaultExploreView)}`), location(defaultExplore))
  const changed: Route = { kind: "explore", view: { ...defaultExploreView, camera: { ...defaultExploreView.camera, center: [83.5, -5] } } }
  const encoded = routeHash(changed)
  assert.ok(encoded && encoded.startsWith("#/explore?"))
  assert.deepEqual(parseRouteHash(encoded), location(changed))
})

await test("rejects malformed, huge, ambiguous, cross-origin and out-of-range fragments", () => {
  const hashes = [
    "#/credits/", "#/credits?return=explore", "#/credits/extra",
    "https://attacker.example/game/#/", "#//attacker.example", "#/play/x/1.5/guess", "#/play/x/-1/guess",
    "#/play/x/01/guess", "#/play/x/9007199254740992/guess", "#/play/x/0/guess?s=secret",
    "#/play/x/0/guess#/", "#/play/a%2fb/0/guess", "#/play/a%Q/0/guess", "#/play/x/0/guess/",
    "#/astrodex?sort=oldest&sort=newest", "#/astrodex?group=ra", "#/astrodex?return=x",
    "#/astradex?", "#/astradex/attempt/a?return=x&return=y", "#/astradex/attempt/../", "#/astradex/attempt/x\n",
    "#/score?v=2&t=0&p=10000&a=1&d=1", "#/explore?v=1&url=https://attacker.example",
    `#/astradex/attempt/${"a".repeat(81)}`, `#/explore?x=${"a".repeat(4100)}`,
  ]
  for (const hash of hashes) assert.deepEqual(parseRouteHash(hash), { kind: "invalid" }, hash)
  assert.equal(routeHash({ ...guess, roundIndex: Infinity }), undefined)
  assert.equal(routeHash({ ...report, flightId: "x/y" }), undefined)
  assert.equal(routeHash({
    kind: "explore",
    view: { ...defaultExploreView, expandedSurveys: ["dss2", "dss2"] },
  }), undefined)
})

await test("legacy list and attempt links retain context and opening the same page upgrades without pushing", async () => {
  const legacyAttempt = "#/astradex/attempt/local_1?return=abc-123&group=constellation&sort=oldest"
  const attempt: Route = { kind: "attempt", attemptId: "local_1", sort: "oldest", grouped: true, returnFlightId: "abc-123" }
  assert.deepEqual(parseRouteHash("#/astradex?sort=best-sky&group=constellation"), location(journal))
  let hash = legacyAttempt
  const writes: Array<readonly [string, "push" | "replace"]> = []
  const runtime = ManagedRuntime.make(BrowserRouter.layer({
    hash: () => hash,
    write(next, mode) {
      writes.push([next, mode])
      hash = next
    },
    listen: () => () => {},
  }))
  try {
    const router = await runtime.runPromise(BrowserRouter)
    assert.deepEqual(router.current(), location(attempt))
    assert.deepEqual(writes, [])
    const observed: RouteLocation[] = []
    router.subscribe(next => observed.push(next))
    const canonical = "#/astrodex/attempt/local_1?sort=oldest&group=constellation&return=abc-123"
    await runtime.runPromise(router.navigate(attempt))
    await runtime.runPromise(router.navigate(journal))
    assert.deepEqual(writes, [[canonical, "replace"], ["#/astrodex?sort=best-sky&group=constellation", "push"]])
    assert.deepEqual(observed, [])
  } finally {
    await runtime.dispose()
  }
})

await test("history writes once, deduplicates browser events and never echoes an app navigation", async () => {
  const entries = ["#/"]
  let index = 0
  let notify: (() => void) | undefined
  let stopped = 0
  let blocked = false
  const history = {
    hash: () => entries[index] ?? "",
    write(hash: string, mode: "push" | "replace") {
      if (blocked) assert.fail("History blocked")
      if (mode === "replace") entries[index] = hash
      else {
        entries.splice(index + 1, entries.length, hash)
        index++
      }
    },
    listen(update: () => void) {
      notify = update
      return () => { stopped++ }
    },
  }
  const runtime = ManagedRuntime.make(BrowserRouter.layer(history))
  const router = await runtime.runPromise(BrowserRouter)
  const observed: RouteLocation[] = []
  const unsubscribe = router.subscribe(next => observed.push(next))
  try {
    assert.deepEqual(router.current(), location(home))
    await runtime.runPromise(router.navigate(guess))
    await runtime.runPromise(router.navigate(guess))
    await runtime.runPromise(router.navigate(journal))
    await runtime.runPromise(router.navigate({ ...journal, sort: "oldest" }, "replace"))
    assert.deepEqual(entries, ["#/", "#/play/abc-123/2/guess", "#/astrodex?sort=oldest&group=constellation"])
    assert.deepEqual(observed, [])
    index--
    notify?.()
    notify?.()
    assert.deepEqual(observed, [location(guess)])
    index++
    notify?.()
    assert.deepEqual(observed, [location(guess), location({ ...journal, sort: "oldest" })])
    entries[index] = "#/bad"
    notify?.()
    assert.deepEqual(observed.at(-1), { kind: "invalid" })
    blocked = true
    const failed = await runtime.runPromise(router.navigate(report).pipe(Effect.result))
    assert.ok(Result.isFailure(failed))
    assert.equal(failed.failure._tag, "RouteWriteError")
    assert.equal(entries[index], "#/bad")
    unsubscribe()
    index--
    notify?.()
    assert.equal(observed.length, 3)
  } finally {
    await runtime.dispose()
  }
  notify?.()
  assert.equal(stopped, 1)
  assert.equal(observed.length, 3)
})

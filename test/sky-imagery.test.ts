import assert from "node:assert/strict"
import test from "node:test"
import type { HiPSLayer } from "aladin-lite"
import { Result } from "effect"
import type { Point } from "../src/catalog.js"
import { fieldFraming, nativeSurveyFov, selectDssSurvey, surveyOrder, surveyReader } from "../src/survey.js"
import { nearestSimbadMarker, simbadOverlay, simbadSources, type SimbadStatus } from "../src/simbad.js"
import { defaultSurveyOrder, imageryLayers, parseHiPSProperties, skySurveys, type SkyImageryBackdropStatus, type SkyImageryLayersStatus, type SkySurveyHints } from "../src/imagery-layers.js"
import { projectionFov } from "../src/sky-geometry.js"

await test("default survey ranking keeps DSS2 first and lists every survey exactly once", () => {
  assert.equal(defaultSurveyOrder[0], "dss2")
  assert.deepEqual([...defaultSurveyOrder].sort(), skySurveys.map(({ id }) => id).sort())
  assert.ok(defaultSurveyOrder.indexOf("panstarrs") < defaultSurveyOrder.indexOf("chandra"))
  assert.equal(defaultSurveyOrder.at(-1), "fermi")
})

await test("FIELD keeps native DSS sampling for a sub-arcsecond Roman exposure", () => {
  const field: readonly [number, number] = [0.0002470833333333333, 0.0002470833333333333]
  const width = 1280
  assert.ok(fieldFraming(field, width, 633) > 0.28)
  assert.ok(fieldFraming(field, width, 633) < 0.29)
  assert.equal(fieldFraming(field, width, 633), nativeSurveyFov(width))
})

await test("FIELD keeps the diagonal and context on both portrait and landscape", () => {
  assert.equal(fieldFraming([3, 4], 400, 800), 15)
  assert.equal(fieldFraming([3, 4], 800, 400), 30)
})

await test("zoom beyond native DSS detail cannot request a finer survey order", () => {
  assert.equal(surveyOrder(50, 1280), 2)
  assert.equal(surveyOrder(0.5, 1280), 9)
  assert.equal(surveyOrder(0.00015, 1280), 9)
  assert.equal(surveyOrder(120, 360), 0)
})

await test("IRSA is probed alone first; CDS is used only after a failed primary", async () => {
  let rejectPrimary: ((available: boolean) => void) | undefined
  const calls: string[] = []
  const selection = selectDssSurvey(root => {
    calls.push(new URL(root).hostname)
    if (calls.length === 1) return new Promise(resolve => { rejectPrimary = resolve })
    return Promise.resolve(true)
  })
  assert.deepEqual(calls, ["irsa.ipac.caltech.edu"])
  assert.ok(rejectPrimary)
  rejectPrimary(false)
  assert.match(await selection, /^https:\/\/alasky\.cds\.unistra\.fr/)
  assert.deepEqual(calls, ["irsa.ipac.caltech.edu", "alasky.cds.unistra.fr"])
  assert.match(await selectDssSurvey(async root => {
    assert.match(root, /^https:\/\/irsa\.ipac\.caltech\.edu/)
    return true
  }), /\/CDS\/DSS2\/color$/)
  await assert.rejects(selectDssSurvey(async () => false), /Neither DSS2 mirror/)
})

await test("DSS readers share a pending probe and retry only after both mirrors fail", async () => {
  const hosts: string[] = []
  let available = false
  const reader = surveyReader(async input => {
    hosts.push(new URL(String(input)).hostname)
    if (!available) return new Response("", { status: 503 })
    return new Response("creator_did = ivo://CDS/P/DSS2/color\nhips_order = 9\nhips_tile_width = 512\n")
  })
  for (let attempt = 0; attempt < 3; attempt++) {
    const pending = reader.prepareDss()
    assert.equal(reader.prepareDss(), pending)
    await assert.rejects(pending, /Neither DSS2 mirror is available\./)
  }
  available = true
  const ready = reader.prepareDss()
  assert.match(await ready, /^https:\/\/irsa\.ipac\.caltech\.edu/)
  assert.equal(reader.prepareDss(), ready)
  assert.deepEqual(hosts, [
    "irsa.ipac.caltech.edu", "alasky.cds.unistra.fr",
    "irsa.ipac.caltech.edu", "alasky.cds.unistra.fr",
    "irsa.ipac.caltech.edu", "alasky.cds.unistra.fr",
    "irsa.ipac.caltech.edu",
  ])
})

await test("an already closed DSS reader preserves the abort reason without caching a failure", async () => {
  const lifetime = new AbortController()
  const reason = new Error("DSS lookup canceled")
  lifetime.abort(reason)
  let requests = 0
  const reader = surveyReader(async () => {
    requests++
    return new Response("", { status: 503 })
  }, lifetime.signal)
  const canceled = reader.prepareDss()
  await assert.rejects(canceled, error => error === reason)
  const retry = reader.prepareDss()
  assert.notEqual(retry, canceled)
  await assert.rejects(retry, error => error === reason)
  assert.equal(requests, 0)
})

await test("SIMBAD accepts real IDs, discards malformed positions, and caps returned markers", () => {
  const header = "main_id\tra\tdec\n"
  const malformed = simbadSources("<html>503</html>")
  assert.ok(Result.isFailure(malformed))
  assert.equal(malformed.failure.message, "Unexpected SIMBAD response.")
  const parsed = simbadSources(`${header}"M  42"\t83.822\t-5.39\nbad\t\t5\nbad\t361\t10\n"M  42"\t83.82\t-5.39\n`)
  assert.ok(Result.isSuccess(parsed))
  assert.deepEqual(parsed.success, {
    sources: [{ id: "M  42", point: [83.822, -5.39] }],
    limited: false,
  })
  const rows = Array.from({ length: 110 }, (_, index) => `HD ${index}\t${index}\t0`)
  const capped = simbadSources(header + rows.join("\n"))
  assert.ok(Result.isSuccess(capped))
  assert.equal(capped.success.sources.length, 96)
  assert.equal(capped.success.limited, true)
})

await test("SIMBAD picks the nearest visible projected marker and retains its optional object type", () => {
  const result = simbadSources("main_id\tra\tdec\totype\tdist\n\"M  82\"\t148.968\t69.679\t\"SBG\"\t0.01\nHD 1\t149\t69\t\t0.07\nHD 2\t150\t69\t\t0.8\n")
  assert.ok(Result.isSuccess(result))
  const { sources } = result.success
  assert.deepEqual(sources, [
    { id: "M  82", point: [148.968, 69.679], type: "SBG" },
    { id: "HD 1", point: [149, 69] },
    { id: "HD 2", point: [150, 69] },
  ])
  const project = ([ra]: readonly [number, number]): readonly [number, number] => {
    if (ra < 149) return [3, 20]
    if (ra === 149) return [8, 20]
    return [-1, 20]
  }
  assert.equal(nearestSimbadMarker(sources, [0, 20], [100, 60], 10, project)?.source.id, "M  82")
  assert.equal(nearestSimbadMarker(sources, [8, 20], [100, 60], 10, project)?.source.id, "HD 1")
  assert.equal(nearestSimbadMarker(sources, [19, 20], [100, 60], 10, project), undefined)
  assert.equal(nearestSimbadMarker(sources, [19, 20], [100, 60], 16, project)?.source.id, "HD 1")
})

await test("SIMBAD clears missing pointing, ignores stale replies, and retries the real cone", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let pointing: Point | undefined
  let displayed = false
  let markers = 0
  let finishStaleLookup: ((response: Response) => void) | undefined
  const calls: { host: string; query: string | null; signal: AbortSignal | null | undefined }[] = []
  const statuses: SimbadStatus[] = []
  const overlay = simbadOverlay({
    append() {},
    getAttribute: () => null,
    getBoundingClientRect: () => new DOMRect(0, 0, 300, 200),
  }, {
    catalog: () => ({
      addSources: sources => { markers = sources.length },
      removeAll: () => { markers = 0 },
      show: () => { displayed = true },
      hide: () => { displayed = false },
    }),
    source: () => ({}),
  }, {
    addCatalog() {},
    removeOverlay() {},
    getSize: () => [300, 200],
    getFov: () => [1, 1],
  }, () => pointing, () => [30, 30], async (input, init) => {
    const url = new URL(String(input))
    calls.push({ host: url.hostname, query: url.searchParams.get("query"), signal: init?.signal })
    if (calls.length === 1) return new Response("<html>unexpected catalog format</html>")
    if (calls.length === 2) return new Response("main_id\tra\tdec\nM  42\t83.822\t-5.39\n")
    if (calls.length === 3) return new Promise(resolve => { finishStaleLookup = resolve })
    return new Response("", { status: 503 })
  })
  t.after(() => overlay.dispose())
  overlay.subscribe(status => statuses.push(status))
  async function settle() {
    t.mock.timers.tick(300)
    await new Promise<void>(resolve => setImmediate(resolve))
  }

  overlay.setVisible(true)
  await settle()
  assert.equal(calls.length, 0)
  assert.deepEqual(statuses, ["off", "unavailable"])

  pointing = [83.822, -5.39]
  overlay.cameraChanged()
  await settle()
  assert.deepEqual(calls.map(call => call.host), ["simbad.cfa.harvard.edu", "simbad.idia.ac.za"])
  assert.ok(calls.every(call => call.query?.includes("83.822000, -5.390000")))
  assert.equal(statuses.at(-1), "ready")
  assert.equal(displayed, true)
  assert.equal(markers, 1)

  pointing = undefined
  overlay.cameraChanged()
  assert.equal(displayed, false)
  assert.equal(markers, 0)
  assert.equal(statuses.at(-1), "unavailable")

  pointing = [83.822, -5.39]
  overlay.cameraChanged()
  await settle()
  assert.equal(calls.length, 3)
  assert.equal(statuses.at(-1), "loading")
  pointing = undefined
  overlay.cameraChanged()
  assert.equal(calls[2]?.signal?.aborted, true)
  assert.ok(finishStaleLookup)
  finishStaleLookup(new Response("", { status: 503 }))
  await settle()
  assert.equal(calls.length, 3, "a canceled viewport must not probe the fallback")
  assert.equal(statuses.at(-1), "unavailable")
  assert.equal(markers, 0)

  pointing = [148.968, 69.679]
  overlay.cameraChanged()
  await settle()
  assert.deepEqual(calls.slice(3).map(call => call.host), ["simbad.cfa.harvard.edu", "simbad.idia.ac.za"])
  assert.ok(calls.slice(3).every(call => call.query?.includes("148.968000, 69.679000")))
  assert.equal(statuses.at(-1), "unavailable")
  assert.equal(displayed, false)
})

await test("sparse HiPS prefer transparent tiles when the real metadata offers them", () => {
  const properties = `creator_did = ivo://CDS/P/GALEXGR6/AIS/color
hips_frame = equatorial
hips_order = 8
hips_tile_width = 512
hips_tile_format = jpeg png
`
  const parsed = parseHiPSProperties(properties, "GALEX", 0.798)
  assert.ok(Result.isSuccess(parsed))
  assert.deepEqual(parsed.success, {
    creatorDid: "ivo://CDS/P/GALEXGR6/AIS/color", name: "GALEX", cooFrame: "equatorial",
    maxOrder: 8, tileSize: 512, imgFormat: "png", skyFraction: 0.798,
  })
  const malformed = parseHiPSProperties(properties.replace("equatorial", "unexpected"), "GALEX", 0.798)
  assert.ok(Result.isFailure(malformed))
  assert.equal(malformed.failure.message, "Unsupported HiPS properties for GALEX.")
})

await test("projection switches can retain a close field and clamp a wide aperture only where needed", () => {
  assert.equal(projectionFov("AIT", 220), 220)
  assert.equal(projectionFov("TAN", 220), 150)
  assert.equal(projectionFov("SIN", 220), 180)
  assert.equal(projectionFov("ZEA", 360), 359.9)
  assert.equal(projectionFov("MER", 0.25), 0.25)
})

await test("retry deduplicates concurrent requests and retains the desired order and opacity over a DSS backdrop", async t => {
  const host = new EventTarget()
  const installed = new Map<string, HiPSLayer>()
  const order: string[] = []
  const added: string[] = []
  const names = new Map<HiPSLayer, string>()
  const sourceStatus: SkyImageryLayersStatus[] = []
  const backdropStatus: SkyImageryBackdropStatus[] = []
  const hints: SkySurveyHints[] = []
  const requests: RequestCache[] = []
  const chandraRequests: string[] = []
  let allowFermi = false
  t.mock.method(globalThis, "fetch", (input: string, options: RequestInit) => {
    let body = "creator_did = ivo://CDS/P/DSS2/color\nhips_order = 9\nhips_tile_width = 512\n"
    if (input.includes("/Fermi/")) {
      requests.push(options.cache ?? "default")
      if (!allowFermi) return Promise.resolve(new Response("", { status: 503 }))
      body = "creator_did = ivo://CDS/P/Fermi/color\nhips_order = 3\nhips_frame = equatorial\nhips_tile_format = jpeg\n"
    } else if (input.includes("/CHANDRA/")) {
      chandraRequests.push(input)
      return Promise.resolve(new Response("", { status: 404 }))
    } else if (input.includes("/Pan-STARRS/")) {
      body = "creator_did = ivo://CDS/P/PanSTARRS/DR1/color-i-r-g\nhips_order = 11\nhips_frame = equatorial\nhips_tile_format = jpeg\n"
    }
    return Promise.resolve(new Response(body))
  })
  const queue = new Map<number, FrameRequestCallback>()
  let delayNative = false
  let nextFrame = 0
  async function drain() {
    let cycles = 0
    while (queue.size > 0) {
      assert.ok(cycles++ < 15, "imagery scheduling must settle")
      const callbacks = [...queue.values()]
      queue.clear()
      for (const callback of callbacks) callback(0)
      await new Promise<void>(resolve => setImmediate(resolve))
    }
  }
  const imagery = imageryLayers({
    HiPS(_url, options) {
      let opacity = options.opacity ?? 1
      const layer: HiPSLayer = {
        get layer() { return names.get(layer) ?? "" },
        getOpacity: () => opacity,
        setOpacity: value => { opacity = value },
      }
      return layer
    },
  }, {
    getStackLayers: () => order,
    setOverlayImageLayer(layer, name) {
      assert.ok(!installed.has(name), "one ref per native layer")
      names.set(layer, name)
      installed.set(name, layer)
      order.push(name)
      added.push(name)
      if (!delayNative) host.dispatchEvent(new CustomEvent("AL:Layer.added", { detail: { layer } }))
      return layer
    },
    removeImageLayer(name) {
      installed.delete(name)
      order.splice(order.indexOf(name), 1)
    },
    view: { wasm: { isInerting: () => false }, requestRedraw() {}, swapLayers(first, second) {
      const i = order.indexOf(first), j = order.indexOf(second)
      order[i] = second
      order[j] = first
    } },
  }, host, {
    request: callback => {
      const id = ++nextFrame
      queue.set(id, callback)
      return id
    },
    cancel: id => { queue.delete(id) },
  })

  imagery.subscribe(status => sourceStatus.push(status))
  imagery.subscribeBackdrop(status => backdropStatus.push(status))
  const stopHints = imagery.subscribeSurveyHints(snapshot => hints.push(snapshot))
  imagery.updateSurveyView([83.822, -5.39], 1200, .5)
  imagery.set([{ id: "panstarrs", opacity: .4 }, { id: "fermi", opacity: .7 }])
  await drain()
  assert.deepEqual(sourceStatus.at(-1), { panstarrs: "ready", fermi: "unavailable" })
  assert.equal(backdropStatus.at(-1), "ready")
  assert.deepEqual(order, ["astro-dss2", "astro-panstarrs"])
  assert.deepEqual(hints, [{}], "unavailable layers and the automatic DSS backdrop do not publish notes")

  allowFermi = true
  imagery.retry("fermi")
  imagery.retry("fermi")
  await drain()
  assert.deepEqual(requests, ["default", "reload"])
  assert.deepEqual(sourceStatus.slice(-2), [
    { panstarrs: "ready", fermi: "loading" },
    { panstarrs: "ready", fermi: "ready" },
  ])
  assert.deepEqual(order, ["astro-panstarrs", "astro-fermi"])
  assert.equal(installed.get("astro-fermi")?.getOpacity(), .7)
  assert.equal(backdropStatus.at(-1), "off")
  assert.deepEqual(hints.at(-1), { fermi: "native-detail-limit" })
  imagery.updateSurveyView([84, -5.39], 1200, .5)
  assert.equal(hints.length, 2, "panning within the same evidence state does not republish")
  imagery.updateSurveyView([84, -5.39], 1200, 18)
  assert.deepEqual(hints.at(-1), {})
  imagery.updateSurveyView([84, -5.39], 1200, .05)
  assert.deepEqual(hints.at(-1), { panstarrs: "native-detail-limit", fermi: "native-detail-limit" })
  imagery.updateSurveyView(undefined, 1200, .05)
  assert.deepEqual(hints.at(-1), {})
  imagery.updateSurveyView([84, -5.39], 1200, .05)

  imagery.set([{ id: "dss2", opacity: 0 }, { id: "fermi", opacity: 0 }])
  assert.equal(installed.get("astro-fermi")?.getOpacity(), 0, "mute before the next frame")
  await drain()
  assert.equal(order.length, 0)
  assert.equal(backdropStatus.at(-1), "off")
  assert.deepEqual(sourceStatus.at(-1), {})
  delayNative = true
  imagery.set([{ id: "dss2", opacity: .6 }])
  await drain()
  const pending = installed.get("astro-dss2")
  assert.ok(pending)
  assert.equal(pending.getOpacity(), .6)
  imagery.set([])
  assert.equal(pending.getOpacity(), 0)
  host.dispatchEvent(new CustomEvent("AL:Layer.added", { detail: { layer: pending } }))
  assert.equal(order.length, 0, "a late native attachment must be removed before paint")
  order.push("base")
  host.dispatchEvent(new CustomEvent("AL:Layer.added", { detail: { layer: { layer: "base" } } }))
  assert.equal(order.length, 0, "a vendor fallback also cannot paint in an empty selection")
  delayNative = false
  imagery.set([{ id: "dss2", opacity: .5 }, { id: "fermi", opacity: 0 }])
  await drain()
  assert.equal(installed.get("astro-dss2")?.getOpacity(), .5)
  assert.equal(backdropStatus.at(-1), "off")
  assert.equal(added.filter(id => id === "astro-dss2").length, 3)
  imagery.set([{ id: "xmm", opacity: 1 }])
  assert.equal(imagery.needsCoverage(), true, "capture a stationary view before the XMM probe starts")
  imagery.set([{ id: "chandra", opacity: 1 }])
  assert.equal(imagery.needsCoverage(), false)
  await drain()
  assert.equal(chandraRequests.length, 1)
  assert.match(chandraRequests[0] ?? "", /\/Norder11\/Dir0\/Npix221\.png$/)
  assert.deepEqual(sourceStatus.at(-1), { chandra: "unavailable" })
  assert.deepEqual(order, ["astro-dss2"])
  assert.deepEqual(hints.at(-1), {}, "removing layers clears their hints; Chandra 404 is not coverage evidence")
  stopHints()
  imagery.dispose()
  assert.deepEqual(order, [])
})

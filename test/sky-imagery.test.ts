import assert from "node:assert/strict"
import test from "node:test"
import type { HiPSLayer } from "aladin-lite"
import { fieldFraming, nativeSurveyFov, selectDssSurvey, surveyOrder } from "../src/survey.js"
import { nearestSimbadMarker, simbadSources } from "../src/simbad.js"
import { imageryLayers, parseHiPSProperties, type SkyImageryBackdropStatus, type SkyImageryLayersStatus } from "../src/imagery-layers.js"
import { projectionFov } from "../src/sky-geometry.js"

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

await test("SIMBAD accepts real IDs, discards malformed positions, and caps returned markers", () => {
  const header = "main_id\tra\tdec\n"
  assert.throws(() => simbadSources("<html>503</html>"), /Unexpected SIMBAD response/)
  assert.deepEqual(simbadSources(`${header}"M  42"\t83.822\t-5.39\nbad\t\t5\nbad\t361\t10\n"M  42"\t83.82\t-5.39\n`), {
    sources: [{ id: "M  42", point: [83.822, -5.39] }],
    limited: false,
  })
  const rows = Array.from({ length: 110 }, (_, index) => `HD ${index}\t${index}\t0`)
  const capped = simbadSources(header + rows.join("\n"))
  assert.equal(capped.sources.length, 96)
  assert.equal(capped.limited, true)
})

await test("SIMBAD picks the nearest visible projected marker and retains its optional object type", () => {
  const { sources } = simbadSources("main_id\tra\tdec\totype\tdist\n\"M  82\"\t148.968\t69.679\t\"SBG\"\t0.01\nHD 1\t149\t69\t\t0.07\nHD 2\t150\t69\t\t0.8\n")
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

await test("sparse HiPS prefer transparent tiles when the real metadata offers them", () => {
  const properties = `creator_did = ivo://CDS/P/GALEXGR6/AIS/color
hips_frame = equatorial
hips_order = 8
hips_tile_width = 512
hips_tile_format = jpeg png
`
  assert.deepEqual(parseHiPSProperties(properties, "GALEX", 0.798), {
    creatorDid: "ivo://CDS/P/GALEXGR6/AIS/color", name: "GALEX", cooFrame: "equatorial",
    maxOrder: 8, tileSize: 512, imgFormat: "png", skyFraction: 0.798,
  })
  assert.throws(() => parseHiPSProperties(properties.replace("equatorial", "unexpected"), "GALEX", 0.798), /Unsupported HiPS/)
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
  const requests: RequestCache[] = []
  let allowFermi = false
  t.mock.method(globalThis, "fetch", (input: string, options: RequestInit) => {
    let body = "creator_did = ivo://CDS/P/DSS2/color\nhips_order = 9\nhips_tile_width = 512\n"
    if (input.includes("/Fermi/")) {
      requests.push(options.cache ?? "default")
      if (!allowFermi) return Promise.resolve(new Response("", { status: 503 }))
      body = "creator_did = ivo://CDS/P/Fermi/color\nhips_order = 3\nhips_frame = equatorial\nhips_tile_format = jpeg\n"
    } else if (input.includes("/Pan-STARRS/")) {
      body = "creator_did = ivo://CDS/P/PanSTARRS/DR1/color-i-r-g\nhips_order = 11\nhips_frame = equatorial\nhips_tile_format = jpeg\n"
    }
    return Promise.resolve(new Response(body))
  })
  const queue = new Map<number, FrameRequestCallback>()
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
      host.dispatchEvent(new CustomEvent("AL:Layer.added", { detail: { layer } }))
      return layer
    },
    removeImageLayer(name) {
      installed.delete(name)
      order.splice(order.indexOf(name), 1)
    },
    view: { swapLayers(first, second) {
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
  imagery.set([{ id: "panstarrs", opacity: .4 }, { id: "fermi", opacity: .7 }])
  await drain()
  assert.deepEqual(sourceStatus.at(-1), { panstarrs: "ready", fermi: "unavailable" })
  assert.equal(backdropStatus.at(-1), "ready")
  assert.deepEqual(order, ["astra-dss2", "astra-panstarrs"])

  allowFermi = true
  imagery.retry("fermi")
  imagery.retry("fermi")
  await drain()
  assert.deepEqual(requests, ["default", "reload"])
  assert.deepEqual(sourceStatus.slice(-2), [
    { panstarrs: "ready", fermi: "loading" },
    { panstarrs: "ready", fermi: "ready" },
  ])
  assert.deepEqual(order, ["astra-panstarrs", "astra-fermi"])
  assert.equal(installed.get("astra-fermi")?.getOpacity(), .7)
  assert.equal(backdropStatus.at(-1), "off")

  imagery.set([{ id: "dss2", opacity: 0 }, { id: "fermi", opacity: 0 }])
  await drain()
  assert.deepEqual(order, ["astra-dss2", "astra-fermi"])
  assert.equal(backdropStatus.at(-1), "ready")
  assert.equal(installed.get("astra-dss2")?.getOpacity(), 1)
  assert.equal(installed.get("astra-fermi")?.getOpacity(), 0)
  imagery.set([{ id: "dss2", opacity: .5 }, { id: "fermi", opacity: 0 }])
  await drain()
  assert.equal(installed.get("astra-dss2")?.getOpacity(), .5)
  assert.equal(backdropStatus.at(-1), "off")
  assert.equal(added.filter(id => id === "astra-dss2").length, 2)
  imagery.dispose()
  assert.deepEqual(order, [])
})

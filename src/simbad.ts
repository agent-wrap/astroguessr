import type A from "aladin-lite"
import type { Aladin, Catalog } from "aladin-lite"
import { separation } from "./astro.js"
import type { Point } from "./catalog.js"

export type SimbadStatus = "off" | "zoom-in" | "loading" | "ready" | "limited" | "empty" | "unavailable"
type Cone = { readonly center: Point; readonly radius: number }
type SimbadSource = { readonly point: Point; readonly id: string }
const limit = 96
const mirrors = [
  "https://simbad.cfa.harvard.edu/simbad/sim-tap/sync",
  "https://simbad.idia.ac.za/simbad/sim-tap/sync",
]

export function simbadSources(tsv: string) {
  const lines = tsv.trimEnd().split(/\r?\n/)
  if (lines.shift()?.trim() !== "main_id\tra\tdec") throw new Error("Unexpected SIMBAD response.")
  const sources: SimbadSource[] = []
  const ids = new Set<string>()
  for (const line of lines) {
    if (sources.length > limit) break
    const [name, ra, dec] = line.split("\t")
    if (!name || !ra?.trim() || !dec?.trim()) continue
    const point: Point = [Number(ra), Number(dec)]
    if (!point.every(Number.isFinite) || point[0] < 0 || point[0] >= 360 || Math.abs(point[1]) > 90) continue
    const id = name.replace(/^"(.*)"$/, "$1").replaceAll('""', '"').trim()
    if (!id || ids.has(id)) continue
    ids.add(id)
    sources.push({ point, id })
  }
  return { sources: sources.slice(0, limit), limited: sources.length > limit }
}

async function requestSimbad({ center: [ra, dec], radius }: Cone, signal: AbortSignal, transport: typeof fetch) {
  const query = `SELECT TOP ${limit + 1} main_id, ra, dec FROM basic WHERE 1 = CONTAINS(POINT('ICRS', ra, dec), CIRCLE('ICRS', ${ra.toFixed(6)}, ${dec.toFixed(6)}, ${radius.toFixed(6)}))`
  for (const mirror of mirrors) {
    signal.throwIfAborted()
    try {
      const url = new URL(mirror)
      url.search = new URLSearchParams({ request: "doQuery", lang: "adql", format: "tsv", query }).toString()
      const response = await transport(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(2600)]) })
      if (response.ok) return simbadSources(await response.text())
    } catch {
      // An aborted viewport must not spend another request on the fallback.
      signal.throwIfAborted()
    }
  }
  throw new Error("SIMBAD is unavailable.")
}

function covers(outer: Cone | undefined, inner: Cone) {
  return outer !== undefined && separation(outer.center, inner.center) + inner.radius <= outer.radius
}

export function simbadOverlay(
  api: Pick<typeof A, "catalog" | "source">, viewer: Aladin, center: () => Point, project: (point: Point) => Point | undefined,
  transport: typeof fetch = fetch,
) {
  const listeners = new Set<(status: SimbadStatus) => void>()
  let status: SimbadStatus = "off"
  let enabled = false
  let catalog: Catalog | undefined
  let timeout = 0
  let request: AbortController | undefined
  let requested: Cone | undefined
  let settled: Cone | undefined
  let result: SimbadStatus = "empty"

  function publish(next: SimbadStatus) {
    if (status === next) return
    status = next
    for (const listener of listeners) listener(status)
  }

  function viewport(): Cone {
    return { center: center(), radius: Math.hypot(...viewer.getFov()) / 2 }
  }

  function stop() {
    clearTimeout(timeout)
    timeout = 0
    request?.abort()
    request = undefined
    requested = undefined
  }

  function draw(sources: readonly SimbadSource[], view: Cone) {
    if (!catalog) return
    catalog.removeAll()
    const labels: Point[] = []
    const [width, height] = viewer.getSize()
    const sorted = sources.map(source => ({ source, distance: separation(view.center, source.point) }))
      .sort((a, b) => a.distance - b.distance)
    catalog.addSources(sorted.map(({ source }) => {
      const screen = project(source.point)
      let label = ""
      if (screen && labels.length < 8 && screen[0] > 0 && screen[0] < width - 90 && screen[1] > 0 &&
          screen[1] < height && labels.every(([x, y]) => Math.abs(x - screen[0]) > 120 || Math.abs(y - screen[1]) > 16)) {
        labels.push(screen)
        label = source.id
      }
      return api.source(...source.point, { main_id: source.id, label })
    }))
    catalog.show()
  }

  function cameraChanged() {
    if (!enabled) return
    const view = viewport()
    if (view.radius > 5) {
      stop()
      catalog?.hide()
      publish("zoom-in")
      return
    }
    if (covers(settled, view)) {
      stop()
      catalog?.show()
      publish(result)
      return
    }
    if (covers(requested, view)) return
    stop()
    catalog?.hide()
    publish("loading")
    timeout = window.setTimeout(() => {
      timeout = 0
      const view = viewport()
      if (!enabled || view.radius > 5) return
      const cone = { center: view.center, radius: Math.max(0.02, view.radius * 1.35) }
      const controller = new AbortController()
      request = controller
      requested = cone
      requestSimbad(cone, controller.signal, transport).then(({ sources, limited }) => {
        if (controller.signal.aborted || !covers(cone, viewport())) return
        settled = cone
        result = limited && "limited" || sources.length > 0 && "ready" || "empty"
        draw(sources, viewport())
        publish(result)
      }).catch(() => {
        if (controller.signal.aborted || !covers(cone, viewport())) return
        settled = cone
        result = "unavailable"
        catalog?.removeAll()
        publish(result)
      }).finally(() => {
        if (request === controller) {
          request = undefined
          requested = undefined
        }
      }).catch((error: unknown) => { console.error("Unexpected SIMBAD update failure", error) })
    }, 300)
  }

  function setVisible(visible: boolean) {
    if (enabled === visible) return
    enabled = visible
    if (!enabled) {
      stop()
      catalog?.hide()
      if (result === "unavailable") settled = undefined
      publish("off")
      return
    }
    if (!catalog) {
      catalog = api.catalog({ name: "SIMBAD · CDS", color: "#6ad4c5", shape: "circle", sourceSize: 6, displayLabel: true, labelColumn: "label" })
      viewer.addCatalog(catalog)
    }
    cameraChanged()
  }

  return {
    cameraChanged,
    setVisible,
    subscribe(listener: (status: SimbadStatus) => void) {
      listeners.add(listener)
      listener(status)
      return () => { listeners.delete(listener) }
    },
    dispose() {
      setVisible(false)
      if (catalog) viewer.removeOverlay(catalog)
      listeners.clear()
    },
  }
}

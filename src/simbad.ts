import type A from "aladin-lite"
import type { Aladin, Catalog } from "aladin-lite"
import { Result } from "effect"
import { separation } from "./astro.js"
import type { Point } from "./catalog.js"

export type SimbadStatus = "off" | "zoom-in" | "loading" | "ready" | "limited" | "empty" | "unavailable"
type Cone = { readonly center: Point; readonly radius: number }
type SimbadSource = { readonly point: Point; readonly id: string; readonly type?: string }
const limit = 96
const mirrors = [
  "https://simbad.cfa.harvard.edu/simbad/sim-tap/sync",
  "https://simbad.idia.ac.za/simbad/sim-tap/sync",
]

export function simbadSources(tsv: string) {
  const lines = tsv.trimEnd().split(/\r?\n/)
  const header = lines.shift()?.trim()
  if (header !== "main_id\tra\tdec" && header !== "main_id\tra\tdec\totype" &&
    header !== "main_id\tra\tdec\totype\tdist") return Result.fail(new Error("Unexpected SIMBAD response."))
  const unquote = (value: string) => value.replace(/^"(.*)"$/, "$1").replaceAll('""', '"').trim()
  const sources: SimbadSource[] = []
  const ids = new Set<string>()
  for (const line of lines) {
    if (sources.length > limit) break
    const [name, ra, dec, otype] = line.split("\t")
    if (!name || !ra?.trim() || !dec?.trim()) continue
    const point: Point = [Number(ra), Number(dec)]
    if (!point.every(Number.isFinite) || point[0] < 0 || point[0] >= 360 || Math.abs(point[1]) > 90) continue
    const id = unquote(name)
    if (!id || ids.has(id)) continue
    ids.add(id)
    const type = otype && unquote(otype)
    if (type) sources.push({ point, id, type })
    else sources.push({ point, id })
  }
  return Result.succeed({ sources: sources.slice(0, limit), limited: sources.length > limit })
}

export function nearestSimbadMarker(
  sources: readonly SimbadSource[], pointer: Point, [width, height]: Point, radius: number,
  project: (point: Point) => Point | undefined,
) {
  let best: { readonly source: SimbadSource; readonly screen: Point } | undefined
  let distance = radius ** 2
  for (const source of sources) {
    const screen = project(source.point)
    if (!screen || !(screen[0] >= 0 && screen[0] < width && screen[1] >= 0 && screen[1] < height)) continue
    const miss = (screen[0] - pointer[0]) ** 2 + (screen[1] - pointer[1]) ** 2
    if (miss > distance || (best && miss === distance)) continue
    best = { source, screen }
    distance = miss
  }
  return best
}

async function requestSimbad({ center: [ra, dec], radius }: Cone, signal: AbortSignal, transport: typeof fetch) {
  const origin = `${ra.toFixed(6)}, ${dec.toFixed(6)}`
  const position = "POINT('ICRS', ra, dec)"
  // The padded cone may contain many offscreen sources. An unordered TOP can exclude the visible field.
  const query = `SELECT TOP ${limit + 1} main_id, ra, dec, otype, DISTANCE(${position}, POINT('ICRS', ${origin})) AS dist FROM basic WHERE 1 = CONTAINS(${position}, CIRCLE('ICRS', ${origin}, ${radius.toFixed(6)})) ORDER BY dist`
  for (const mirror of mirrors) {
    if (signal.aborted) break
    try {
      const url = new URL(mirror)
      url.search = new URLSearchParams({ request: "doQuery", lang: "adql", format: "tsv", query }).toString()
      const response = await transport(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(2600)]) })
      if (!response.ok) continue
      const parsed = simbadSources(await response.text())
      if (Result.isSuccess(parsed)) return parsed
    } catch {
      // Transport errors and rejected bodies make this mirror unusable.
    }
  }
  return Result.fail(new Error("SIMBAD is unavailable."))
}

function covers(outer: Cone | undefined, inner: Cone) {
  return outer !== undefined && separation(outer.center, inner.center) + inner.radius <= outer.radius
}

export function simbadOverlay(
  host: Pick<HTMLElement, "getAttribute" | "getBoundingClientRect" | "append">,
  api: Pick<typeof A, "catalog" | "source">, viewer: Pick<Aladin, "getSize" | "getFov" | "addCatalog" | "removeOverlay">,
  center: () => Point | undefined, project: (point: Point) => Point | undefined,
  transport: typeof fetch = fetch,
) {
  const listeners = new Set<(status: SimbadStatus) => void>()
  let status: SimbadStatus = "off"
  let enabled = false
  let catalog: Catalog | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let request: AbortController | undefined
  let requested: Cone | undefined
  let settled: Cone | undefined
  let result: SimbadStatus = "empty"
  let sources: readonly SimbadSource[] = []
  let tooltip: HTMLDivElement | undefined

  function hideIdentification() {
    tooltip?.remove()
    tooltip = undefined
  }

  function identify(clientX: number, clientY: number, touch = false) {
    if (!enabled || host.getAttribute("aria-hidden") === "true" || (status !== "ready" && status !== "limited")) {
      hideIdentification()
      return false
    }
    const bounds = host.getBoundingClientRect()
    const size = viewer.getSize()
    const marker = nearestSimbadMarker(sources, [clientX - bounds.left, clientY - bounds.top], size, touch && 16 || 10, project)
    if (!marker) {
      hideIdentification()
      return false
    }
    const field = window.visualViewport
    const left = Math.max(0, (field?.offsetLeft ?? 0) - bounds.left)
    const top = Math.max(0, (field?.offsetTop ?? 0) - bounds.top)
    const right = Math.min(bounds.width, (field?.offsetLeft ?? 0) + (field?.width ?? window.innerWidth) - bounds.left)
    const bottom = Math.min(bounds.height, (field?.offsetTop ?? 0) + (field?.height ?? window.innerHeight) - bounds.top)
    const [x, y] = marker.screen
    if (x < left || x >= right || y < top || y >= bottom || right - left < 48 || bottom - top < 48) {
      hideIdentification()
      return false
    }
    if (!tooltip) {
      tooltip = document.createElement("div")
      tooltip.setAttribute("role", "tooltip")
      tooltip.setAttribute("data-simbad-tooltip", "")
      tooltip.style.cssText = "position:absolute;z-index:4;pointer-events:none;box-sizing:border-box;padding:6px 9px;" +
        "background:#091419;color:#f3fffd;border:1px solid #6ad4c5;box-shadow:0 2px 12px #000b;" +
        "font:600 12px/1.35 ui-monospace,monospace;overflow-wrap:anywhere"
      host.append(tooltip)
    }
    const text = `${marker.source.id}\nSIMBAD${marker.source.type && ` · Type ${marker.source.type}` || ""}`
    if (tooltip.innerText !== text) tooltip.innerText = text
    tooltip.style.maxWidth = `${Math.min(230, right - left - 16)}px`
    const { offsetWidth: width, offsetHeight: height } = tooltip
    tooltip.style.left = `${Math.max(left + 8, Math.min(right - width - 8, x + 12))}px`
    const above = y - height - 12
    let preferredTop = y + 12
    if (above >= top) preferredTop = above
    tooltip.style.top = `${Math.max(top + 8, Math.min(bottom - height - 8, preferredTop))}px`
    return true
  }

  function publish(next: SimbadStatus) {
    if (status === next) return
    status = next
    for (const listener of listeners) listener(status)
  }

  function viewport(): Cone | undefined {
    const pointing = center()
    if (pointing) return { center: pointing, radius: Math.hypot(...viewer.getFov()) / 2 }
    return undefined
  }

  function stop() {
    clearTimeout(timeout)
    timeout = undefined
    request?.abort()
    request = undefined
    requested = undefined
  }

  function clearPointing() {
    stop()
    hideIdentification()
    settled = undefined
    sources = []
    catalog?.removeAll()
    catalog?.hide()
    publish("unavailable")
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
    hideIdentification()
    const view = viewport()
    if (!view) {
      clearPointing()
      return
    }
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
    timeout = setTimeout(() => {
      timeout = undefined
      if (!enabled) return
      const view = viewport()
      if (!view) {
        clearPointing()
        return
      }
      if (view.radius > 5) return
      const cone = { center: view.center, radius: Math.max(0.02, view.radius * 1.35) }
      const controller = new AbortController()
      request = controller
      requested = cone
      requestSimbad(cone, controller.signal, transport).then(outcome => {
        if (controller.signal.aborted) return
        const current = viewport()
        if (!current) {
          clearPointing()
          return
        }
        if (!covers(cone, current)) return
        settled = cone
        if (Result.isFailure(outcome)) {
          result = "unavailable"
          sources = []
          catalog?.removeAll()
          publish(result)
          return
        }
        const { sources: received, limited } = outcome.success
        sources = received
        result = limited && "limited" || received.length > 0 && "ready" || "empty"
        draw(received, current)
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
      hideIdentification()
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
    identify,
    hideIdentification,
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

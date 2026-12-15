import type { Aladin } from "aladin-lite"
import type { Point } from "./catalog.js"
import type { LocalHorizon } from "./local-horizon.js"
import type { SkyCap } from "./sky-difficulty.js"
import { formatSeparation, greatCircle } from "./sky-geometry.js"

export type SkyArc = ReturnType<typeof greatCircle>
const ns = "http://www.w3.org/2000/svg"
const ink = "#a9ffdf"
const halo = "#07151b"

export function skyOverlay(host: HTMLElement, viewer: Aladin) {
  const svg = document.createElementNS(ns, "svg")
  svg.setAttribute("aria-hidden", "true")
  svg.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:3"
  svg.setAttribute("data-sky-overlay", "")
  host.append(svg)

  const create = (tag: "path" | "circle" | "text" | "g", attributes: Readonly<Record<string, string>>) => {
    const node = document.createElementNS(ns, tag)
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value)
    svg.append(node)
    return node
  }
  const horizon = create("g", { "data-local-horizon": "", display: "none", fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" })
  const darkHorizon = create("path", { stroke: halo, "stroke-width": "5" })
  const litHorizon = create("path", { stroke: ink, "stroke-width": "2" })
  const horizonLabel = create("text", { class: "horizon-label", "text-anchor": "middle" })
  horizonLabel.textContent = "Geometric horizon"
  const zenith = create("g", { "data-local-zenith": "", display: "none" })
  const zenithLabel = create("text", { class: "horizon-label", "text-anchor": "middle", y: "-13" })
  zenithLabel.textContent = "Zenith"
  zenith.append(
    create("path", { d: "M-8 0 H8 M0 -8 V8", stroke: halo, "stroke-width": "5" }),
    create("path", { d: "M-8 0 H8 M0 -8 V8", stroke: ink, "stroke-width": "2" }),
    zenithLabel,
  )
  horizon.append(darkHorizon, litHorizon, horizonLabel, zenith)
  const cap = create("g", { "data-sky-search-cap": "", display: "none", fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" })
  const darkCap = create("path", { stroke: halo, "stroke-width": "5", "vector-effect": "non-scaling-stroke" })
  const litCap = create("path", { stroke: ink, "stroke-width": "2.2", "stroke-dasharray": "8 5", "vector-effect": "non-scaling-stroke" })
  cap.append(darkCap, litCap)
  const line = create("g", { fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" })
  const darkArc = create("path", { stroke: halo, "stroke-width": "3.5" })
  const litArc = create("path", { stroke: ink, "stroke-width": "1.2" })
  line.append(darkArc, litArc)
  const ring = create("g", { "data-sky-marker": "target", fill: "none", display: "none" })
  ring.append(
    create("circle", { r: "10", stroke: halo, "stroke-width": "4" }),
    create("circle", { r: "10", stroke: "#79ffcb", "stroke-width": "1.6" }),
  )
  const diamond = create("g", { "data-sky-marker": "pin", fill: "none", "stroke-linejoin": "round", display: "none" })
  diamond.append(
    create("path", { d: "M0 -6 L6 0 L0 6 L-6 0 Z", stroke: halo, "stroke-width": "4" }),
    create("path", { d: "M0 -6 L6 0 L0 6 L-6 0 Z", stroke: "#ffca82", "stroke-width": "1.6" }),
  )
  const label = create("text", {
    "data-sky-separation": "", fill: ink, stroke: halo, "stroke-width": "3",
    "paint-order": "stroke", "text-anchor": "middle", "font-size": "12",
    "font-family": "ui-monospace, monospace", "font-weight": "600",
  })

  const project = (point: Point) => {
    try {
      const xy = viewer.world2pix(...point, "icrs")
      if (xy?.every(Number.isFinite)) return [xy[0], xy[1]] satisfies Point
    } catch {
      // Native projections may reject coordinates outside their domains.
    }
    return undefined
  }
  const visible = (point: Point | undefined, width: number, height: number, margin = 0) =>
    point !== undefined && point[0] >= margin && point[0] <= width - margin && point[1] >= margin && point[1] <= height - margin

  function marker(node: SVGElement, point: Point | undefined) {
    if (point) {
      node.setAttribute("transform", `translate(${point[0]},${point[1]})`)
      node.removeAttribute("display")
    } else node.setAttribute("display", "none")
  }

  function draw(pin: Point | undefined, target: Point | undefined, arc: SkyArc | undefined, region: SkyCap | undefined,
    local: LocalHorizon | undefined) {
    const [width, height] = viewer.getSize()
    const start = pin && project(pin)
    const end = target && project(target)
    horizon.setAttribute("display", "none")
    if (local && width > 0 && height > 0) {
      const labelAt: Point = [width / 2, height * 0.65]
      let at: Point | undefined
      let distance = Infinity
      let path = tracePath(local.at, 144)
      for (let i = 0; i < 48; i++) {
        const fraction = i / 48
        path += tracePath(altitude => local.at(fraction, altitude * 3), 1)
        const point = project(local.at(fraction))
        if (!point || !visible(point, width, height, 59)) continue
        const delta = Math.hypot(point[0] - labelAt[0], point[1] - labelAt[1])
        if (delta >= distance) continue
        at = point
        distance = delta
      }
      darkHorizon.setAttribute("d", path)
      litHorizon.setAttribute("d", path)
      marker(horizonLabel, at)
      const overhead = project(local.zenith)
      marker(zenith, visible(overhead, width, height, 9) && overhead || undefined)
      if (overhead) {
        zenithLabel.setAttribute("x", String(Math.max(24, Math.min(width - 24, overhead[0])) - overhead[0]))
        zenithLabel.setAttribute("y", overhead[1] < 25 && "24" || "-13")
      }
      horizon.removeAttribute("display")
    }
    marker(diamond, start)
    marker(ring, end)
    line.setAttribute("display", "none")
    label.setAttribute("display", "none")
    cap.setAttribute("display", "none")
    if (region) {
      const path = tracePath(region.at, 72)
      if (path) {
        darkCap.setAttribute("d", path)
        litCap.setAttribute("d", path)
        cap.removeAttribute("display")
      }
    }
    if (!arc) return

    if (arc.angle > 1e-10) {
      const path = tracePath(arc.at, Math.max(12, Math.ceil(arc.angle / 2)))
      if (path) {
        darkArc.setAttribute("d", path)
        litArc.setAttribute("d", path)
        line.removeAttribute("display")
      }
    }
    const middle = project(arc.at(0.5))
    if (!middle || !visible(middle, width, height, 10) || width < 95 || height < 55) return
    label.textContent = formatSeparation(arc.angle)
    label.setAttribute("x", String(Math.max(39, Math.min(width - 39, middle[0]))))
    let y = middle[1] - 16
    if (y < 15) y = middle[1] + 24
    label.setAttribute("y", String(y))
    label.removeAttribute("display")

    function tracePath(sample: (fraction: number) => Point, steps: number) {
      // Inspect the projected midpoint too, so a segment never bridges a projection seam.
      const discontinuity = Math.min(width, height) / 5
      let previous = project(sample(0))
      let joined = false
      let path = ""
      const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < discontinuity
      function segment(a: Point | undefined, b: Point | undefined, lo: number, hi: number, depth: number) {
        const half = (lo + hi) / 2
        const mid = project(sample(half))
        if (a && b && mid) {
          const side = (i: 0 | 1, bound: number) =>
            Math.max(a[i], b[i], mid[i]) < -2 || Math.min(a[i], b[i], mid[i]) > bound + 2
          if (side(0, width) || side(1, height)) {
            joined = false
            return
          }
          if (near(a, mid) && near(mid, b)) {
            if (!joined) path += `M${a[0]},${a[1]}`
            path += `L${mid[0]},${mid[1]}L${b[0]},${b[1]}`
            joined = true
            return
          }
        }
        if (depth > 0 && (a || b || mid)) {
          segment(a, mid, lo, half, depth - 1)
          segment(mid, b, half, hi, depth - 1)
        } else joined = false
      }
      for (let i = 1; i <= steps; i++) {
        const next = project(sample(i / steps))
        segment(previous, next, (i - 1) / steps, i / steps, 12)
        previous = next
      }
      return path
    }
  }
  return {
    draw, project,
    clearLocalHorizon() {
      horizon.setAttribute("display", "none")
      darkHorizon.removeAttribute("d")
      litHorizon.removeAttribute("d")
      horizonLabel.removeAttribute("transform")
      zenith.removeAttribute("transform")
    },
    dispose: () => svg.remove(),
  }
}

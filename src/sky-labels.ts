import type { Point } from "./catalog.js"
import { greatCircle } from "./sky-geometry.js"
import constellationData from "./sky-label-data/constellations.json"
import galaxyData from "./sky-label-data/galaxies.json"
import starData from "./sky-label-data/stars.json"

export interface SkyLabelProjection {
  readonly width: number
  readonly height: number
  readonly horizontalFov: number
  project(point: Point): Point | undefined
}

export interface SkyLabelCamera {
  subscribeProjection(listener: (frame: SkyLabelProjection) => void): () => void
}

export interface SkyLabelLayers {
  readonly stars: boolean
  readonly constellations: boolean
  readonly galaxies: boolean
}

export interface SkyLabelRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface SkyLabelOverlay {
  setLayers(layers: SkyLabelLayers): void
  setExcludedRegions(regions: readonly SkyLabelRect[]): void
  destroy(): void
}

type Kind = "star" | "constellation" | "galaxy"
type Candidate = {
  id: string
  name: string
  point: Point
  kind: Kind
  detail: string
  maxFov: number
  minFov: number
}
type Label = {
  candidate: Candidate
  anchor: Point
  box: SkyLabelRect
  detail: string
}
type Measure = (kind: Kind | "detail", text: string) => number
type Edge = ReturnType<typeof greatCircle>

const defaultLayers: SkyLabelLayers = { stars: true, constellations: true, galaxies: true }
const inset = 7
const gap = 9
const lineHeight = 16
const ink = { star: "#effff8", constellation: "#a9ffdf", galaxy: "#c5ffe8", detail: "#c6e7dc" }
const halo = "#07151b"
const fonts = {
  star: "600 12px system-ui, sans-serif",
  constellation: "700 13px system-ui, sans-serif",
  galaxy: "650 12px system-ui, sans-serif",
  detail: "500 10px ui-monospace, monospace",
}

function distanceText(ly: number) {
  if (ly >= 1_000_000) return `${ly / 1_000_000}M ly`
  if (ly >= 1_000) return `${ly / 1_000}k ly`
  return `${ly} ly`
}

function objectCandidate(
  kind: "star" | "galaxy", row: { id: string; name: string; ra: number; dec: number; ly: number | null },
  maxFov: number,
): Candidate {
  let detail = `RA ${row.ra.toFixed(2)}°  Dec ${row.dec.toFixed(2)}°`
  if (row.ly !== null) detail += `  ~${distanceText(row.ly)}`
  return { id: row.id, name: row.name, point: [row.ra, row.dec], kind, maxFov, minFov: 0, detail }
}

const stars = starData.rows.map(row => {
  let maxFov = 25
  if (row.mag < 1.3) maxFov = 150
  else if (row.mag < 2.6) maxFov = 85
  else if (row.mag < 4) maxFov = 48
  return objectCandidate("star", row, maxFov)
})

const galaxies = galaxyData.rows.map(row => {
  let maxFov = 14
  if (row.ly !== null && row.ly < 4_000_000) maxFov = 100
  else if (row.mag !== null && row.mag < 9) maxFov = 42
  else if (row.mag !== null && row.mag < 10) maxFov = 24
  return objectCandidate("galaxy", row, maxFov)
})

const figures = constellationData.rows.map(({ id, name, ra, dec, radius, vertices, edges }) => {
  const points = vertices.map(({ ra, dec }): Point => [ra, dec])
  const lines: { arc: Edge; midpoint: Point }[] = []
  for (const [a, b] of edges) {
    if (a === undefined || b === undefined) continue
    const first = points[a]
    const last = points[b]
    if (first && last) {
      const arc = greatCircle(first, last)
      lines.push({ arc, midpoint: arc.at(0.5) })
    }
  }
  const label: Candidate = {
    id, name, kind: "constellation", point: [ra, dec], detail: "",
    minFov: 12, maxFov: Math.min(360, 125 + radius * 8),
  }
  return { label, lines }
})
const constellationLabels = figures.map(row => row.label)

function validViewport(frame: SkyLabelProjection) {
  return frame.width >= 180 && frame.height >= 120 &&
    Number.isFinite(frame.width) && Number.isFinite(frame.height) &&
    Number.isFinite(frame.horizontalFov) && frame.horizontalFov > 0
}

function projection(frame: SkyLabelProjection, position: Point): Point | undefined {
  const pixel = frame.project(position)
  if (pixel && Number.isFinite(pixel[0]) && Number.isFinite(pixel[1])) return pixel
  return undefined
}

function overlaps(a: SkyLabelRect, b: SkyLabelRect, padding: number) {
  return a.x < b.x + b.width + padding && a.x + a.width + padding > b.x &&
    a.y < b.y + b.height + padding && a.y + a.height + padding > b.y
}

function inside(frame: SkyLabelProjection, box: SkyLabelRect) {
  return box.x >= inset && box.y >= inset &&
    box.x + box.width <= frame.width - inset && box.y + box.height <= frame.height - inset
}

function place(
  candidate: Candidate, anchor: Point, frame: SkyLabelProjection, measured: Measure, occupied: readonly SkyLabelRect[],
): Label | undefined {
  const [x, y] = anchor
  const width = measured(candidate.kind, candidate.name) + 7
  const tryDetail = frame.horizontalFov <= 7 && candidate.detail.length > 0
  const options = [""]
  if (tryDetail) options.unshift(candidate.detail)
  for (const detail of options) {
    let w = width
    let height = lineHeight
    if (detail) {
      w = Math.max(w, measured("detail", detail) + 7)
      height += 13
    }
    const offsets: Point[] = [
      [x + gap, y - lineHeight / 2], [x - gap - w, y - lineHeight / 2],
      [x - w / 2, y + gap], [x - w / 2, y - gap - height],
    ]
    if (candidate.kind === "constellation") offsets.unshift([x - w / 2, y - height / 2])
    for (const [left, top] of offsets) {
      const box = { x: left, y: top, width: w, height }
      if (inside(frame, box) && !occupied.some(other => overlaps(box, other, 3))) {
        return { candidate, anchor, box, detail }
      }
    }
  }
  return undefined
}

export function layoutSkyLabels(
  frame: SkyLabelProjection, layers: SkyLabelLayers, exclusions: readonly SkyLabelRect[], measured: Measure,
): Label[] {
  const result: Label[] = []
  if (!validViewport(frame)) return result
  const occupied = [...exclusions]
  const groups: Array<readonly Candidate[]> = []
  if (layers.constellations && frame.horizontalFov >= 32) groups.push(constellationLabels)
  if (layers.stars) groups.push(stars)
  if (layers.galaxies) groups.push(galaxies)
  if (layers.constellations && frame.horizontalFov < 32) groups.push(constellationLabels)
  const limit = Math.max(4, Math.min(44, Math.floor(frame.width * frame.height / 18000)))
  for (const group of groups) {
    for (const candidate of group) {
      if (result.length >= limit) return result
      if (frame.horizontalFov < candidate.minFov || frame.horizontalFov > candidate.maxFov) continue
      const anchor = projection(frame, candidate.point)
      if (!anchor) continue
      const marker = { x: anchor[0] - 4, y: anchor[1] - 4, width: 8, height: 8 }
      if (!inside(frame, marker) || occupied.some(other => overlaps(marker, other, 1))) continue
      const label = place(candidate, anchor, frame, measured, occupied)
      if (!label) continue
      result.push(label)
      occupied.push(label.box, marker)
    }
  }
  return result
}

function sameOutsideSide(a: Point, b: Point, c: Point, width: number, height: number) {
  return Math.max(a[0], b[0], c[0]) < 0 || Math.min(a[0], b[0], c[0]) > width ||
    Math.max(a[1], b[1], c[1]) < 0 || Math.min(a[1], b[1], c[1]) > height
}

export function traceConstellationEdge(
  frame: SkyLabelProjection, arc: Edge, add: (first: Point, middle: Point, last: Point) => void,
) {
  traceEdge(frame, arc, add, projection(frame, arc.at(0)), projection(frame, arc.at(1)), arc.at(0.5))
}

function traceEdge(
  frame: SkyLabelProjection, arc: Edge, add: (first: Point, middle: Point, last: Point) => void,
  first: Point | undefined, last: Point | undefined, midpoint: Point,
) {
  const maxStep = Math.min(frame.width, frame.height) / 6
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < maxStep
  function visit(a: Point | undefined, b: Point | undefined, left: number, right: number, depth: number) {
    const halfway = (left + right) / 2
    let position = midpoint
    if (depth < 4) position = arc.at(halfway)
    const mid = projection(frame, position)
    if (a && b && mid) {
      if (sameOutsideSide(a, b, mid, frame.width, frame.height)) return
      if (near(a, mid) && near(mid, b)) {
        add(a, mid, b)
        return
      }
    }
    // A failed projection or a large pixel jump can be the AIT seam,
    // even when both endpoints are valid. Never draw across that jump.
    if (depth === 0 || (!a && !b && !mid)) return
    visit(a, mid, left, halfway, depth - 1)
    visit(mid, b, halfway, right, depth - 1)
  }
  visit(first, last, 0, 1, 4)
}

function drawFigures(ctx: CanvasRenderingContext2D, frame: SkyLabelProjection) {
  if (frame.horizontalFov < 8) return
  ctx.beginPath()
  const add = (first: Point, middle: Point, last: Point) => {
    ctx.moveTo(...first)
    ctx.lineTo(...middle)
    ctx.lineTo(...last)
  }
  const vertices = new Map<Point, Point | undefined>()
  function vertex(point: Point) {
    if (vertices.has(point)) return vertices.get(point)
    const pixel = projection(frame, point)
    vertices.set(point, pixel)
    return pixel
  }
  for (const { lines } of figures) {
    for (const { arc, midpoint } of lines) traceEdge(frame, arc, add, vertex(arc.at(0)), vertex(arc.at(1)), midpoint)
  }
  ctx.strokeStyle = "rgba(7, 21, 27, .8)"
  ctx.lineWidth = 2.5
  ctx.stroke()
  ctx.strokeStyle = "rgba(169, 255, 223, .52)"
  ctx.lineWidth = 0.9
  ctx.stroke()
}

function drawLabel(ctx: CanvasRenderingContext2D, label: Label) {
  const { candidate, anchor: [x, y], box, detail } = label
  const kind = candidate.kind
  if (kind !== "constellation") {
    ctx.beginPath()
    if (kind === "star") ctx.arc(x, y, 2.9, 0, Math.PI * 2)
    else {
      ctx.moveTo(x, y - 3.5)
      ctx.lineTo(x + 4.5, y)
      ctx.lineTo(x, y + 3.5)
      ctx.lineTo(x - 4.5, y)
      ctx.closePath()
    }
    ctx.strokeStyle = halo
    ctx.lineWidth = 3
    ctx.stroke()
    ctx.strokeStyle = ink[kind]
    ctx.lineWidth = 1
    ctx.stroke()
  }
  const textX = box.x + 3
  const textY = box.y + lineHeight / 2
  ctx.font = fonts[kind]
  ctx.lineWidth = 3.5
  ctx.strokeStyle = halo
  ctx.strokeText(candidate.name, textX, textY)
  ctx.fillStyle = ink[kind]
  ctx.fillText(candidate.name, textX, textY)
  if (!detail) return
  ctx.font = fonts.detail
  ctx.strokeText(detail, textX, textY + 13)
  ctx.fillStyle = ink.detail
  ctx.fillText(detail, textX, textY + 13)
}

export function mountSkyLabels(host: HTMLElement, camera: SkyLabelCamera): SkyLabelOverlay {
  const canvas = host.ownerDocument.createElement("canvas")
  canvas.dataset["skyLabels"] = ""
  canvas.setAttribute("aria-hidden", "true")
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none"
  const ctx = canvas.getContext("2d")
  const widths = new Map<string, number>()
  let exclusions: readonly SkyLabelRect[] = []
  let layers = defaultLayers
  let current: SkyLabelProjection | undefined
  let pending = 0
  let destroyed = false
  host.append(canvas)

  function draw() {
    if (!ctx || !current) return
    if (!validViewport(current) || (!layers.stars && !layers.constellations && !layers.galaxies)) {
      canvas.hidden = true
      return
    }
    const ratio = Math.min(window.devicePixelRatio || 1, 2, 4096 / Math.max(current.width, current.height))
    const pixelWidth = Math.round(current.width * ratio)
    const pixelHeight = Math.round(current.height * ratio)
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    canvas.hidden = false
    ctx.setTransform(pixelWidth / current.width, 0, 0, pixelHeight / current.height, 0, 0)
    ctx.clearRect(0, 0, current.width, current.height)
    ctx.textBaseline = "middle"
    ctx.lineCap = "round"
    ctx.lineJoin = "round"
    if (layers.constellations) drawFigures(ctx, current)
    for (const label of layoutSkyLabels(current, layers, exclusions, (kind, text) => {
      const key = `${kind}:${text}`
      const cached = widths.get(key)
      if (cached !== undefined) return cached
      ctx.font = fonts[kind]
      const width = ctx.measureText(text).width
      widths.set(key, width)
      return width
    })) drawLabel(ctx, label)
    for (const box of exclusions) ctx.clearRect(box.x, box.y, box.width, box.height)
  }

  function schedule() {
    if (destroyed || pending) return
    pending = requestAnimationFrame(() => {
      pending = 0
      draw()
    })
  }

  const unsubscribe = camera.subscribeProjection(frame => {
    current = frame
    schedule()
  })
  return {
    setLayers(next) {
      if (layers.stars === next.stars && layers.constellations === next.constellations &&
        layers.galaxies === next.galaxies) return
      layers = { ...next }
      schedule()
    },
    setExcludedRegions(regions) {
      exclusions = regions.filter(box => Number.isFinite(box.x) && Number.isFinite(box.y) &&
        Number.isFinite(box.width) && Number.isFinite(box.height) && box.width > 0 && box.height > 0)
        .map(box => ({ ...box }))
      schedule()
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      if (pending) cancelAnimationFrame(pending)
      unsubscribe()
      canvas.remove()
    },
  }
}

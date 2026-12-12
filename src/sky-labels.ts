import { dot, vector, type Vector } from "./astro.js"
import type { Point } from "./catalog.js"
import { greatCircle } from "./sky-geometry.js"
import constellationData from "./sky-label-data/constellations.json"
import galaxyData from "./sky-label-data/galaxies.json"
import starData from "./sky-label-data/stars.json"

export interface SkyLabelProjection {
  readonly width: number
  readonly height: number
  readonly horizontalFov: number
  readonly center?: Point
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
  enterFov: number
}
type Label = {
  candidate: Candidate
  anchor: Point
  box: SkyLabelRect
  detail: string
  opacity: number
}
type Measure = (kind: Kind | "detail", text: string) => number
type Edge = ReturnType<typeof greatCircle>
type FigureEdge = {
  arc: Edge
  midpoint: Point
  start: Vector
  tangent: Vector
  normal: Vector
  radians: number
}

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
  enterFov: number,
): Candidate {
  let detail = `RA ${row.ra.toFixed(2)}°  Dec ${row.dec.toFixed(2)}°`
  if (row.ly !== null) detail += `  ~${distanceText(row.ly)}`
  return { id: row.id, name: row.name, point: [row.ra, row.dec], kind, enterFov, detail }
}

const stars = starData.rows.map(row => {
  let enterFov = 42
  if (row.mag < 1.3) enterFov = Infinity
  else if (row.mag < 2.1) enterFov = 220
  else if (row.mag < 3.1) enterFov = 115
  else if (row.mag < 4.3) enterFov = 70
  return objectCandidate("star", row, enterFov)
})

// A few recognizable landmarks in different parts of the sky get first
// choice, regardless of apparent magnitude or whether a distance is known.
const galaxyLandmarks = new Set([
  "M31", "M33", "ESO056-115", "NGC0292", "M81", "M51", "M104", "M101", "M87",
  "M83", "NGC5128", "NGC2403", "NGC1316", "NGC2903",
])
const galaxies = galaxyData.rows.map(row => {
  let enterFov = 54
  if (galaxyLandmarks.has(row.id)) enterFov = Infinity
  else if (row.mag !== null && row.mag < 9) enterFov = 260
  else if (row.mag !== null && row.mag < 10) enterFov = 130
  else if (row.mag !== null) enterFov = 85
  return objectCandidate("galaxy", row, enterFov)
}).sort((a, b) => {
  if (a.enterFov === b.enterFov) return 0
  if (a.enterFov > b.enterFov) return -1
  return 1
})

const figures = constellationData.rows.map(({ id, name, ra, dec, radius, vertices, edges }) => {
  const points = vertices.map(({ ra, dec }): Point => [ra, dec])
  const lines: FigureEdge[] = []
  for (const [a, b] of edges) {
    if (a === undefined || b === undefined) continue
    const first = points[a]
    const last = points[b]
    if (first && last) lines.push(figureEdge(greatCircle(first, last)))
  }
  const label: Candidate = {
    id, name, kind: "constellation", point: [ra, dec], detail: "",
    enterFov: 145 + radius * 9,
  }
  return { label, lines }
})
const constellationLabels = figures.map(row => row.label)

function unitInterval(value: number) {
  return Math.min(1, Math.max(0, value))
}

function labelOpacity(candidate: Candidate, fov: number) {
  const zoomIn = unitInterval((1 - fov / candidate.enterFov) / 0.28)
  if (candidate.kind === "constellation") return zoomIn * unitInterval((fov - 5) / 13)
  return zoomIn
}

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
  opacity: number,
): Label | undefined {
  const [x, y] = anchor
  const width = measured(candidate.kind, candidate.name) + 7
  const tryDetail = frame.horizontalFov <= 14 && candidate.detail.length > 0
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
        return { candidate, anchor, box, detail, opacity }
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
  const fov = frame.horizontalFov
  const overview = unitInterval((fov - 26) / 110)
  const limit = Math.max(4, Math.min(32, Math.floor(frame.width * frame.height / 32000)))
  const groups = []
  if (layers.galaxies) groups.push({ candidates: galaxies, weight: 2, cursor: 0, placed: 0 })
  if (layers.stars) groups.push({ candidates: stars, weight: 2.8 - overview, cursor: 0, placed: 0 })
  if (layers.constellations && fov > 5) {
    groups.push({ candidates: constellationLabels, weight: 0.9 + overview * 3, cursor: 0, placed: 0 })
  }
  while (result.length < limit && groups.length > 0) {
    groups.sort((a, b) => a.placed / a.weight - b.placed / b.weight)
    const group = groups[0]
    if (!group) break
    let placed = false
    while (group.cursor < group.candidates.length) {
      const candidate = group.candidates[group.cursor++]
      if (!candidate) continue
      const opacity = labelOpacity(candidate, fov)
      if (opacity < 0.28) continue
      const anchor = projection(frame, candidate.point)
      if (!anchor) continue
      const marker = { x: anchor[0] - 6, y: anchor[1] - 6, width: 12, height: 12 }
      if (!inside(frame, marker) || occupied.some(other => overlaps(marker, other, 1))) continue
      const label = place(candidate, anchor, frame, measured, occupied, opacity)
      if (!label) continue
      result.push(label)
      occupied.push(label.box, marker)
      group.placed++
      placed = true
      break
    }
    if (!placed) groups.shift()
  }
  return result
}

function figureEdge(arc: Edge): FigureEdge {
  const midpoint = arc.at(0.5)
  const radians = arc.angle * Math.PI / 180
  const start = vector(arc.at(0))
  const mid = vector(midpoint)
  const length = Math.sin(radians / 2)
  const cosine = Math.cos(radians / 2)
  let tangent: Vector = [0, 0, 0]
  if (length) {
    tangent = [(mid[0] - start[0] * cosine) / length, (mid[1] - start[1] * cosine) / length,
      (mid[2] - start[2] * cosine) / length]
  }
  const [a, b, c] = start
  const [x, y, z] = tangent
  return {
    arc, midpoint, start, tangent, radians,
    normal: [b * z - c * y, c * x - a * z, a * y - b * x],
  }
}

function deepView(frame: SkyLabelProjection) {
  if (!frame.center || frame.horizontalFov > 20) return undefined
  // The AIT center is locally nearly linear. A full long-side FoV covers
  // the diagonal with margin, even while the viewport rolls.
  const radius = frame.horizontalFov * Math.max(1, frame.height / frame.width) * Math.PI / 180
  if (radius >= Math.PI / 3) return undefined
  return { axis: vector(frame.center), radius, chord: 2 * Math.sin(radius / 2), planeOffset: Math.sin(radius) }
}

function visibleInterval(edge: FigureEdge, view: NonNullable<ReturnType<typeof deepView>>): Point | undefined {
  const { arc, start, tangent, normal, radians } = edge
  if (!radians || Math.abs(dot(view.axis, normal)) > view.planeOffset + 1e-12) return undefined
  let along = Math.atan2(dot(view.axis, tangent), dot(view.axis, start))
  if (along < (radians - 2 * Math.PI) / 2) along += 2 * Math.PI
  const nearest = Math.max(0, Math.min(radians, along))
  const position = vector(arc.at(nearest / radians))
  const [x, y, z] = view.axis
  if (Math.hypot(position[0] - x, position[1] - y, position[2] - z) > view.chord) return undefined
  return [Math.max(0, (along - view.radius) / radians), Math.min(1, (along + view.radius) / radians)]
}

type Segment = readonly [Point, Point]

function clipSegment(frame: SkyLabelProjection, a: Point, b: Point): Segment | undefined {
  let enter = 0
  let leave = 1
  function clip(start: number, delta: number, bound: number) {
    if (!delta) return start >= 0 && start <= bound
    const low = -start / delta
    const high = (bound - start) / delta
    enter = Math.max(enter, Math.min(low, high))
    leave = Math.min(leave, Math.max(low, high))
    return enter < leave
  }
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  if (!clip(a[0], dx, frame.width) || !clip(a[1], dy, frame.height)) return undefined
  const at = (fraction: number): Point => [
    Math.max(0, Math.min(frame.width, a[0] + fraction * dx)),
    Math.max(0, Math.min(frame.height, a[1] + fraction * dy)),
  ]
  return [at(enter), at(leave)]
}

export function traceConstellationEdge(
  frame: SkyLabelProjection, arc: Edge, add: (first: Point, middle: Point, last: Point) => void,
) {
  traceEdge(frame, figureEdge(arc), add, position => projection(frame, position), deepView(frame))
}

function traceEdge(
  frame: SkyLabelProjection, edge: FigureEdge, add: (first: Point, middle: Point, last: Point) => void,
  vertex: (position: Point) => Point | undefined, view: ReturnType<typeof deepView>,
) {
  const { arc, midpoint } = edge
  let interval: Point = [0, 1]
  if (view) {
    const candidate = visibleInterval(edge, view)
    if (!candidate || candidate[0] >= candidate[1]) return
    interval = candidate
  }
  const maxStep = Math.min(frame.width, frame.height) / 6
  const near = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < maxStep
  function addClipped(a: Point, b: Point, c: Point) {
    const first = clipSegment(frame, a, b)
    const second = clipSegment(frame, b, c)
    if (first && second && first[1][0] === second[0][0] && first[1][1] === second[0][1]) {
      add(first[0], first[1], second[1])
    } else {
      if (first) add(first[0], first[1], first[1])
      if (second) add(second[0], second[1], second[1])
    }
  }

  function visit(a: Point | undefined, b: Point | undefined, left: number, right: number, depth: number) {
    const halfway = (left + right) / 2
    const mid = projection(frame, halfway === 0.5 && midpoint || arc.at(halfway))
    if (a && b && mid) {
      const midpointError = Math.hypot(mid[0] - (a[0] + b[0]) / 2, mid[1] - (a[1] + b[1]) / 2)
      // At deep zoom a continuous near-linear chord may extend far offscreen.
      // The midpoint check rejects wrapped chords, whose midpoint jumps away.
      if (midpointError < 0.7 && ((near(a, mid) && near(mid, b)) || frame.horizontalFov <= 20)) {
        addClipped(a, mid, b)
        return
      }
      const padding = 2 * midpointError + 1
      if (Math.max(a[0], b[0], mid[0]) < -padding || Math.min(a[0], b[0], mid[0]) > frame.width + padding ||
        Math.max(a[1], b[1], mid[1]) < -padding || Math.min(a[1], b[1], mid[1]) > frame.height + padding) return
    }
    if (depth === 0 || (!a && !b && !mid)) return
    visit(a, mid, left, halfway, depth - 1)
    visit(mid, b, halfway, right, depth - 1)
  }
  const [lo, hi] = interval
  visit(vertex(arc.at(lo)), vertex(arc.at(hi)), lo, hi, 6)
}

function drawFigures(ctx: CanvasRenderingContext2D, frame: SkyLabelProjection) {
  const fade = 0.66 + 0.34 * unitInterval(frame.horizontalFov / 20)
  const view = deepView(frame)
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
    for (const edge of lines) traceEdge(frame, edge, add, vertex, view)
  }
  ctx.globalAlpha = fade
  ctx.strokeStyle = "rgba(7, 21, 27, .34)"
  ctx.lineWidth = 1.35
  ctx.stroke()
  ctx.strokeStyle = "rgba(169, 255, 223, .31)"
  ctx.lineWidth = 0.65
  ctx.stroke()
  ctx.globalAlpha = 1
}

function drawLabel(ctx: CanvasRenderingContext2D, label: Label) {
  const { candidate, anchor: [x, y], box, detail } = label
  const kind = candidate.kind
  ctx.globalAlpha = label.opacity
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
  if (detail) {
    ctx.font = fonts.detail
    ctx.strokeText(detail, textX, textY + 13)
    ctx.fillStyle = ink.detail
    ctx.fillText(detail, textX, textY + 13)
  }
  ctx.globalAlpha = 1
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

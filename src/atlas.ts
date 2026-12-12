import A from "aladin-lite"
import { Schema } from "effect"
import { dot, offset, vector } from "./astro.js"
import { type Point, type Observation } from "./catalog.js"

const Vector = Schema.Tuple([Schema.Number, Schema.Number, Schema.Number])
const Boundaries = Schema.Struct({
  matrix: Schema.Tuple([Vector, Vector, Vector]),
  rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.String])),
  names: Schema.Record(Schema.String, Schema.String),
})
const decode = Schema.decodeUnknownSync(Boundaries)

export type Atlas = Awaited<ReturnType<typeof startAtlas>>

export async function startAtlas(host: HTMLElement, onCursor: (point: Point, constellation: string) => void, onPin: (point: Point) => void) {
  const [boundary] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}boundaries.json`).then(async response => {
      if (!response.ok) throw new Error("Constellation boundary table could not load.")
      return decode(await response.json())
    }),
    A.init,
  ])
  const viewer = A.aladin(host, {
    survey: "https://alasky.cds.unistra.fr/DSS/DSSColor",
    target: "0 +0", fov: 300, projection: "AIT", cooFrame: "ICRS",
    showCooGrid: true, showReticle: false, showCooLocation: false, showProjectionControl: false,
    gridOptions: { color: "#aec4cf", thickness: 1, opacity: 0.26, showLabels: false },
    showZoomControl: false, showLayersControl: false, showSettingsControl: false, showFullscreenControl: false,
    showSimbadPointerControl: false, showShareControl: false, showFrame: false, showContextMenu: false, log: false,
  })
  const pinLayer = A.graphicOverlay({ color: "#e2a967", lineWidth: 2, name: "Your pin" })
  const ringLayer = A.graphicOverlay({ color: "#82cab9", lineWidth: 2, name: "True footprint" })
  const boxLayer = A.graphicOverlay({ color: "#a4d4e2", lineWidth: 1, name: "Image field of view" })
  const layers = [boxLayer, ringLayer, pinLayer]
  for (const layer of layers) viewer.addOverlay(layer)
  let round: Observation | undefined
  let pin: Point | undefined
  let revealed = false
  let cursorFrame = 0
  let fieldFrame = 0
  let lastCursor: Point = [0, 0]

  function center(): Point {
    const [ra, dec] = viewer.getRaDec()
    if (ra === undefined || dec === undefined) throw new Error("Aladin returned an incomplete pointing.")
    return [ra, dec]
  }

  function identify(point: Point) {
    const v = vector(point)
    const [a, b, c] = boundary.matrix
    const x = dot(a, v), y = dot(b, v), z = dot(c, v)
    const hours = ((Math.atan2(y, x) * 12 / Math.PI) + 24) % 24
    const decl = Math.atan2(z, Math.hypot(x, y)) * 180 / Math.PI
    const row = boundary.rows.find(([west, east, south]) => hours >= west && hours < east && decl >= south)
    if (!row) return "—"
    return boundary.names[row[3]] ?? "—"
  }

  function readCursor(ra: number, dec: number) {
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) return
    lastCursor = [ra, dec]
    if (cursorFrame) return
    cursorFrame = requestAnimationFrame(() => {
      cursorFrame = 0
      onCursor(lastCursor, identify(lastCursor))
    })
  }

  function drawField() {
    fieldFrame = 0
    if (!round || revealed) return
    const [width, height] = round.fovDeg
    const w = width / 2, h = height / 2
    const c = center()
    boxLayer.removeAll()
    boxLayer.add(A.polygon([offset(c, -w, -h), offset(c, w, -h), offset(c, w, h), offset(c, -w, h)]))
  }

  function scheduleField() {
    if (!fieldFrame && !revealed) fieldFrame = requestAnimationFrame(drawField)
  }

  function reset() {
    viewer.gotoRaDec(0, 0)
    viewer.setFoV(300)
  }

  function zoom(scale: number) {
    viewer.setFoV(Math.min(360, Math.max(0.00015, viewer.getFov()[0] * scale)))
  }

  function target() {
    if (!round) return
    viewer.gotoRaDec(...round.center)
    viewer.setFoV(Math.max(...round.fovDeg) * 2.75)
  }

  const arrows = new Map<string, Point>([["ArrowLeft", [1, 0]], ["ArrowRight", [-1, 0]], ["ArrowUp", [0, 1]], ["ArrowDown", [0, -1]]])
  viewer.on("click", ({ ra, dec, isDragging }) => {
    if (isDragging || revealed || !Number.isFinite(ra) || !Number.isFinite(dec)) return
    onPin([ra, dec])
  })
  viewer.on("mouseMove", ({ ra, dec }) => readCursor(ra, dec))
  viewer.on("positionChanged", ({ ra, dec }) => {
    readCursor(ra, dec)
    scheduleField()
  })
  viewer.on("zoomChanged", scheduleField)
  host.addEventListener("keydown", event => {
    const move = arrows.get(event.key)
    if (move) {
      event.preventDefault()
      let speed = 0.13
      if (event.shiftKey) speed = 0.015
      const delta = Math.min(35, viewer.getFov()[0] * speed)
      viewer.gotoRaDec(...offset(center(), move[0] * delta, move[1] * delta))
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault()
      if (event.key === "-") zoom(1.6)
      else zoom(0.625)
    } else if ((event.key === "Enter" || event.key === " ") && !revealed) {
      event.preventDefault()
      onPin(center())
    }
  })
  readCursor(0, 0)

  return {
    zoom, reset, target,
    round(value: Observation) {
      round = value
      revealed = false
      pin = undefined
      for (const layer of layers) layer.removeAll()
      reset()
      scheduleField()
    },
    place(point: Point) {
      pin = point
      pinLayer.removeAll()
      pinLayer.add(A.circle(...point, Math.max(viewer.getFov()[0] / 105, 0.00002)))
    },
    reveal() {
      if (!round) return
      revealed = true
      boxLayer.removeAll()
      ringLayer.add(A.polygon(round.footprint))
      target()
    },
    guess() {
      if (!pin || !round) return
      viewer.gotoRaDec(...pin)
      viewer.setFoV(Math.max(Math.max(...round.fovDeg) * 2.75, 3))
    },
    field() {
      if (round) viewer.setFoV(Math.max(...round.fovDeg) * 3)
    },
  }
}

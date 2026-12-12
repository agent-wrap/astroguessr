import A from "aladin-lite"
import { Schema } from "effect"
import { dot, offset, vector } from "./astro.js"
import { type Point, type Observation } from "./catalog.js"
import { greatCircle, openingFov, signedRoll } from "./sky-geometry.js"
import { skyOverlay, type SkyArc } from "./sky-overlay.js"
import { dssSurvey } from "./survey.js"

const Vector = Schema.Tuple([Schema.Number, Schema.Number, Schema.Number])
const Boundaries = Schema.Struct({
  matrix: Schema.Tuple([Vector, Vector, Vector]),
  rows: Schema.Array(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.String])),
  names: Schema.Record(Schema.String, Schema.String),
})
const decode = Schema.decodeUnknownSync(Boundaries)

export type Atlas = Awaited<ReturnType<typeof startAtlas>>
export type SkyOcclusion = readonly [left: number, top: number, right: number, bottom: number]

export async function prepareAtlas() {
  const [boundary] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}boundaries.json`).then(async response => {
      if (!response.ok) throw new Error("Constellation boundary table could not load.")
      return decode(await response.json())
    }),
    A.init,
  ])
  return boundary
}

export function startAtlas(
  host: HTMLElement, boundary: Awaited<ReturnType<typeof prepareAtlas>>,
  onCursor: (point: Point, constellation: string) => void, onPin: (point: Point) => void,
  onRoll?: (degrees: number) => void, onFov?: (fov: Point) => void,
) {
  function viewportFov() {
    return openingFov(window.visualViewport?.width ?? window.innerWidth, window.visualViewport?.height ?? window.innerHeight)
  }
  const initialFov = viewportFov()
  const viewer = A.aladin(host, {
    survey: dssSurvey,
    target: "0 +0", fov: initialFov, projection: "AIT", cooFrame: "ICRS", backgroundColor: "#07090d",
    showCooGrid: true, showReticle: false, showCooLocation: false, showProjectionControl: false,
    gridOptions: { color: "#aec4cf", thickness: 1, opacity: 0.26, showLabels: false },
    showZoomControl: false, showLayersControl: false, showSettingsControl: false, showFullscreenControl: false,
    showSimbadPointerControl: false, showShareControl: false, showFrame: false, showContextMenu: false,
    showStatusBar: false, showFov: false, log: false,
  })
  const ringLayer = A.graphicOverlay({ color: "#79ffcb", lineWidth: 2, name: "True footprint" })
  const boxLayer = A.graphicOverlay({ color: "#a4d4e2", lineWidth: 1, name: "Image field of view" })
  viewer.addOverlay(boxLayer)
  viewer.addOverlay(ringLayer)
  const overlay = skyOverlay(host, viewer)
  let round: Observation | undefined
  let pin: Point | undefined
  let revealed = false
  let comparison: SkyArc | undefined
  let frame = 0
  let fieldDirty = false
  let cursorDirty = false
  let markersDirty = false
  let lastCursor: Point = [0, 0]
  let mouse: Point | undefined
  let lastRoll: number | undefined
  let lastFov: Point | undefined
  let pendingRoll = 0
  let rollDrag: { id: number; x: number } | undefined
  let settling = 0
  let size = viewer.getSize()
  let horizontalFov = initialFov
  let firstResize = true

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
    cursorDirty = true
    scheduleFrame()
  }

  function drawField() {
    if (!round || revealed) return
    const [width, height] = round.fovDeg
    const w = width / 2, h = height / 2
    const c = center()
    boxLayer.removeAll()
    boxLayer.add(A.polygon([offset(c, -w, -h), offset(c, w, -h), offset(c, w, h), offset(c, -w, h)]))
  }

  function scheduleField() {
    if (revealed) return
    fieldDirty = true
    scheduleFrame()
  }

  function scheduleFrame() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      if (pendingRoll) {
        const delta = pendingRoll
        pendingRoll = 0
        roll(delta)
      }
      frame = 0
      if (settling) {
        const point = center()
        if (point[0] !== lastCursor[0] || point[1] !== lastCursor[1]) {
          settling = 3
          lastCursor = point
          cameraChanged()
        } else settling--
        if (settling) scheduleFrame()
      }
      if (cursorDirty) {
        cursorDirty = false
        let point = lastCursor
        if (mouse) {
          const bounds = host.getBoundingClientRect()
          const x = mouse[0] - bounds.left, y = mouse[1] - bounds.top
          if (x >= 0 && y >= 0 && x < bounds.width && y < bounds.height) point = viewer.pix2world(x, y, "icrs") ?? lastCursor
        }
        if (point.every(Number.isFinite)) onCursor(point, identify(point))
      }
      if (fieldDirty) {
        fieldDirty = false
        drawField()
      }
      if (markersDirty) {
        markersDirty = false
        const target = revealed && round?.center || undefined
        overlay.draw(pin, target, comparison)
      }
      if (onRoll) {
        const angle = signedRoll(viewer.getRotation())
        if (angle !== lastRoll) {
          lastRoll = angle
          onRoll(angle)
        }
      }
      if (onFov) {
        const fov = viewer.getFov()
        if (lastFov?.[0] !== fov[0] || lastFov[1] !== fov[1]) {
          lastFov = fov
          onFov(fov)
        }
      }
    })
  }

  function cameraChanged() {
    cursorDirty = true
    if (pin || revealed) markersDirty = true
    scheduleFrame()
  }

  function reset() {
    viewer.gotoRaDec(0, 0)
    setFov(viewportFov())
    resetOrientation()
  }

  function setFov(fov: number) {
    horizontalFov = fov
    viewer.setFoV(fov)
  }

  function zoom(scale: number) {
    if (!Number.isFinite(scale) || scale <= 0) return
    setFov(Math.min(360, Math.max(0.00015, viewer.getFov()[0] * scale)))
    cameraChanged()
  }

  function pan(horizontal: number, vertical: number) {
    if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) return
    const [width, height] = viewer.getSize()
    let step = 1
    // Near the AIT boundary a large screen-space step can miss the sphere.
    while (step >= 1 / 32) {
      const next = viewer.pix2world(width * (0.5 + horizontal * step), height * (0.5 + vertical * step), "icrs")
      if (next?.every(Number.isFinite)) {
        viewer.gotoRaDec(...next)
        cameraChanged()
        return
      }
      step /= 2
    }
  }

  function roll(degrees: number) {
    if (!Number.isFinite(degrees)) return
    viewer.setRotation(signedRoll(viewer.getRotation() + degrees))
    cameraChanged()
  }

  function resetOrientation() {
    pendingRoll = 0
    viewer.setRotation(0)
    cameraChanged()
  }

  function pinCenter() {
    if (!revealed) onPin(center())
  }

  function target() {
    if (!round) return
    viewer.gotoRaDec(...round.center)
    setFov(Math.max(...round.fovDeg) * 2.75)
    cameraChanged()
  }

  function frameComparison(from: Point, to: Point, arc: SkyArc, fieldWidth: number, occlusions: readonly SkyOcclusion[]) {
    viewer.gotoRaDec(...arc.at(0.5))
    setFov(Math.min(360, Math.max(fieldWidth, arc.angle * 1.4)))
    const [width, height] = viewer.getSize()
    for (let i = 0; i < 9; i++) {
      const a = overlay.project(from), b = overlay.project(to)
      if (a && b) {
        const limit = Math.max(1,
          Math.abs(a[0] - width / 2) / (width * 0.36), Math.abs(b[0] - width / 2) / (width * 0.36),
          Math.abs(a[1] - height / 2) / (height * 0.36), Math.abs(b[1] - height / 2) / (height * 0.36))
        const blocked = (point: Point) => occlusions.some(([left, top, right, bottom]) =>
          point[0] >= left && point[0] <= right && point[1] >= top && point[1] <= bottom)
        const pathBlocked = occlusions.length > 0 && Array.from({ length: 25 }, (_, n) => {
          const projected = overlay.project(arc.at(n / 24))
          return projected !== undefined && blocked(projected)
        }).some(Boolean)
        if (limit <= 1.02 && !pathBlocked) break
      }
      const fov = viewer.getFov()[0]
      if (fov >= 359.99) break
      setFov(Math.min(360, fov * 1.27))
    }
    cameraChanged()
  }

  const arrows = new Map<string, Point>([["ArrowLeft", [-1, 0]], ["ArrowRight", [1, 0]], ["ArrowUp", [0, -1]], ["ArrowDown", [0, 1]]])
  let suppressClick = false
  host.addEventListener("pointerdown", event => {
    if (event.button !== 0) return
    suppressClick = event.pointerType === "mouse" && event.shiftKey
    if (!suppressClick) return
    event.preventDefault()
    event.stopPropagation()
    rollDrag = { id: event.pointerId, x: event.clientX }
    host.setPointerCapture(event.pointerId)
  }, true)
  host.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      mouse = [event.clientX, event.clientY]
      cursorDirty = true
      scheduleFrame()
    }
    if (!rollDrag || event.pointerId !== rollDrag.id) return
    pendingRoll += (event.clientX - rollDrag.x) * 0.32
    rollDrag.x = event.clientX
    scheduleFrame()
  })
  const endRoll = (event: PointerEvent) => {
    if (rollDrag?.id === event.pointerId) rollDrag = undefined
  }
  host.addEventListener("lostpointercapture", endRoll)
  host.addEventListener("pointerup", endRoll)
  host.addEventListener("pointercancel", endRoll)
  host.addEventListener("pointerleave", () => {
    mouse = undefined
    readCursor(...center())
  })
  viewer.on("click", ({ ra, dec, isDragging }) => {
    if (suppressClick || isDragging || revealed || !Number.isFinite(ra) || !Number.isFinite(dec)) return
    onPin([ra, dec])
  })
  viewer.on("positionChanged", ({ dragging }) => {
    // Aladin only reports its inertial motion through the throttled callback.
    if (!dragging) settling = 3
    scheduleField()
    scheduleFrame()
  })
  viewer.on("rotationChanged", cameraChanged)
  // Aladin 3.9.5 emits this event after its debounced WebGL resize. Its public
  // resizeChanged fires before that resize, which preserves pixel scale, not FoV.
  host.addEventListener("AL:zoom.changed", () => {
    const next = viewer.getSize()
    const fov = viewer.getFov()[0]
    if (firstResize || next[0] !== size[0] || next[1] !== size[1]) {
      firstResize = false
      size = next
      mouse = undefined
      if (Math.abs(fov - horizontalFov) > 1e-9) viewer.setFoV(horizontalFov)
      readCursor(...center())
    } else horizontalFov = fov
    cameraChanged()
  })
  host.addEventListener("AL:position.changed", () => {
    readCursor(...center())
    cameraChanged()
  })
  host.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const move = arrows.get(event.key)
    if (move) {
      event.preventDefault()
      let speed = 0.13
      if (event.shiftKey) speed = 0.015
      pan(move[0] * speed, move[1] * speed)
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault()
      if (event.key === "-") zoom(1.6)
      else zoom(0.625)
    } else if (event.key.toLowerCase() === "q" || event.key.toLowerCase() === "e") {
      event.preventDefault()
      let step = 5
      if (event.shiftKey) step = 1
      if (event.key.toLowerCase() === "q") step = -step
      roll(step)
    } else if (event.key === "0") {
      event.preventDefault()
      resetOrientation()
    } else if ((event.key === "Enter" || event.key === " ") && !revealed) {
      event.preventDefault()
      if (!event.repeat) pinCenter()
    }
  })
  readCursor(0, 0)

  return {
    zoom, reset, target, pan, roll, resetOrientation, pinCenter,
    refreshReadings() {
      lastRoll = undefined
      lastFov = undefined
      cameraChanged()
    },
    round(value: Observation) {
      const first = round === undefined
      round = value
      revealed = false
      pin = undefined
      comparison = undefined
      if (!first) {
        boxLayer.removeAll()
        ringLayer.removeAll()
        reset()
      }
      scheduleField()
      markersDirty = true
      cameraChanged()
    },
    place(point: Point) {
      pin = point
      if (revealed && round) comparison = greatCircle(point, round.center)
      markersDirty = true
      scheduleFrame()
    },
    reveal(occlusions: readonly SkyOcclusion[] = []) {
      if (!round) return
      revealed = true
      boxLayer.removeAll()
      ringLayer.add(A.polygon(round.footprint))
      if (!pin) {
        target()
        return
      }
      comparison = greatCircle(pin, round.center)
      frameComparison(pin, round.center, comparison, Math.max(...round.fovDeg) * 2.75, occlusions)
    },
    guess() {
      if (!pin || !round) return
      viewer.gotoRaDec(...pin)
      setFov(Math.max(Math.max(...round.fovDeg) * 2.75, 3))
      cameraChanged()
    },
    field() {
      if (!round) return
      setFov(Math.max(...round.fovDeg) * 3)
      cameraChanged()
    },
  }
}

import A from "aladin-lite"
import { offset } from "./astro.js"
import { constellationAt, constellationBoundaries } from "./constellation.js"
import { type Point, type Observation } from "./catalog.js"
import { greatCircle, guessFramePoint, openingFov, signedRoll, projectionFov, targetImageRoll, type SkyProjectionId } from "./sky-geometry.js"
import type { ComparisonPlacement } from "./sky-comparison.js"
import { skyOverlay, type SkyArc } from "./sky-overlay.js"
import { capFov, searchCap, type SkyCap, type SkyDifficulty } from "./sky-difficulty.js"
import { cameraMotion, type SkyMotion } from "./sky-motion.js"
import { fieldFraming, nativeSurveyFov, surveyOrder, type SurveyReader, type SurveySampling } from "./survey.js"
import { simbadOverlay } from "./simbad.js"
import { imageryLayers, layerOpacity, type SkyImageryLayer } from "./imagery-layers.js"
import { coverageRadius } from "./xmm-coverage.js"
import { normalizeExploreCamera, type ExploreCamera } from "./explore-view.js"

export type { Difficulty, SkyDifficulty } from "./sky-difficulty.js"
export type { SkyMotion } from "./sky-motion.js"
export type { SimbadStatus } from "./simbad.js"
export { skyProjections, type SkyProjectionId } from "./sky-geometry.js"
export { skySurveys, type SkySurveyId, type SkyImageryLayer, type SkyImageryLayersStatus, type SkyImageryBackdropStatus } from "./imagery-layers.js"
export type SkyDetailStatus = "idle" | "refining" | "resolution-limit"
export interface SkyProjection {
  readonly width: number
  readonly height: number
  readonly horizontalFov: number
  readonly center?: Point
  readonly projectionId?: SkyProjectionId
  project(point: Point): Point | undefined
}

export type Atlas = Awaited<ReturnType<typeof startAtlas>>
export type SkyOcclusion = readonly [left: number, top: number, right: number, bottom: number]

export async function prepareAtlas() {
  await A.init
  return constellationBoundaries
}

export function startAtlas(
  host: HTMLElement, boundary: Awaited<ReturnType<typeof prepareAtlas>>,
  onCursor: (point: Point, constellation: string) => void, onPin: (point: Point, rotation?: number) => void,
  onRoll?: (degrees: number) => void, onFov?: (fov: Point) => void,
  surveys?: SurveyReader["Service"],
) {
  const viewport = (): Point => [window.visualViewport?.width ?? window.innerWidth, window.visualViewport?.height ?? window.innerHeight]
  function viewportFov() {
    return openingFov(...viewport())
  }
  const initialFov = viewportFov()
  const viewer = A.aladin(host, {
    survey: [],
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
  const controls = new AbortController()
  const signal = controls.signal
  const projections = new Set<(projection: SkyProjection) => void>()
  const exploreCameraListeners = new Set<(camera: ExploreCamera) => void>()
  const detailListeners = new Set<(status: SkyDetailStatus) => void>()
  const simbad = simbadOverlay(host, A, viewer, center, overlay.project, surveys?.fetch)
  const imagery = imageryLayers(A, viewer, host, undefined, surveys)
  let registered: ReturnType<typeof import("./sky-comparison.js").mountSkyComparison> | undefined
  let guessed: typeof registered
  let pinRotation: number | undefined
  let fieldRotation: number | undefined
  let fieldPlacement: ComparisonPlacement | undefined
  const paintRing = ringLayer.draw.bind(ringLayer)
  ringLayer.draw = context => {
    if (revealed && registered && host.parentElement?.dataset["primary"] !== "false") registered.draw(projection())
    else paintRing(context)
  }
  function clearRegistered() {
    registered?.dispose()
    registered = undefined
  }
  function clearGuessed() {
    guessed?.dispose()
    guessed = undefined
  }
  let round: Observation | undefined
  let region: SkyCap | undefined
  let pin: Point | undefined
  let revealed = false
  let exploringSaved = false
  let simbadRequested = false
  let easyGuide = false
  let comparison: SkyArc | undefined
  let frame = 0
  let fieldPoints: [Point, Point, Point, Point] | undefined
  let fieldCenter: Point | undefined
  let cursorDirty = false
  let markersDirty = false
  let projectionDirty = false
  let lastCursor: Point = [0, 0]
  let mouse: Point | undefined
  let lastRoll: number | undefined
  let lastFov: Point | undefined
  let pendingRoll = 0
  let rollDrag: { id: number; x: number } | undefined
  let pinTap: { id: number; x: number; y: number } | undefined
  let identifyTimer = 0
  const touches = new Set<number>()
  let settling = 0
  let incompletePointing = false
  const surface = host.querySelector("canvas.aladin-imageCanvas")
  function renderSize(): Point {
    if (surface instanceof HTMLCanvasElement) return [surface.width, surface.height]
    return viewer.getSize()
  }
  let size = renderSize()
  let horizontalFov = initialFov
  let projectionId: SkyProjectionId = "AIT"
  let restoreFov = false
  let detail: SkyDetailStatus = "idle"
  let detailTimeout = 0
  let imageOrder = surveyOrder(initialFov, viewer.getSize()[0])
  let sampling: SurveySampling | undefined
  let gridEnabled = true
  let gridOpacity = 0.26
  let gridChanged = false
  let lastExploreCamera: ExploreCamera | undefined
  const motion = cameraMotion((x, y, angle, logScale) => {
    if (x || y) pan(x, y)
    if (angle) roll(angle)
    if (logScale) zoom(Math.exp(logScale))
  })

  function projection(): SkyProjection {
    const [width, height] = viewer.getSize()
    const pointing = center()
    return { width, height, horizontalFov: viewer.getFov()[0], ...(pointing && { center: pointing }),
      projectionId, project: overlay.project }
  }

  function readExploreCamera(): ExploreCamera | undefined {
    const pointing = center()
    const width = viewer.getFov()[0]
    const roll = viewer.getRotation()
    if (!pointing || Math.abs(pointing[1]) > 90 || !Number.isFinite(width) || width <= 0 || !Number.isFinite(roll)) return undefined
    return normalizeExploreCamera({ center: pointing, horizontalFov: width, roll, projection: projectionId })
  }

  function publishExploreCamera() {
    if (round || exploreCameraListeners.size === 0) return
    const camera = readExploreCamera()
    if (!camera || (lastExploreCamera && camera.projection === lastExploreCamera.projection &&
      camera.horizontalFov === lastExploreCamera.horizontalFov && camera.roll === lastExploreCamera.roll &&
      camera.center[0] === lastExploreCamera.center[0] && camera.center[1] === lastExploreCamera.center[1])) return
    lastExploreCamera = camera
    for (const listener of exploreCameraListeners) listener(camera)
  }

  function publishDetail(next: SkyDetailStatus) {
    if (next === detail) return
    detail = next
    for (const listener of detailListeners) listener(next)
  }

  function settledDetail(): SkyDetailStatus {
    if (sampling && viewer.getFov()[0] < nativeSurveyFov(viewer.getSize()[0], sampling) * 0.995) return "resolution-limit"
    return "idle"
  }

  function updateDetail() {
    const source = imagery.sampling()
    if (source !== sampling) {
      sampling = source
      resetDetail()
      publishDetail(settledDetail())
      return
    }
    if (!sampling) return
    const order = surveyOrder(viewer.getFov()[0], viewer.getSize()[0], sampling)
    // Aladin exposes no tile-ready event. Only signal a brief refinement window
    // on entry to a finer tile order, not on every zoom tick within that order.
    if (order > imageOrder) {
      clearTimeout(detailTimeout)
      publishDetail("refining")
      detailTimeout = window.setTimeout(() => {
        detailTimeout = 0
        publishDetail(settledDetail())
      }, 850)
    } else if (order < imageOrder || !detailTimeout) {
      clearTimeout(detailTimeout)
      detailTimeout = 0
      publishDetail(settledDetail())
    }
    imageOrder = order
  }

  function resetDetail() {
    clearTimeout(detailTimeout)
    detailTimeout = 0
    imageOrder = surveyOrder(viewer.getFov()[0], viewer.getSize()[0], sampling)
    publishDetail("idle")
  }

  function beginMotion(source: string, action: SkyMotion, fine = false) {
    if (signal.aborted || document.hidden) return
    motion.begin(source, action, fine, performance.now())
    scheduleFrame()
  }

  function stopMotion() {
    motion.stop()
    pendingRoll = 0
    pinTap = undefined
    if (!rollDrag) return
    const { id } = rollDrag
    rollDrag = undefined
    if (host.hasPointerCapture(id)) host.releasePointerCapture(id)
  }

  function center(): Point | undefined {
    const [ra, dec] = viewer.getRaDec()
    if (ra === undefined || dec === undefined || !Number.isFinite(ra) || !Number.isFinite(dec)) {
      if (!incompletePointing) console.warn("Aladin returned an incomplete pointing.")
      incompletePointing = true
      return
    }
    incompletePointing = false
    return [ra, dec]
  }

  function worldFromPixel(x: number, y: number): Point | undefined {
    try {
      const point = viewer.pix2world(x, y, "icrs")
      if (point?.every(Number.isFinite)) return point
    } catch {
      // Aladin 3.9.5 destructures the missing WASM result on an invalid pixel.
    }
    return undefined
  }

  function readCursor(ra: number, dec: number) {
    if (!Number.isFinite(ra) || !Number.isFinite(dec)) return
    lastCursor = [ra, dec]
    cursorDirty = true
    scheduleFrame()
  }

  function readCenter() {
    const point = center()
    if (point) readCursor(...point)
  }

  function clearField() {
    fieldPoints = undefined
    fieldCenter = undefined
    fieldRotation = undefined
    fieldPlacement = undefined
    boxLayer.removeAll()
  }

  function currentRotation() {
    const roll = viewer.getRotation()
    if (Number.isFinite(roll)) return signedRoll(roll)
    return undefined
  }

  function updateField() {
    if (!round || revealed) return
    const c = pinRotation !== undefined && pin || center()
    const rotation = pinRotation ?? currentRotation()
    if (!c || rotation === undefined) return
    if (fieldCenter?.[0] === c[0] && fieldCenter[1] === c[1] && fieldRotation === rotation) return
    const size = round.fovDeg
    const place = (u: number, v: number) => guessFramePoint(c, size, rotation, u, v)
    fieldPlacement = place
    fieldCenter = c
    fieldRotation = rotation
    const vertices: [Point, Point, Point, Point] = [place(0, 0), place(1, 0), place(1, 1), place(0, 1)]
    if (fieldPoints) {
      fieldPoints[0] = vertices[0]
      fieldPoints[1] = vertices[1]
      fieldPoints[2] = vertices[2]
      fieldPoints[3] = vertices[3]
    } else {
      fieldPoints = vertices
      boxLayer.add(A.polygon(fieldPoints))
    }
  }

  function showField() {
    if (!round || revealed || fieldPoints) return
    updateField()
  }

  // Aladin 3.9.5 retains the polygon's vertex array. Updating it at paint time
  // uses the camera for that frame, including inertia between position events.
  const paintField = boxLayer.draw.bind(boxLayer)
  boxLayer.draw = context => {
    if (!round || revealed || !fieldPoints) return
    updateField()
    if (guessed && fieldPlacement && host.parentElement?.dataset["primary"] !== "false") guessed.draw(projection(), fieldPlacement)
    else paintField(context)
  }

  function scheduleFrame() {
    if (frame || signal.aborted) return
    frame = requestAnimationFrame(now => {
      if (restoreFov) {
        restoreFov = false
        if (Math.abs(viewer.getFov()[0] - horizontalFov) > 1e-9) viewer.setFoV(horizontalFov)
      }
      motion.advance(now)
      if (pendingRoll) {
        const delta = pendingRoll
        pendingRoll = 0
        roll(delta)
      }
      frame = 0
      if (gridChanged) {
        gridChanged = false
        viewer.setCooGrid({ enabled: gridEnabled, opacity: gridOpacity })
      }
      if (settling) {
        const point = center()
        if (point && (point[0] !== lastCursor[0] || point[1] !== lastCursor[1])) {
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
          if (x >= 0 && y >= 0 && x < bounds.width && y < bounds.height) point = worldFromPixel(x, y) ?? lastCursor
        }
        if (point.every(Number.isFinite)) onCursor(point, constellationAt(point, boundary))
      }
      if (markersDirty) {
        markersDirty = false
        const target = revealed && round?.center || undefined
        const cap = !revealed && region || undefined
        overlay.draw(pin, target, comparison, cap)
      }
      if (projectionDirty) {
        projectionDirty = false
        const pointing = center()
        showField()
        if (imagery.needsCoverage()) {
          if (pointing) imagery.checkCoverage(pointing, coverageRadius(projectionId, pointing, viewer.getSize(), worldFromPixel))
          else imagery.checkCoverage(undefined, undefined)
        }
        imagery.updateSurveyView(pointing, viewer.getSize()[0], viewer.getFov()[0])
        updateDetail()
        simbad.cameraChanged()
        if (projections.size) {
          const view = projection()
          for (const listener of projections) listener(view)
        }
        publishExploreCamera()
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
      if (motion.active()) scheduleFrame()
    })
  }

  function cameraChanged() {
    cursorDirty = true
    projectionDirty = true
    if (pin || revealed || region) markersDirty = true
    scheduleFrame()
  }

  function reset() {
    stopMotion()
    if (region && !revealed) {
      const [width, height] = viewport()
      const fitted = capFov(region.openingRadius, width, height)
      const floor = easyGuide && nativeSurveyFov(viewer.getSize()[0], sampling) || 0
      const fov = Math.max(fitted, floor)
      let pointing = region.center
      if (easyGuide && width > 0 && width <= 550 && height > width) {
        // Keep the ring between the readouts and the pin console on short screens.
        const rise = Math.min(height * .12, Math.max(0, height / 2 - 265))
        pointing = offset(pointing, 0, -fov * rise / width)
      }
      viewer.gotoRaDec(...pointing)
      setFov(fov)
    } else {
      viewer.gotoRaDec(0, 0)
      setFov(viewportFov())
    }
    resetOrientation()
  }

  function setFov(fov: number) {
    horizontalFov = projectionFov(projectionId, fov)
    viewer.setFoV(horizontalFov)
  }

  function setProjection(id: SkyProjectionId) {
    if (signal.aborted || id === projectionId) return
    stopMotion()
    const pointing = center()
    const rotation = viewer.getRotation()
    const width = viewer.getFov()[0]
    projectionId = id
    viewer.setProjection(id)
    const after = center()
    if (pointing && (!after || Math.abs(after[0] - pointing[0]) > 1e-8 || Math.abs(after[1] - pointing[1]) > 1e-8)) viewer.gotoRaDec(...pointing)
    if (Math.abs(signedRoll(viewer.getRotation() - rotation)) > 1e-8) viewer.setRotation(rotation)
    setFov(width)
    cameraChanged()
  }

  function zoom(scale: number) {
    if (!Number.isFinite(scale) || scale <= 0) return
    const fov = viewer.getFov()[0]
    const next = projectionFov(projectionId, fov * scale)
    if (Math.abs(next - fov) < 1e-12) return
    setFov(next)
    cameraChanged()
  }

  function pan(horizontal: number, vertical: number) {
    if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) return
    const [width, height] = viewer.getSize()
    let step = 1
    // Near a projection boundary a large screen-space step can miss the sphere.
    while (step >= 1 / 32) {
      const next = worldFromPixel(width * (0.5 + horizontal * step), height * (0.5 + vertical * step))
      if (next) {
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
    const point = center()
    if (!revealed && point) onPin(point, currentRotation())
  }

  function frameTarget(round: Observation, rotation?: number) {
    viewer.gotoRaDec(...round.center)
    setFov(Math.max(...round.fovDeg) * 2.75)
    if (rotation !== undefined) viewer.setRotation(rotation)
    cameraChanged()
  }

  function target() {
    if (!round || !revealed) return
    stopMotion()
    frameTarget(round, targetImageRoll(round.imageUpPositionAngleDeg))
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
      const next = projectionFov(projectionId, fov * 1.27)
      if (next <= fov + 1e-9) break
      setFov(next)
    }
    cameraChanged()
  }

  const keys = new Map<string, SkyMotion>([
    ["arrowleft", "pan-left"], ["arrowright", "pan-right"], ["arrowup", "pan-up"], ["arrowdown", "pan-down"],
    ["q", "roll-left"], ["e", "roll-right"], ["+", "zoom-in"], ["=", "zoom-in"], ["-", "zoom-out"],
  ])
  const keyboard = new Set<string>()
  const pointerTracking = { capture: true, signal }
  function cancelIdentification() {
    clearTimeout(identifyTimer)
    simbad.hideIdentification()
  }
  // Aladin can report both the touchend and synthesized mouseup for one tap.
  // Own pin eligibility with Pointer Events; Aladin still owns motion.
  window.addEventListener("pointerdown", event => {
    if (event.pointerType !== "touch") return
    touches.add(event.pointerId)
    if (touches.size > 1) {
      pinTap = undefined
      cancelIdentification()
    }
  }, pointerTracking)
  host.addEventListener("pointerdown", event => {
    if (event.button !== 0) return
    stopMotion()
    cancelIdentification()
    if (event.pointerType !== "mouse" || !event.shiftKey) {
      const node = event.target
      const exploresOnTouch = exploringSaved && event.pointerType === "touch"
      if ((!revealed || exploresOnTouch) && event.isPrimary && touches.size <= 1 && node instanceof HTMLCanvasElement &&
        (node.classList.contains("aladin-catalogCanvas") || node.classList.contains("aladin-imageCanvas"))) {
        pinTap = { id: event.pointerId, x: event.clientX, y: event.clientY }
        if (event.pointerType === "touch") {
          const tap = pinTap
          identifyTimer = window.setTimeout(() => {
            // A successful hold identifies instead of pinning; ordinary taps still pin.
            if (pinTap === tap && simbad.identify(tap.x, tap.y, true)) pinTap = undefined
          }, 450)
        }
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    rollDrag = { id: event.pointerId, x: event.clientX }
    host.setPointerCapture(event.pointerId)
  }, { capture: true, signal })
  const moved = (event: PointerEvent, tap: { x: number; y: number }) =>
    (event.clientX - tap.x) ** 2 + (event.clientY - tap.y) ** 2 > 25
  window.addEventListener("pointermove", event => {
    const tap = pinTap
    if (tap?.id === event.pointerId &&
      (moved(event, tap) || event.getCoalescedEvents?.().some(sample => moved(sample, tap)))) {
      pinTap = undefined
      cancelIdentification()
    }
  }, pointerTracking)
  window.addEventListener("pointerup", event => {
    touches.delete(event.pointerId)
    const tap = pinTap
    if (tap?.id !== event.pointerId) return
    clearTimeout(identifyTimer)
    pinTap = undefined
    if (revealed || event.button !== 0 || moved(event, tap)) return
    const bounds = host.getBoundingClientRect()
    const x = event.clientX - bounds.left, y = event.clientY - bounds.top
    if (x < 0 || x >= bounds.width || y < 0 || y >= bounds.height) return
    const point = worldFromPixel(x, y)
    if (point) onPin(point, currentRotation())
  }, pointerTracking)
  window.addEventListener("pointercancel", event => {
    touches.delete(event.pointerId)
    if (pinTap?.id === event.pointerId) pinTap = undefined
    if (event.isPrimary) cancelIdentification()
  }, pointerTracking)
  host.addEventListener("wheel", () => { pinTap = undefined; cancelIdentification() }, { passive: true, signal })
  host.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse" || event.pointerType === "pen") {
      mouse = [event.clientX, event.clientY]
      if (event.buttons === 0) simbad.identify(...mouse)
      cursorDirty = true
      scheduleFrame()
    }
    if (!rollDrag || event.pointerId !== rollDrag.id) return
    pendingRoll += (event.clientX - rollDrag.x) * 0.32
    rollDrag.x = event.clientX
    scheduleFrame()
  }, { signal })
  const endRoll = (event: PointerEvent) => {
    if (rollDrag?.id === event.pointerId) rollDrag = undefined
  }
  host.addEventListener("lostpointercapture", event => {
    if (pinTap?.id === event.pointerId) pinTap = undefined
  }, { signal })
  host.addEventListener("lostpointercapture", endRoll, { signal })
  host.addEventListener("pointerup", endRoll, { signal })
  host.addEventListener("pointercancel", endRoll, { signal })
  host.addEventListener("pointerleave", event => {
    if (event.pointerType !== "touch") cancelIdentification()
    mouse = undefined
    readCenter()
  }, { signal })
  viewer.on("positionChanged", ({ dragging }) => {
    // Aladin only reports its inertial motion through the throttled callback.
    if (!dragging) settling = 3
    if (!round && exploreCameraListeners.size) cameraChanged()
    scheduleFrame()
  })
  viewer.on("rotationChanged", cameraChanged)
  // Aladin 3.9.5 can emit zoom while the WebGL resize is still updating pixel
  // scale. Restore the requested FoV after that callback has unwound.
  host.addEventListener("AL:zoom.changed", () => {
    const next = renderSize()
    const fov = viewer.getFov()[0]
    if (next[0] !== size[0] || next[1] !== size[1]) {
      stopMotion()
      size = next
      mouse = undefined
      restoreFov = true
      readCenter()
    } else if (!restoreFov) horizontalFov = fov
    cameraChanged()
  }, { signal })
  host.addEventListener("AL:position.changed", () => {
    readCenter()
    cameraChanged()
  }, { signal })
  function releaseKey(event: KeyboardEvent) {
    const source = `atlas-key:${event.code || event.key}`
    if (keyboard.delete(source)) motion.end(source)
  }
  function releaseKeys() {
    for (const source of keyboard) motion.end(source)
    keyboard.clear()
  }
  window.addEventListener("keyup", releaseKey, { signal })
  window.addEventListener("blur", () => { releaseKeys(); stopMotion(); touches.clear(); pinTap = undefined; cancelIdentification() }, { signal })
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { releaseKeys(); stopMotion(); touches.clear(); pinTap = undefined; cancelIdentification() }
  }, { signal })
  host.addEventListener("blur", releaseKeys, { signal })
  host.addEventListener("keydown", event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const move = keys.get(event.key.toLowerCase())
    if (move) {
      event.preventDefault()
      const source = `atlas-key:${event.code || event.key}`
      if (!event.repeat && !keyboard.has(source)) {
        keyboard.add(source)
        beginMotion(source, move, event.shiftKey && event.key !== "+")
      }
    } else if (event.key === "0") {
      event.preventDefault()
      if (!event.repeat) { stopMotion(); resetOrientation() }
    } else if ((event.key === "Enter" || event.key === " ") && !revealed) {
      event.preventDefault()
      if (!event.repeat) pinCenter()
    }
  }, { signal })
  readCursor(0, 0)
  const stopImageryUpdates = imagery.subscribe(cameraChanged)

  return {
    zoom, reset, target, pan, roll, resetOrientation, pinCenter, setProjection,
    mountGuessed(mount: typeof import("./sky-comparison.js").mountSkyComparison) {
      if (signal.aborted || !round || revealed) return
      clearGuessed()
      const layer = mount(host, "guess")
      guessed = layer
      viewer.view.requestRedraw()
      return {
        layer,
        dispose() {
          if (guessed !== layer) return
          clearGuessed()
          viewer.view.requestRedraw()
        },
      }
    },
    mountRegistered(mount: typeof import("./sky-comparison.js").mountSkyComparison) {
      if (signal.aborted || !round) return
      clearRegistered()
      const layer = mount(host)
      registered = layer
      viewer.view.requestRedraw()
      return {
        layer,
        dispose() {
          if (registered !== layer) return
          clearRegistered()
          viewer.view.requestRedraw()
        },
      }
    },
    beginMotion, stopMotion,
    endMotion: motion.end,
    stepMotion(direction: SkyMotion, fine = false) {
      if (!signal.aborted) motion.step(direction, fine)
    },
    subscribeProjection(listener: (projection: SkyProjection) => void) {
      if (signal.aborted) return () => {}
      projections.add(listener)
      listener(projection())
      return () => { projections.delete(listener) }
    },
    readExploreCamera,
    restoreExploreCamera(camera: ExploreCamera) {
      if (signal.aborted || round) return
      stopMotion()
      setProjection(camera.projection)
      viewer.gotoRaDec(...camera.center)
      viewer.setRotation(camera.roll)
      setFov(camera.horizontalFov)
      readCenter()
      cameraChanged()
    },
    subscribeExploreCamera(listener: (camera: ExploreCamera) => void) {
      if (signal.aborted || round) return () => {}
      const camera = readExploreCamera()
      if (exploreCameraListeners.size === 0) lastExploreCamera = camera
      exploreCameraListeners.add(listener)
      if (camera) listener(camera)
      return () => { exploreCameraListeners.delete(listener) }
    },
    setExploreMarker(marker: Point | null) {
      if (signal.aborted || round) return
      pin = marker ?? undefined
      markersDirty = true
      scheduleFrame()
    },
    subscribeDetailStatus(listener: (status: SkyDetailStatus) => void) {
      if (signal.aborted) return () => {}
      detailListeners.add(listener)
      listener(detail)
      return () => { detailListeners.delete(listener) }
    },
    subscribeSimbadStatus: simbad.subscribe,
    subscribeImageryLayersStatus: imagery.subscribe,
    subscribeImageryBackdropStatus: imagery.subscribeBackdrop,
    subscribeSurveyHints: imagery.subscribeSurveyHints,
    retryImageryLayer: imagery.retry,
    setImageryLayers(layers: readonly SkyImageryLayer[]) {
      if (signal.aborted) return
      imagery.set(layers)
      cameraChanged()
    },
    setGrid(visible: boolean, opacity: number) {
      if (signal.aborted) return
      const alpha = layerOpacity(opacity)
      if (gridEnabled === visible && gridOpacity === alpha) return
      gridEnabled = visible
      gridOpacity = alpha
      gridChanged = true
      scheduleFrame()
    },
    setSimbadVisible(visible: boolean) {
      simbadRequested = visible
      if (!signal.aborted) simbad.setVisible(visible && (!revealed || exploringSaved))
    },
    dispose() {
      stopMotion()
      cancelIdentification()
      controls.abort()
      if (frame) cancelAnimationFrame(frame)
      projections.clear()
      exploreCameraListeners.clear()
      resetDetail()
      detailListeners.clear()
      simbad.dispose()
      stopImageryUpdates()
      imagery.dispose()
      viewer.on("positionChanged", undefined)
      viewer.on("rotationChanged", undefined)
      clearField()
      clearGuessed()
      clearRegistered()
      boxLayer.draw = paintField
      ringLayer.draw = paintRing
      overlay.dispose()
    },
    refreshReadings() {
      lastRoll = undefined
      lastFov = undefined
      cameraChanged()
      if (registered || guessed) viewer.view.requestRedraw()
    },
    round(value: Observation, difficulty?: SkyDifficulty) {
      const first = round === undefined
      stopMotion()
      clearGuessed()
      clearRegistered()
      round = value
      revealed = false
      exploringSaved = false
      pin = undefined
      pinRotation = undefined
      comparison = undefined
      region = difficulty && searchCap(difficulty, value.id, value.center, value.footprint)
      easyGuide = difficulty?.difficulty === "Guided"
      if (!first || region) reset()
      resetDetail()
      clearField()
      showField()
      ringLayer.removeAll()
      markersDirty = true
      cameraChanged()
    },
    place(point: Point, rotation?: number) {
      pin = point
      pinRotation = rotation
      if (revealed && round) comparison = greatCircle(point, round.center)
      markersDirty = true
      scheduleFrame()
      if (!revealed) viewer.view.requestRedraw()
    },
    reveal(occlusions: readonly SkyOcclusion[] = [], exploreSaved = false) {
      if (!round) return
      stopMotion()
      revealed = true
      exploringSaved = exploreSaved
      simbad.setVisible(exploreSaved && simbadRequested)
      clearGuessed()
      clearField()
      ringLayer.removeAll()
      ringLayer.add(A.polygon(round.footprint))
      if (!pin) {
        frameTarget(round)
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
      if (!round || (revealed && !exploringSaved)) return
      stopMotion()
      setFov(fieldFraming(round.fovDeg, ...viewer.getSize(), imagery.sampling()))
      cameraChanged()
    },
  }
}

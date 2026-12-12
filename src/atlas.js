import A from "aladin-lite"
import { offset } from "./astro.js"

export const atlasEvents = new EventTarget()
const announce = (type, detail) => atlasEvents.dispatchEvent(new CustomEvent(type, { detail }))
let viewer, pinLayer, ringLayer, boxLayer
let round, pin, revealed = false, boundary

export async function startAtlas() {
  if (viewer) return
  const [shapes] = await Promise.all([
    fetch(`${import.meta.env.BASE_URL}boundaries.json`).then(r => {
      if (!r.ok) throw new Error("Constellation boundary table could not load.")
      return r.json()
    }),
    A.init,
  ])
  boundary = shapes
  const host = document.getElementById("atlas")
  viewer = A.aladin(host, {
    survey: "https://alasky.cds.unistra.fr/DSS/DSSColor",
    target: "0 +0", fov: 300, projection: "AIT", cooFrame: "ICRS",
    showCooGrid: true, showReticle: false, showCooLocation: false, showProjectionControl: false,
    gridOptions: { color: "#9bccdf", thickness: 1, opacity: 0.36, showLabels: false },
    showZoomControl: false, showLayersControl: false, showSettingsControl: false, showFullscreenControl: false,
    showSimbadPointerControl: false, showShareControl: false, showFrame: false, showContextMenu: false, log: false,
  })
  pinLayer = A.graphicOverlay({ color: "#f1a576", lineWidth: 2, name: "Your pin" })
  ringLayer = A.graphicOverlay({ color: "#72e5d9", lineWidth: 2, name: "True footprint" })
  boxLayer = A.graphicOverlay({ color: "#92d7e9", lineWidth: 1, name: "Image field of view" })
  for (const layer of [boxLayer, ringLayer, pinLayer]) viewer.addOverlay(layer)
  viewer.on("click", ({ ra, dec, isDragging }) => {
    if (!isDragging && !revealed && Number.isFinite(ra) && Number.isFinite(dec)) announce("pin", [ra, dec])
  })
  viewer.on("mouseMove", ({ ra, dec }) => {
    if (Number.isFinite(ra) && Number.isFinite(dec)) announce("cursor", [ra, dec])
  })
  viewer.on("positionChanged", ({ ra, dec }) => {
    if (Number.isFinite(ra) && Number.isFinite(dec)) announce("center", [ra, dec])
    drawField()
  })
  viewer.on("zoomChanged", drawField)
  host.addEventListener("keydown", event => {
    const directions = { ArrowLeft: [1, 0], ArrowRight: [-1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }
    if (event.key in directions) {
      event.preventDefault()
      const delta = Math.min(35, viewer.getFov()[0] * (event.shiftKey ? 0.015 : 0.13))
      const [x, y] = directions[event.key]
      viewer.gotoRaDec(...offset(viewer.getRaDec(), x * delta, y * delta))
    } else if (event.key === "+" || event.key === "=" || event.key === "-") {
      event.preventDefault()
      zoomAtlas(event.key === "-" ? 1.6 : 0.625)
    } else if ((event.key === "Enter" || event.key === " ") && !revealed) {
      event.preventDefault()
      announce("pin", viewer.getRaDec())
    }
  })
}

export function constellation([ra, dec]) {
  if (!boundary) return "—"
  const degree = Math.PI / 180
  const v = [Math.cos(ra * degree) * Math.cos(dec * degree), Math.sin(ra * degree) * Math.cos(dec * degree), Math.sin(dec * degree)]
  const [x, y, z] = boundary.matrix.map(row => row.reduce((a, b, i) => a + b * v[i], 0))
  const hours = ((Math.atan2(y, x) * 12 / Math.PI) + 24) % 24
  const decl = Math.atan2(z, Math.hypot(x, y)) / degree
  const row = boundary.rows.find(([west, east, south]) => hours >= west && hours < east && decl >= south)
  return boundary.names[row?.[3]] ?? "—"
}

export function zoomAtlas(scale) {
  const width = viewer?.getFov()[0]
  if (width) viewer.setFoV(Math.min(360, Math.max(0.00015, width * scale)))
}

function drawField() {
  if (!round || revealed) return
  boxLayer.removeAll()
  const [w, h] = round.fovDeg.map(v => v / 2)
  const c = viewer.getRaDec()
  boxLayer.add(A.polygon([[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => offset(c, x, y))))
}

export function runAtlas(action, currentRound, point) {
  if (!viewer) return
  if (action === "pin") {
    pin = point
    pinLayer.removeAll()
    pinLayer.add(A.circle(...pin, Math.max(viewer.getFov()[0] / 105, 0.00002)))
  } else if (action === "reveal") {
    revealed = true
    boxLayer.removeAll()
    ringLayer.add(A.polygon(currentRound.footprint))
    viewer.gotoRaDec(...currentRound.center)
    viewer.setFoV(Math.max(...currentRound.fovDeg) * 2.75)
  } else if (action === "target") {
    viewer.gotoRaDec(...round.center)
    viewer.setFoV(Math.max(...round.fovDeg) * 2.75)
  } else if (action === "guess" && pin) {
    viewer.gotoRaDec(...pin)
    viewer.setFoV(Math.max(Math.max(...round.fovDeg) * 2.75, 3))
  } else if (action === "field" && round) {
    viewer.setFoV(Math.max(...round.fovDeg) * 3)
  } else if (action === "reset") {
    viewer.gotoRaDec(0, 0)
    viewer.setFoV(300)
  } else if (action === "round") {
    round = currentRound
    revealed = false
    pin = null
    for (const layer of [boxLayer, ringLayer, pinLayer]) layer.removeAll()
    viewer.gotoRaDec(0, 0)
    viewer.setFoV(300)
    drawField()
  }
}

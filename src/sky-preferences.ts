import { Schema } from "effect"
import { defaultSurveyOrder } from "./imagery-layers.js"

export const SurveyId = Schema.Literals(["dss2", "panstarrs", "sdss9", "2mass", "allwise", "fermi", "erosita", "chandra", "xmm", "galex"])
export const ProjectionId = Schema.Literals(["AIT", "MOL", "TAN", "STG", "SIN", "ZEA", "MER"])
export const ImageryStatus = Schema.Literals(["loading", "ready", "unavailable"])
export const ImageryStatuses = Schema.Record(SurveyId, Schema.optionalKey(ImageryStatus))
export const SurveyHints = Schema.Record(SurveyId, Schema.optionalKey(Schema.Literals(["outside-coverage", "native-detail-limit"])))
export const LayerName = Schema.Literals(["stars", "constellations", "galaxies", "simbad", "grid"])
export const SkyLayers = Schema.Struct({
  stars: Schema.Boolean, constellations: Schema.Boolean, galaxies: Schema.Boolean, simbad: Schema.Boolean, grid: Schema.Boolean,
})
export const Opacity = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))
export const SurveyLayer = Schema.Struct({ id: SurveyId, enabled: Schema.Boolean, opacity: Opacity })
export const OverlayPreferences = Schema.Struct({
  surveys: Schema.Array(SurveyLayer), layers: SkyLayers, gridOpacity: Opacity, projection: ProjectionId,
})
export const surveySettingsKey = "astra-sky-v1"
export const lightStackLimit = 4
type Survey = typeof SurveyId.Type
type Layer = typeof SurveyLayer.Type

export function defaultSurvey(id: Survey): Layer {
  return { id, enabled: false, opacity: id === "dss2" && 1 || 0.55 }
}

export function completeSurveyOrder(layers: readonly Layer[]): readonly Layer[] {
  const missing = defaultSurveyOrder.filter(id => !layers.some(layer => layer.id === id))
  return [...layers, ...missing.map(defaultSurvey)]
}

export function editSurvey(layers: readonly Layer[], id: Survey, change: (layer: Layer) => Layer): readonly Layer[] {
  if (!layers.some(layer => layer.id === id)) return [...layers, change(defaultSurvey(id))]
  return layers.map(layer => {
    if (layer.id === id) return change(layer)
    return layer
  })
}

export const defaults: typeof OverlayPreferences.Type = {
  surveys: defaultSurveyOrder.map(id => {
    if (id === "dss2") return { id, enabled: true, opacity: 1 }
    if (id === "2mass") return { id, enabled: true, opacity: 0.2 }
    return defaultSurvey(id)
  }),
  layers: { stars: true, constellations: true, galaxies: false, simbad: false, grid: true },
  gridOpacity: 0.26,
  projection: "AIT",
}
export const noCatalogLayers = { ...defaults.layers, stars: false, constellations: false, galaxies: false, simbad: false }

export function decodePreferences(raw: string | null): typeof OverlayPreferences.Type {
  try {
    if (!raw) return defaults
    const result = Schema.decodeUnknownSync(OverlayPreferences)(JSON.parse(raw))
    if (new Set(result.surveys.map(layer => layer.id)).size !== result.surveys.length) return defaults
    return storagePreferences(result)
  } catch {
    return defaults
  }
}

export function storagePreferences(preferences: typeof OverlayPreferences.Type): typeof OverlayPreferences.Type {
  if (preferences.surveys.filter(layer => layer.enabled).length <= lightStackLimit) return preferences
  const surveys = preferences.surveys.map(layer => ({ ...layer, enabled: layer.id === "dss2" }))
  if (!surveys.some(layer => layer.id === "dss2")) surveys.unshift({ id: "dss2", enabled: true, opacity: 1 })
  return { ...preferences, surveys }
}

export function moveSurvey(layers: readonly Layer[], id: Survey, destination: number): readonly Layer[] {
  const from = layers.findIndex(layer => layer.id === id), layer = layers[from]
  if (!layer || destination === from || destination < 0 || destination >= layers.length) return layers
  const next = [...layers]
  next.splice(from, 1)
  next.splice(destination, 0, layer)
  return next
}

export function activeSurveys(layers: readonly Layer[], solo: Survey | null) {
  if (solo) return [{ id: solo, opacity: (layers.find(layer => layer.id === solo) ?? defaultSurvey(solo)).opacity }]
  return layers.filter(layer => layer.enabled)
}

const readSurvey = Schema.decodeUnknownOption(SurveyId)
export function bindSurveyReorder(root: HTMLElement, move: (id: Survey, index: number) => void) {
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  let drag: { id: Survey; pointer: number; grip: HTMLElement; row: HTMLElement; scroll: HTMLElement | null } | undefined
  let drop: HTMLElement | undefined
  let frame = 0, x = 0, y = 0
  const clearDrop = () => {
    drop?.removeAttribute("data-drop")
    drop = undefined
  }
  function updateDrop() {
    const next = document.elementFromPoint(x, y)?.closest("[data-survey-index]")
    if (next === drop) return
    clearDrop()
    if (next instanceof HTMLElement && next !== drag?.row) {
      drop = next
      drop.setAttribute("data-drop", "")
    }
  }
  function autoScroll() {
    frame = 0
    const scroll = drag?.scroll
    if (!scroll) return
    const { top, bottom, left, right } = scroll.getBoundingClientRect()
    const edge = 36
    if (x < left || x > right || y < top || y > bottom) return
    let rate = 0
    if (y < top + edge) rate = (y - top - edge) / 3
    if (y > bottom - edge) rate = (y - bottom + edge) / 3
    if (rate === 0) return
    const before = scroll.scrollTop
    scroll.scrollTop += rate
    if (scroll.scrollTop === before) return
    updateDrop()
    frame = requestAnimationFrame(autoScroll)
  }
  function finish(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return
    const { id, row } = drag
    drag = undefined
    cancelAnimationFrame(frame)
    frame = 0
    row.removeAttribute("data-dragging")
    const index = Number(drop?.dataset["surveyIndex"])
    clearDrop()
    if (event.type === "pointerup" && Number.isInteger(index)) move(id, index)
  }
  root.addEventListener("pointerdown", event => {
    if (drag || event.button !== 0 || !(event.target instanceof HTMLElement)) return
    const grip = event.target.closest("[data-survey-grip]")
    if (!(grip instanceof HTMLElement)) return
    const row = grip.closest("[data-survey-row]")
    const id = readSurvey(grip.dataset["surveyGrip"])
    if (!(row instanceof HTMLElement) || id._tag !== "Some") return
    let scroll = row.parentElement
    while (scroll && !/^(auto|scroll)$/.test(getComputedStyle(scroll).overflowY)) scroll = scroll.parentElement
    grip.setPointerCapture(event.pointerId)
    drag = { id: id.value, pointer: event.pointerId, grip, row, scroll }
    row.setAttribute("data-dragging", "")
    event.preventDefault()
  }, { signal })
  root.addEventListener("pointermove", event => {
    if (!drag || drag.pointer !== event.pointerId) return
    x = event.clientX
    y = event.clientY
    updateDrop()
    if (!frame) frame = requestAnimationFrame(autoScroll)
  }, { signal })
  root.addEventListener("pointerup", finish, { signal })
  root.addEventListener("pointercancel", finish, { signal })
  root.addEventListener("lostpointercapture", finish, { signal })
  return () => {
    lifecycle.abort()
    cancelAnimationFrame(frame)
    if (drag?.grip.hasPointerCapture(drag.pointer)) drag.grip.releasePointerCapture(drag.pointer)
    drag?.row.removeAttribute("data-dragging")
    clearDrop()
  }
}

export const projectionCopy = {
  AIT: "The default oval full-sky map.",
  MOL: "An equal-area oval for wide fields.",
  TAN: "A flat view for small telescope fields.",
  STG: "Preserves local shapes.",
  SIN: "Sky viewed as a globe.",
  ZEA: "Circular view centered on your field.",
  MER: "A rectangular view that stretches near the poles.",
} satisfies Record<typeof ProjectionId.Type, string>

import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Fiber, Layer, Option, Result, Schema, Stream } from "effect"
import { type Atlas, type SkyMotion, type SkyOcclusion } from "./atlas.js"
import { dailyRounds, formatDistance, galactic, landmarks, maxLog, minLog, score, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, decodeCatalog, type Observation, type Point } from "./catalog.js"
import { initialRange, lockedGuess, reviseRange } from "./lock.js"
import { bindMotionControls } from "./motion-controls.js"
import { mountOptics } from "./optics.js"
import { type mountSkyLabels } from "./sky-labels.js"
import { prefetchSurvey } from "./survey.js"
import "../vendor/eva-modern/primitives.css"
import "./style.css"

const Mode = Schema.Literals(["Observation", "Guess"])
const Difficulty = Schema.Literals(["Easy", "Medium", "Hard"])
const LayerName = Schema.Literals(["stars", "constellations", "galaxies"])
const SkyLayers = Schema.Struct({ stars: Schema.Boolean, constellations: Schema.Boolean, galaxies: Schema.Boolean })
const Tour = Schema.Literals([0, 1, 2, 3, 4, 5])
const Camera = Schema.Literals(["target", "guess", "field", "reset", "reveal", "north", "pinCenter"])
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, error: Schema.Number,
  direction: Schema.Number, distance: Schema.Number, guessLy: Schema.Number,
})
const Model = Schema.Struct({
  phase: Schema.Literals(["Loading", "Select", "Guessing", "Reveal", "Summary", "Error"]),
  mode: Mode, error: Schema.String, atlas: Schema.Boolean, atlasError: Schema.Boolean,
  rounds: Catalog, index: Schema.Number, results: Schema.Array(RoundResult), pin: Schema.Option(Coordinate),
  range: Schema.Struct({ log: Schema.Number, accepted: Schema.Boolean }),
  hint: Schema.Number, hintsOpen: Schema.Boolean, galactic: Schema.Boolean,
  started: Schema.Number, now: Schema.Number, tour: Tour,
  fitted: Schema.Boolean, science: Schema.Boolean,
  difficulty: Difficulty, layers: SkyLayers, layersOpen: Schema.Boolean, expanded: Schema.Boolean,
  photo: Schema.Literals(["Loading", "Ready", "Error"]), photoRequest: Schema.Number, photoAttempt: Schema.Number,
})
type Model = typeof Model.Type
type Step = Exclude<typeof Tour.Type, 0>
const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Catalog }, Failed: { error: Schema.String }, AtlasReady: {}, AtlasFailed: {}, Retry: {}, Done: {},
  Next: {}, Hint: {}, ToggleHints: {}, Submit: {}, Tick: {}, TourStart: {}, TourNext: {}, TourEnd: {},
  Difficulty: { difficulty: Difficulty }, Start: {}, Reselect: {}, Expand: {}, ToggleLayers: {},
  Layer: { layer: LayerName }, Photo: { request: Schema.Number, ready: Schema.Boolean }, RetryPhoto: {},
  Mode: { mode: Mode }, Swap: {}, Frame: {}, Pin: { point: Coordinate },
  Range: { value: Schema.Number }, SetRange: {},
  Zoom: { scale: Schema.Number }, Camera: { action: Camera },
  Fit: {}, Science: {},
})
type Message = typeof M.Type
const BASE = import.meta.env.BASE_URL
const day = new Date().toISOString().slice(0, 10)
const tourKey = "astra-tour-seen"
const number = new Intl.NumberFormat("en-US")
const zero = (n: number) => String(n).padStart(2, "0")
function yes(value: boolean): "true" | "false" {
  if (value) return "true"
  return "false"
}
function present(value: boolean) {
  if (value) return ""
  return undefined
}
const done = () => M.Done()
const clock = (n: number) => `${zero(Math.floor(n / 60))}:${zero(n % 60)}`
const displayDate = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
  .format(new Date(`${day}T00:00:00Z`)).toUpperCase()
const current = (m: Model) => m.rounds[m.index]
const total = (m: Model) => number.format(m.results.reduce((n, r) => n + r.direction + r.distance, 0))
const resetRound = { pin: Option.none<Point>(), range: initialRange, hint: 0, hintsOpen: false, fitted: false, science: false, started: 0, now: 0 }
const initialLayers = { stars: true, constellations: true, galaxies: false }
const noLayers = { stars: false, constellations: false, galaxies: false }
const events = new EventTarget()
const decodePoint = Schema.decodeUnknownOption(Coordinate)
const SkyFocus = Html.ref("sky", "div")
const OpticFocus = Html.ref("optic", "div")
const HintFocus = Html.ref("hint", "button")
const RangeFocus = Html.ref("range", "input")
const LockFocus = Html.ref("lock", "button")
const GuideFocus = Html.ref("guide", "button")
const GuideNext = Html.ref("guide-next", "button")
const RevealFocus = Html.ref("reveal", "h1")
const SummaryFocus = Html.ref("summary", "h1")
const SelectFocus = Html.ref("select", "h1")
let atlas: Atlas | undefined
let labels: ReturnType<typeof mountSkyLabels> | undefined
let labelLayout: ResizeObserver | undefined
let wantedLayers = noLayers
let controls: ReturnType<typeof bindMotionControls> | undefined
let optics: ReturnType<typeof mountOptics> | undefined
let useGalactic = false
let lastPoint: Point = [0, 0]
let lastRegion = "—"

function writeReading(id: string, value: string) {
  const output = document.getElementById(id)
  if (output && output.textContent !== value) output.textContent = value
}

function readout(point: Point, region: string) {
  lastPoint = point
  lastRegion = region
  let values = sexagesimal(point)
  if (useGalactic) {
    const [l, b] = galactic(point)
    values = [`${l.toFixed(3)}°`, `${b.toFixed(3)}°`]
  }
  // Pointer and orientation telemetry shouldn't re-render the flight controls.
  writeReading("coord-a", values[0])
  writeReading("coord-b", values[1])
  writeReading("coord-region", region)
}

function hasSeenTour() {
  try {
    return localStorage.getItem(tourKey) === "1"
  } catch {
    return false
  }
}

function frameSource(round: Observation, attempt = 0) {
  const source = `${BASE}${round.image}`
  if (attempt) return `${source}?retry=${attempt}`
  return source
}
function frameSet(round: Observation, attempt = 0) {
  const source = frameSource(round, attempt)
  return `${source.replace(".webp", "-960.webp")} ${round.compactWidth}w, ${source} ${round.imageWidth}w`
}

const load = Command.make("Load", {}, () => Effect.promise(async () => {
  try {
    const response = await fetch(`${BASE}rounds.json`)
    if (!response.ok) throw new Error(`Catalog request returned ${response.status}`)
    return M.Loaded({ rounds: dailyRounds(decodeCatalog(await response.json()), day) })
  } catch {
    return M.Failed({ error: "The observation catalog could not load. Reload to try again." })
  }
}))
async function prepareSky() {
  const [{ startAtlas, prepareAtlas }, { mountSkyLabels: mountLabels }] = await Promise.all([
    import("./atlas.js"), import("./sky-labels.js"),
  ])
  return { startAtlas, boundary: await prepareAtlas(), mountLabels }
}
let preparation: ReturnType<typeof prepareSky> | undefined
function warmSky() {
  prefetchSurvey()
  preparation ??= prepareSky().catch((error: unknown) => {
    preparation = undefined
    throw error
  })
  return preparation
}
const occlusionSelector = ".pip-hit, .pip-size, .pilot, .coordinate-ribbon, .flight-head > *, .utility > *, .field-label, .lock-console, .result-console, .science-drawer, .aim, .photo-status, .tour-tip"
function labelExclusions() {
  const host = document.getElementById("sky-labels")
  if (!host || !labels) return
  const bounds = host.getBoundingClientRect()
  const excluded = []
  for (const panel of document.querySelectorAll(occlusionSelector)) {
    const r = panel.getBoundingClientRect()
    if (r.width && r.height) excluded.push({ x: r.left - bounds.left, y: r.top - bounds.top, width: r.width, height: r.height })
  }
  labels.setExcludedRegions(excluded)
}
function watchLabelLayout() {
  labelLayout?.disconnect()
  for (const panel of document.querySelectorAll(`#sky-labels, ${occlusionSelector}`)) labelLayout?.observe(panel)
  labelExclusions()
}
const setLabels = Command.make("SetLabels", { args: { layers: SkyLayers } }, ({ layers }) => Effect.sync(() => {
  wantedLayers = layers
  labels?.setLayers(layers)
  requestAnimationFrame(watchLabelLayout)
  return M.Done()
}))
const boot = Command.make("Boot", { args: { round: Round, difficulty: Difficulty } }, ({ round, difficulty }) => Effect.promise(async () => {
  try {
    const host = document.getElementById("atlas")
    if (!host) return M.AtlasFailed()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const { startAtlas, boundary, mountLabels } = await warmSky()
    atlas = startAtlas(host, boundary, readout, point => events.dispatchEvent(new CustomEvent("pin", { detail: point })),
      degrees => writeReading("roll-reading", `${degrees.toFixed(0)}°`),
      ([width]) => writeReading("fov-reading", `${Number(width.toPrecision(3))}°`))
    atlas.round(round, { difficulty, day })
    const labelHost = document.getElementById("sky-labels")
    if (labelHost) {
      labels = mountLabels(labelHost, atlas)
      labels.setLayers(wantedLayers)
      labelLayout = new ResizeObserver(labelExclusions)
      watchLabelLayout()
    }
    return M.AtlasReady()
  } catch {
    labelLayout?.disconnect()
    labels?.destroy()
    labels = undefined
    atlas?.dispose()
    atlas = undefined
    return M.AtlasFailed()
  }
}))
const decodePhoto = Command.make("DecodePhoto", { args: { request: Schema.Number } }, ({ request }) => Effect.promise(async () => {
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  const image = document.getElementById("observation-image")
  if (!(image instanceof HTMLImageElement)) return M.Photo({ request, ready: false })
  try {
    await image.decode()
    return M.Photo({ request, ready: true })
  } catch {
    return M.Photo({ request, ready: false })
  }
}))
const fitOptics = Command.make("FitOptics", { args: { fit: Schema.Boolean, frame: Schema.optionalKey(Schema.String) } }, ({ fit, frame }) => Effect.promise(async () => {
  if (frame) {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    optics?.destroy()
    const port = document.getElementById("optics"), image = document.getElementById("observation-image")
    if (port && image instanceof HTMLImageElement) optics = mountOptics(port, image, frame)
  }
  optics?.fit(fit)
  return M.Done()
}))
const steer = Command.make("Steer", { args: {
  action: Camera,
} }, ({ action }) => Effect.promise(async () => {
  if (action === "north") atlas?.resetOrientation()
  else if (action === "reveal") {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const blocks: SkyOcclusion[] = []
    for (const panel of document.querySelectorAll(occlusionSelector)) {
      const r = panel.getBoundingClientRect()
      if (r.width && r.height) blocks.push([r.left - 16, r.top - 16, r.right + 16, r.bottom + 16])
    }
    atlas?.reveal(blocks)
  }
  else atlas?.[action]()
  return M.Done()
}))
const zoomOptics = Command.make("ZoomOptics", { args: { scale: Schema.Number } }, ({ scale }) => Effect.sync(() => {
  optics?.magnify(scale)
  return M.Done()
}))
const stopMotion = Command.make("StopMotion", {}, () => Effect.sync(() => {
  controls?.stop()
  optics?.stop()
  return M.Done()
}))
const warmCamera = Command.make("WarmCamera", {}, () => Effect.sync(() => {
  if (!atlas) void warmSky().catch(() => undefined)
  return M.Done()
}))
const syncAtlas = Command.make("SyncAtlas", { args: {
  round: Schema.optionalKey(Round), point: Schema.optionalKey(Coordinate), difficulty: Schema.optionalKey(Difficulty),
} }, ({ round, point, difficulty }) => Effect.sync(() => {
  if (round && difficulty) atlas?.round(round, { difficulty, day })
  if (point) atlas?.place(point)
  return M.Done()
}))
const updateFrame = Command.make("UpdateFrame", { args: { galactic: Schema.Boolean } }, ({ galactic }) => Effect.sync(() => {
  useGalactic = galactic
  readout(lastPoint, lastRegion)
  return M.Done()
}))
const refreshReadings = Command.make("RefreshReadings", {}, () => Effect.sync(() => {
  atlas?.refreshReadings()
  return M.Done()
}))
const saveTour = Command.make("SaveTour", {}, () => Effect.sync(() => {
  try {
    localStorage.setItem(tourKey, "1")
  } catch {
    // Storage is optional; the guide still closes.
  }
  return M.Done()
}))
const preload = Command.make("PreloadFrame", { args: { round: Round } }, ({ round }) => Effect.sync(() => {
  const image = new Image()
  image.fetchPriority = "low"
  image.sizes = "100vw"
  image.srcset = frameSet(round)
  return M.Done()
}))

const tourCopy = {
  1: ["Read the image", "Drag or pinch to inspect the telescope image. Use Fit to see the entire exposure."],
  2: ["Read the clues", "Open Hints for up to two clues, including the constellation."],
  3: ["Place a sky pin", "Drag to steer, pinch or scroll to zoom, and roll to align the field. Tap the sky or use Pin center to mark a position."],
  4: ["Confirm a range", "Choose an estimate, then select Set range. You can accept the starting estimate without moving the slider."],
  5: ["Lock both inputs", "Once the sky pin and range are set, lock coordinates to reveal the target and your score."],
}
const opposite = (mode: Model["mode"]) => {
  if (mode === "Guess") return "Observation"
  return "Guess"
}
const isFlight = (m: Model) => m.phase === "Guessing" || m.phase === "Reveal"
const visibleLayers = (m: Model) => {
  if (m.phase === "Guessing" && m.mode === "Guess") return m.layers
  return noLayers
}
const difficultyCopy = {
  Easy: ["Tight search region", "Start inside a small sky region. A marked outline gives you a place to look."],
  Medium: ["Wide search region", "Start with a wider outline and more sky to explore."],
  Hard: ["Entire sky", "Start all-sky without an outline. Use the image and its clues to find your bearings."],
}

const Game = Html.component({ name: "AstraGuessr", model: Model, message: M }).make({
  init: $ => $.set({
    ...resetRound, phase: "Loading", mode: "Observation", error: "", atlas: false, atlasError: false,
    rounds: [], index: 0, results: [], galactic: false, tour: 0, difficulty: "Medium",
    layers: initialLayers, layersOpen: false, expanded: false, photo: "Loading", photoRequest: 0, photoAttempt: 0,
  }).run(load.make()),
  update: {
    Loaded: ($, { rounds }) => {
      const round = rounds[0]
      if (!round) return $.evolve({ phase: "Error", error: "No telescope observations were available." })
      return $.evolve({ phase: "Select", rounds }).run(fitOptics.make({ fit: false, frame: round.id }),
        decodePhoto.make({ request: $.model.photoRequest }), HtmlCommand.focus(SelectFocus, done))
    },
    Difficulty: ($, { difficulty }) => {
      if ($.model.phase !== "Select") return $.model
      return $.evolve({ difficulty })
    },
    Start: $ => {
      const m = $.model, round = current(m), upcoming = m.rounds[1]
      if (m.phase !== "Select" || !round) return m
      let tour: typeof Tour.Type = 0
      if (!hasSeenTour()) tour = 1
      let started = 0
      if (m.photo === "Ready") started = Date.now()
      const update = $.evolve({ phase: "Guessing", started, now: started, tour })
      const commands = [
        HtmlCommand.focus(OpticFocus, done),
        m.atlas && syncAtlas.make({ round, difficulty: m.difficulty }) || boot.make({ round, difficulty: m.difficulty }),
      ]
      if (upcoming && started) commands.push(preload.make({ round: upcoming }))
      return update.run(...commands)
    },
    Reselect: $ => {
      const m = $.model
      const round = m.rounds[0]
      if (m.phase !== "Summary" || !round) return m
      const request = m.photoRequest + 1
      return $.evolve({
        ...resetRound, phase: "Select", mode: "Observation", results: [], index: 0, expanded: false,
        photo: "Loading", photoRequest: request, photoAttempt: 0,
      }).run(fitOptics.make({ fit: false, frame: round.id }), decodePhoto.make({ request }), HtmlCommand.focus(SelectFocus, done))
    },
    Photo: ($, { request, ready }) => {
      const m = $.model
      if (m.photoRequest !== request || m.photo !== "Loading") return m
      if (!ready) return $.evolve({ photo: "Error" })
      if (m.phase !== "Guessing") return $.evolve({ photo: "Ready" }).run(warmCamera.make())
      const start = Date.now(), upcoming = m.rounds[m.index + 1]
      const update = $.evolve({ photo: "Ready", started: start, now: start })
      if (upcoming) return update.run(preload.make({ round: upcoming }))
      return update
    },
    RetryPhoto: $ => {
      const m = $.model
      if (m.photo !== "Error") return m
      const request = m.photoRequest + 1
      return $.evolve({ photo: "Loading", photoRequest: request, photoAttempt: m.photoAttempt + 1 }).run(decodePhoto.make({ request }))
    },
    Failed: ($, { error }) => $.evolve({ phase: "Error", error }),
    AtlasReady: $ => $.evolve({ atlas: true, atlasError: false }),
    AtlasFailed: $ => $.evolve({ atlasError: true }),
    Retry: $ => {
      const round = current($.model)
      if ($.model.atlas || !$.model.atlasError || !round) return $.model
      return $.evolve({ atlasError: false }).run(boot.make({ round, difficulty: $.model.difficulty }))
    },
    Done: $ => $.model,
    Mode: ($, { mode }) => {
      if (!isFlight($.model) || mode === $.model.mode) return $.model
      const update = $.evolve({ mode, layersOpen: false })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Swap: $ => {
      if (!isFlight($.model)) return $.model
      const mode = opposite($.model.mode)
      const update = $.evolve({ mode, layersOpen: false })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Expand: $ => $.evolve({ expanded: !$.model.expanded }).run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    ToggleLayers: $ => $.evolve({ layersOpen: !$.model.layersOpen, hintsOpen: false })
      .run(setLabels.make({ layers: visibleLayers($.model) })),
    Layer: ($, { layer }) => {
      const layers = { ...$.model.layers, [layer]: !$.model.layers[layer] }
      return $.evolve({ layers }).run(setLabels.make({ layers: visibleLayers({ ...$.model, layers }) }))
    },
    Pin: ($, { point }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess") return m
      const command = syncAtlas.make({ point })
      if (m.tour === 3) return $.evolve({ pin: Option.some(point), tour: 4 }).run(command, HtmlCommand.focus(RangeFocus, done))
      return $.evolve({ pin: Option.some(point) }).run(command)
    },
    Range: ($, { value }) => {
      if ($.model.phase !== "Guessing") return $.model
      return $.evolve({ range: reviseRange($.model.range, value) })
    },
    SetRange: $ => {
      const m = $.model
      if (m.phase !== "Guessing") return m
      const range = { ...m.range, accepted: true }
      if (m.tour === 4) return $.evolve({ range, tour: 5 }).run(HtmlCommand.focus(LockFocus, done))
      return $.evolve({ range })
    },
    Frame: $ => {
      const galactic = !$.model.galactic
      return $.evolve({ galactic }).run(updateFrame.make({ galactic }))
    },
    Hint: $ => $.evolve({ hintsOpen: true, hint: Math.min($.model.hint + 1, 2) }).run(setLabels.make({ layers: visibleLayers($.model) })),
    ToggleHints: $ => $.evolve({ hintsOpen: !$.model.hintsOpen, layersOpen: false })
      .run(setLabels.make({ layers: visibleLayers($.model) })),
    Tick: $ => $.evolve({ now: Date.now() }),
    Zoom: ($, { scale }) => $.run(zoomOptics.make({ scale })),
    Camera: ($, { action }) => {
      if ($.model.mode !== "Guess" || !$.model.atlas) return $.model
      return $.run(steer.make({ action }))
    },
    Fit: $ => {
      const fitted = !$.model.fitted
      return $.evolve({ fitted }).run(fitOptics.make({ fit: fitted }))
    },
    Science: $ => $.evolve({ science: !$.model.science }),
    TourStart: $ => {
      if ($.model.phase !== "Guessing") return $.model
      return $.evolve({ mode: "Observation", tour: 1, hintsOpen: false, layersOpen: false })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(GuideNext, done))
    },
    TourNext: $ => {
      switch ($.model.tour) {
        case 1: return $.evolve({ tour: 2 }).run(HtmlCommand.focus(HintFocus, done))
        case 2: return $.evolve({ mode: "Guess", tour: 3, hintsOpen: false })
          .run(stopMotion.make(), setLabels.make({ layers: $.model.layers }), refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
        case 3: return $.evolve({ tour: 4 }).run(HtmlCommand.focus(RangeFocus, done))
        case 4: return $.evolve({ tour: 5 }).run(HtmlCommand.focus(LockFocus, done))
        default: return $.evolve({ tour: 0 }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
      }
    },
    TourEnd: $ => {
      if ($.model.tour === 0) return $.model
      return $.evolve({ tour: 0 }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
    },
    Submit: $ => {
      const m = $.model, round = current(m), guess = lockedGuess(m.pin, m.range)
      if (m.phase !== "Guessing" || !round || !m.atlas || !guess || m.photo !== "Ready") return m
      const result = { ...score(round, guess.pin, guess.lightYears), guessLy: guess.lightYears }
      return $.evolve({ phase: "Reveal", mode: "Guess", tour: 0, hintsOpen: false, layersOpen: false, results: [...m.results, result] })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), steer.make({ action: "reveal" }), saveTour.make(), HtmlCommand.focus(RevealFocus, done))
    },
    Next: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      const index = m.index + 1, round = m.rounds[index]
      if (!round) return $.evolve({ phase: "Summary", mode: "Observation", tour: 0, science: false })
        .run(stopMotion.make(), HtmlCommand.focus(SummaryFocus, done))
      const request = m.photoRequest + 1
      return $.evolve({ ...resetRound, phase: "Guessing", mode: "Observation", index, tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0 })
        .run(stopMotion.make(), syncAtlas.make({ round, difficulty: m.difficulty }), fitOptics.make({ fit: false, frame: round.id }),
          decodePhoto.make({ request }), HtmlCommand.focus(OpticFocus, done))
    },
  },
  subscriptions: ({ model }) => [
    Subscription.make("pin", Stream.fromEventListener(events, "pin").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodePoint(event.detail), () => "Invalid pin position")
        return Result.fail("Expected a pin position")
      }),
      Stream.map(point => M.Pin({ point })),
    )),
    Subscription.make("shortcuts", Stream.fromEventListener<KeyboardEvent>(window, "keydown").pipe(
      Stream.filter(event => {
        if (event.key === "Escape") return true
        const target = event.target
        if (target instanceof HTMLElement && target.closest("input, select, textarea, [contenteditable]")) return false
        return !event.repeat && !event.altKey && !event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "v"
      }),
      Stream.map(event => {
        if (event.key === "Escape") return M.TourEnd()
        return M.Swap()
      }),
    )),
    model.phase === "Guessing" && model.started > 0 && Subscription.make("clock", Stream.tick("1 second").pipe(Stream.map(() => M.Tick()))),
  ],
  view: (h, m) => {
    const round = current(m), result = m.results[m.index]
    const flight = isFlight(m), reveal = m.phase === "Reveal", guessing = m.phase === "Guessing"
    const observation = m.mode === "Observation", preview = opposite(m.mode)
    const pinSet = Option.isSome(m.pin), rangeSet = m.range.accepted
    const canLock = pinSet && rangeSet && m.atlas && m.photo === "Ready"
    const button = (label: string, message: Message, cls = "", variant = "secondary") => h.button
      .class(`eu-btn ${cls}`).attrs({ type: "button", "data-variant": variant }).on("click", message).children(label)
    const toggle = (label: string, selected: boolean, message: Message) => h.button.class("eu-toggle").attrs({
      type: "button", "aria-pressed": yes(selected),
    }).on("click", message).children(label)
    const tool = (symbol: string, label: string, message: Message) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label }).on("click", message).children(symbol)
    const hold = (symbol: string, label: string, motion: SkyMotion) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label, "data-sky-motion": motion, disabled: present(!m.atlas) }).children(symbol)
    const identity = () => h.img.class("identity-lockup").attrs({
      src: `${BASE}astraguessr-lockup.svg`, alt: "AstraGuessr", width: "1876", height: "280",
    })
    const badge = (label: string, set: boolean) => {
      let variant = "amber"
      if (set) variant = "mint"
      return h.span.class("eu-badge status-badge").attr("data-variant", variant).children(label)
    }
    const tip = (step: Step) => {
      if (m.tour !== step || !guessing) return null
      const [title, copy] = tourCopy[step]
      let next = "Next"
      if (step === 5) next = "Got it"
      return h.aside.class(`eu-tooltip tour-tip tour-${step}`).attrs({
        id: `guide-${step}`, "aria-label": `Flight guide, step ${step} of 5`, role: "region", "aria-live": "polite",
      }).children(
        h.span.class("tip-index").children(`FLIGHT GUIDE / ${zero(step)}`), h.strong.children(title), h.p.children(copy),
        h.div.class("tip-actions").children(
          button("Skip tour", M.TourEnd()),
          h.button.ref(GuideNext).class("eu-btn").attrs({ type: "button", "data-variant": "primary" }).on("click", M.TourNext()).children(next),
        ),
      )
    }

    let alt = "Unidentified telescope observation"
    if (round && (reveal || m.phase === "Summary")) alt = round.name
    let frameA = "RA", frameB = "DEC", frameLabel = "ICRS"
    if (m.galactic) { frameA = "L"; frameB = "B"; frameLabel = "GALACTIC" }
    let hintText = "Two clues are available for this observation."
    if (round && m.hint > 0) hintText = round.hint
    if (round && m.hint > 1) hintText = `${round.hint} Constellation: ${round.constellation}.`
    let pinText = "Tap the sky or pin the center"
    if (Option.isSome(m.pin)) pinText = sexagesimal(m.pin.value).join(" / ")
    let lockCopy = "Set a sky pin and range to lock"
    if (pinSet) lockCopy = "Confirm a range to lock"
    if (rangeSet) lockCopy = "Place a sky pin to lock"
    if (pinSet && rangeSet) lockCopy = "Waiting for the atlas"
    if (pinSet && rangeSet && m.photo !== "Ready") lockCopy = "Waiting for the observation image"
    if (canLock) lockCopy = "Both measurements ready"
    let next = "Next observation"
    if (m.index + 1 === m.rounds.length) next = "Flight report"
    let fitLabel = "Fit image"
    if (m.fitted) fitLabel = "Fill screen"
    let surveyLabel = "Starting atlas"
    if (m.atlasError) surveyLabel = "Atlas unavailable"
    let pipSize = "Expand preview", pipGlyph = "⛶"
    if (m.expanded) { pipSize = "Collapse preview"; pipGlyph = "⊟" }
    let sourceLabel = "Open image source in a new tab (may reveal the target)"
    if (reveal) sourceLabel = "Open image source in a new tab"
    let photoLabel = "Downloading and decoding exposure"
    if (m.photo === "Error") photoLabel = "Exposure could not load"
    let fieldScale = ""
    if (round) fieldScale = `${(round.fovDeg[0] * 60).toPrecision(3)}′ × ${(round.fovDeg[1] * 60).toPrecision(3)}′`
    let angle = ""
    if (result) angle = `${Number(result.angle.toPrecision(4))}°`
    let nextHint = "Read first hint"
    if (m.hint > 0) nextHint = "Read second hint"

    return h.main.class("eu-shell flight").attrs({
      "data-theme": "modern", "data-fui": "", "data-mode": m.mode, "data-phase": m.phase,
      "data-expanded": yes(m.expanded), "data-photo": m.photo,
    }).children(
      h.div.class("view optical").attr("data-primary", yes(observation)).children(
        h.div.ref(OpticFocus).class("optic-port").attrs({
          id: "optics", tabindex: observation && flight && "0" || "-1", role: "region",
          "aria-label": "Telescope image. Drag or use arrow keys to pan. Pinch, scroll or use plus and minus to zoom.",
          "aria-hidden": yes(!observation),
        }).children(round && h.img.class("optic-image").attrs({
          id: "observation-image", src: frameSource(round, m.photoAttempt), srcset: frameSet(round, m.photoAttempt),
          sizes: "100vw", alt, draggable: "false", fetchpriority: "high",
        })),
      ),
      h.div.class("view survey").attr("data-primary", yes(!observation)).children(
        h.div.ref(SkyFocus).class("atlas").attrs({
          id: "atlas", tabindex: !observation && flight && "0" || "-1", role: "region",
          "aria-label": "Sky atlas. Arrow keys steer, plus and minus zoom, Q and E roll, 0 resets north, Enter pins the center.",
          "aria-hidden": yes(observation),
          "aria-describedby": m.tour === 3 && "guide-3" || undefined,
        }),
        h.div.class("sky-labels").attrs({ id: "sky-labels", "aria-hidden": "true", hidden: present(observation || !guessing) }),
        flight && !m.atlas && h.div.class("atlas-signal").attr("role", "status").children(h.i, h.span.children(surveyLabel)),
      ),
      h.div.class("edge-shade").attr("aria-hidden", "true"),
      flight && h.div.class("sight-frame").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && h.header.class("flight-head").children(
        h.div.class("identity instrument").children(
          identity(),
        ),
        h.div.class("view-select instrument").children(
          h.div.class("eu-toggle-group").attrs({ role: "group", "aria-label": "View mode" }).children(
            toggle("Observation", observation, M.Mode({ mode: "Observation" })),
            toggle("Guess", !observation, M.Mode({ mode: "Guess" })),
          ),
          h.kbd.attr("title", "Swap view").children("V"),
        ),
        h.div.class("flight-data instrument").children(
          h.span.class("flight-date").children(`${displayDate} UTC`),
          h.span.class("flight-stat difficulty-stat").children(h.span.children("MODE"), h.strong.children(m.difficulty)),
          h.span.class("flight-stat").children(h.span.children("SCORE"), h.strong.children(total(m))),
          h.span.class("flight-stat elapsed").children(h.span.children("TIME"), h.strong.children(clock(Math.max(0, Math.floor((m.now - m.started) / 1000))))),
        ),
      ),
      flight && round && h.div.class("field-label").children(
        h.div.class("field-index").children(h.span.children("EXPOSURE"), h.strong.children(zero(m.index + 1)), h.small.children(`/${zero(m.rounds.length)}`)),
        h.div.class("exposure-steps").attr("aria-hidden", "true").children(...m.rounds.map((entry, i) =>
          h.i.attrs({ "data-exposure": entry.id, "data-current": yes(i === m.index), "data-complete": yes(i < m.results.length) }))),
      ),
      flight && h.button.class("pip-hit").attrs({ type: "button", "aria-label": `Switch to ${preview}` }).on("click", M.Swap())
        .children(h.span.class("pip-corner").attr("aria-hidden", "true"), h.span.class("pip-legend").children(
          h.i.attr("aria-hidden", "true"), preview, h.b.attr("aria-hidden", "true").children("↗"),
        )),
      flight && h.button.class("eu-btn tool pip-size").attrs({
        type: "button", title: pipSize, "aria-label": pipSize, "aria-pressed": yes(m.expanded),
      }).on("click", M.Expand()).children(pipGlyph),
      flight && observation && round && h.div.class("optics-caption").children(
        h.span.class("caption-rule").attr("aria-hidden", "true"),
        h.div.children(h.div.class("caption-channel").children(h.span.class("channel").children("OPTICAL FEED"),
          h.a.class("source-link").attrs({ href: round.source, target: "_blank", rel: "noopener noreferrer",
            title: sourceLabel, "aria-label": sourceLabel }).children("Source ↗"),
          !reveal && h.span.class("source-warning").children("May reveal target"),
        ), h.strong.children(round.telescope),
          h.span.class("optic-spec").children(`${round.instrument}  /  ${fieldScale}`)),
      ),
      flight && observation && h.div.class("optic-tools instrument").children(
        tool("−", "Zoom observation out", M.Zoom({ scale: 1.6 })),
        tool("+", "Zoom observation in", M.Zoom({ scale: 0.625 })),
        button(fitLabel, M.Fit(), "fit-control"),
        tip(1),
      ),
      flight && h.div.class("utility").children(
        guessing && !observation && h.button.class("eu-btn utility-button").attrs({
          type: "button", "aria-expanded": yes(m.layersOpen), "aria-controls": "layer-drawer",
        }).on("click", M.ToggleLayers()).children("Layers"),
        guessing && h.button.ref(HintFocus).class("eu-btn utility-button").attrs({
          type: "button", "aria-expanded": yes(m.hintsOpen), "aria-describedby": m.tour === 2 && "guide-2" || undefined,
        }).on("click", M.ToggleHints()).children("Hints", h.span.children(`${m.hint}/2`)),
        guessing && h.button.ref(GuideFocus).class("eu-btn utility-button").attr("type", "button").on("click", M.TourStart()).children("Guide"),
        guessing && tip(2),
        guessing && !observation && m.layersOpen && h.aside.class("drawer instrument layer-drawer").attrs({
          id: "layer-drawer", "aria-label": "Sky map layers",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Sky map layers"), tool("×", "Close sky map layers", M.ToggleLayers())),
          h.div.class("layer-switches").attrs({ role: "group", "aria-label": "Map legend and layers" }).children(
            ...LayerName.literals.map(layer => {
              const name = `${layer.charAt(0).toUpperCase()}${layer.slice(1)}`
              return h.button.class("eu-toggle layer-toggle").attrs({
                type: "button", "aria-pressed": yes(m.layers[layer]), "data-layer": layer,
              }).on("click", M.Layer({ layer })).children(h.i.attr("aria-hidden", "true"), name,
                h.span.attr("aria-hidden", "true").children(m.layers[layer] && "On" || "Off"))
            }),
          ),
          h.p.children("Labels change with zoom."),
          h.a.attrs({ href: `${BASE}sky-credits.txt`, target: "_blank", rel: "noopener noreferrer" }).children("Map data credits ↗"),
        ),
        m.hintsOpen && guessing && h.aside.class("drawer instrument hint-drawer").attr("aria-label", "Observation hints").children(
          h.div.class("drawer-title").children(h.strong.children("Observation hints"), tool("×", "Close hints", M.ToggleHints())),
          h.p.attr("aria-live", "polite").children(hintText),
          m.hint < 2 && button(nextHint, M.Hint()),
        ),
      ),
      flight && h.div.class("coordinate-ribbon instrument").attrs({ hidden: present(observation) }).children(
        button(frameLabel, M.Frame(), "frame-toggle"),
        h.div.children(h.span.children(frameA), h.output.attr("id", "coord-a")),
        h.div.children(h.span.children(frameB), h.output.attr("id", "coord-b")),
        h.div.class("coordinate-region").children(h.span.children("IAU"), h.output.attr("id", "coord-region")),
      ),
      flight && h.div.class("pilot instrument").attrs({ hidden: present(observation), role: "group", "aria-label": "Atlas camera controls" }).children(
        h.div.class("pilot-head").children(h.span.children("SKY CAMERA"), h.b.attr("aria-hidden", "true")),
        h.div.class("pilot-group").children(
          h.div.class("pilot-label").children(h.span.children("ROLL"), h.small.class("gesture-cue").children("Shift + drag"), h.output.attrs({ id: "roll-reading", "aria-label": "Camera roll" })),
          h.div.class("pilot-row").attrs({ role: "group", "aria-label": "Roll orientation" }).children(
            hold("↶", "Roll left (Q)", "roll-left"), tool("N", "Reset north (0)", M.Camera({ action: "north" })),
            hold("↷", "Roll right (E)", "roll-right")),
        ),
        !reveal && h.div.class("pilot-group pilot-pan").children(h.span.class("pilot-label").children("STEER"),
          h.div.class("pilot-row").attrs({ role: "group", "aria-label": "Pan and tilt" }).children(
            hold("←", "Pan left", "pan-left"), hold("↑", "Tilt up", "pan-up"),
            hold("↓", "Tilt down", "pan-down"), hold("→", "Pan right", "pan-right")),
        ),
        h.div.class("pilot-group").children(
          h.div.class("pilot-label").children(h.span.children("FOV WIDTH"), h.small.class("gesture-cue").children("Scroll"), h.output.attrs({ id: "fov-reading", "aria-label": "Horizontal field of view" })),
          h.div.class("pilot-row").attrs({ role: "group", "aria-label": "Zoom and reset sky" }).children(
            hold("−", "Zoom atlas out", "zoom-out"), hold("+", "Zoom atlas in", "zoom-in"),
            !reveal && button("Field", M.Camera({ action: "field" }), "field-control")
              .attr("title", "Match the observation field scale"),
            tool("⌂", "Reset entire sky", M.Camera({ action: "reset" }))),
        ),
        !reveal && tip(3),
      ),
      flight && !observation && !reveal && h.div.class("aim").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && !observation && m.atlasError && h.div.class("retry instrument").children(
        h.p.children("Sky navigation could not start. WebGL 2 is required."), button("Retry atlas", M.Retry()),
      ),
      (m.phase === "Select" || guessing) && m.photo !== "Ready" && h.div.class("photo-status instrument").children(
        h.span.attr("role", "status").children(photoLabel),
        m.photo === "Loading" && h.progress.attr("aria-label", "Exposure download and decode"),
        m.photo === "Error" && button("Retry exposure", M.RetryPhoto()),
      ),
      m.phase === "Select" && h.section.class("launch").attr("aria-labelledby", "launch-title").children(
        h.div.class("launch-inner").children(
          h.div.class("launch-kicker").children(`DAILY SKY SURVEY / ${displayDate} UTC`),
          h.h1.ref(SelectFocus).attrs({ id: "launch-title", tabindex: "-1" }).children(identity()),
          h.p.class("launch-intro").children("Five telescope exposures. Find each field in the sky and estimate its distance."),
          h.div.class("launch-options").attrs({ role: "group", "aria-label": "Search difficulty" }).children(
            h.span.class("channel").children("SELECT SEARCH REGION"),
            ...Difficulty.literals.map(difficulty => h.button.class("eu-toggle launch-option").attrs({
              type: "button", "aria-pressed": yes(m.difficulty === difficulty), "data-difficulty": difficulty,
            }).on("click", M.Difficulty({ difficulty })).children(
              h.i.attr("aria-hidden", "true"), h.strong.children(difficulty), h.span.children(difficultyCopy[difficulty][0]),
            )),
          ),
          h.p.class("launch-detail").children(difficultyCopy[m.difficulty][1], " You can navigate anywhere in every mode."),
          button(`Start ${m.difficulty} flight`, M.Start(), "launch-start", "primary"),
          h.p.class("launch-note").children("Same five daily exposures and scoring in every mode."),
        ),
      ),
      m.phase === "Loading" && h.div.class("system-message").attr("role", "status").children("Loading observation catalog…"),
      m.phase === "Error" && h.div.class("system-message").attr("role", "alert").children(m.error),
      guessing && !observation && h.section.class("lock-console instrument").attr("aria-labelledby", "lock-title").children(
        h.div.class("lock-heading").children(h.h1.attr("id", "lock-title").children("Lock Coordinates"), h.span.children(`0${Number(pinSet) + Number(rangeSet)} / 02`)),
        h.div.class("lock-stage").children(
          h.span.class("stage-id").children("01"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.strong.children("Sky pin"), badge(pinSet && "SET" || "REQUIRED", pinSet)),
            h.div.class("pin-entry").children(h.span.attr("id", "pin-status").children(pinText),
              button("Pin center", M.Camera({ action: "pinCenter" }), "pin-command"),
            ),
          ),
        ),
        h.div.class("lock-stage range-stage").children(
          h.span.class("stage-id").children("02"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.label.attr("for", "range").children("Range estimate"), badge(rangeSet && "SET" || "REQUIRED", rangeSet)),
            h.div.class("range-entry").children(h.output.attr("for", "range").children(formatDistance(10 ** m.range.log)),
              h.button.class("eu-btn range-set").attrs({ type: "button", "aria-pressed": yes(rangeSet), "data-variant": rangeSet && "nominal" || "secondary" })
                .on("click", M.SetRange()).children("Set range")),
            h.div.class("eu-slider").children(h.div.class("eu-slider-ctrl").children(
              h.div.class("eu-slider-track").attr("aria-hidden", "true").children(
                h.i.class("eu-slider-fill").attr("style", `width:${100 * (m.range.log - minLog) / (maxLog - minLog)}%`)),
              h.input.ref(RangeFocus).class("native-range").attrs({
                id: "range", type: "range", min: String(minLog), max: String(maxLog), step: "0.001",
                "aria-valuetext": formatDistance(10 ** m.range.log), "aria-describedby": m.tour === 4 && "guide-4" || undefined,
              }).value(String(m.range.log)).on("input", ({ value }) => M.Range({ value: Number(value) })),
            )),
            h.label.class("landmark-picker").children(h.span.children("Range landmarks"),
              h.select.attrs({ "aria-label": "Range landmarks" }).on("change", ({ value }) => M.Range({ value: Number.parseFloat(value) })).children(
                h.option.attrs({ value: "", disabled: "", selected: "" }).children("Jump to landmark…"),
                ...landmarks.map(([name, distance]) => h.option.attr("value", String(Math.log10(distance))).children(`${name} · ${formatDistance(distance)}`)),
              )),
            tip(4),
          ),
        ),
        h.div.class("lock-commit").children(h.span.attrs({ id: "lock-status", role: "status" }).children(lockCopy),
          h.button.ref(LockFocus).class("eu-btn commit").attrs({
            type: "button", "data-variant": "primary", "aria-disabled": yes(!canLock), "aria-describedby": "lock-status",
          }).on("click", M.Submit()).children("Lock Coordinates", h.span.attr("aria-hidden", "true").children("↳")),
          tip(5),
        ),
      ),
      reveal && round && result && h.section.class("result-console instrument").attr("aria-labelledby", "target-title").children(
        h.div.class("result-copy").children(
          h.span.class("channel").children("TARGET VERIFIED"),
          h.h1.ref(RevealFocus).attrs({ id: "target-title", tabindex: "-1" }).children(round.name),
          h.div.class("result-measures").children(
            h.div.children(h.span.children("ANGULAR MISS"), h.strong.children(angle)),
            h.div.children(h.span.children("ACTUAL RANGE"), h.strong.children(formatDistance(round.distanceLy))),
            h.div.children(h.span.children("ROUND SCORE"), h.strong.children(number.format(result.direction + result.distance))),
          ),
          h.p.class("result-breakdown").children(`Sky ${number.format(result.direction)} / 5,000 · Range ${number.format(result.distance)} / 5,000`),
          result.within && h.span.class("within").children("Inside the footprint"),
          !observation && h.div.class("comparison-controls").attr("aria-label", "Comparison viewpoints").children(
            button("Pair", M.Camera({ action: "reveal" }), "pair-action"),
            button("◇ Your Pin", M.Camera({ action: "guess" }), "pin-action"),
            button("⊙ Target", M.Camera({ action: "target" }), "target-action"),
          ),
          h.div.class("result-actions").children(button("Science & credits", M.Science(), "science-action"), button(next, M.Next(), "", "primary")),
        ),
      ),
      reveal && round && result && m.science && h.aside.class("drawer science-drawer instrument").attr("aria-label", "Science and credits").children(
        h.div.class("drawer-title").children(h.strong.children("Science & credits"), tool("×", "Close science and credits", M.Science())),
        h.p.children(round.explanation),
        h.p.children(`Estimated range ${formatDistance(result.guessLy)}. Actual range uncertainty ±${formatDistance(round.uncertaintyLy)}.`),
        h.p.children(`Filters: ${round.filters.join(" · ")}. Color: ${round.colors.join(" · ")}.`),
        h.p.children(`Pointing: ${round.astrometry}`),
        h.p.children(h.a.attrs({ href: round.distanceSource, target: "_blank", rel: "noreferrer" }).children("Distance citation"), ` · ${round.distanceCitation}`),
        h.p.children(h.a.attrs({ href: round.source, target: "_blank", rel: "noreferrer" }).children("Image source"), ` · ${round.credit} · ${round.license}`),
      ),
      m.phase === "Summary" && h.section.class("flight-report instrument").children(
        h.span.class("channel").children(`DAILY SURVEY / ${displayDate} UTC / ${m.difficulty.toUpperCase()}`),
        h.h1.ref(SummaryFocus).attr("tabindex", "-1").children("Flight complete"),
        h.div.class("report-score").children(total(m), h.span.children(" / 50,000 pts")),
        h.ol.children(...m.results.map((r, i) => h.li.children(h.span.children(zero(i + 1)),
          h.strong.children(m.rounds[i]?.name), h.output.children(number.format(r.direction + r.distance))))),
        h.p.children("The next survey opens at 00:00 UTC."),
        button("Choose difficulty", M.Reselect(), "reselect"),
      ),
      flight && h.a.class("survey-credit").attrs({
        href: "https://aladin.cds.unistra.fr/AladinLite/", target: "_blank", rel: "noreferrer",
      }).children("DSS2 · CDS ALADIN LITE"),
    )
  },
})

const app = document.getElementById("app")
if (!app) throw new Error("The application root is missing.")
controls = bindMotionControls(app, () => atlas)
const game = Layer.launch(BrowserHost.mount(Game, {}, app)).pipe(Effect.runFork)
window.addEventListener("pagehide", event => {
  controls?.stop()
  optics?.stop()
  if (event.persisted) return
  controls?.destroy()
  optics?.destroy()
  labelLayout?.disconnect()
  labels?.destroy()
  atlas?.dispose()
  Effect.runFork(Fiber.interrupt(game))
})

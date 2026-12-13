import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Option, Queue, Result, Schema, Stream } from "effect"
import { type Atlas, type SkyDetailStatus, type SkyMotion, type SkyOcclusion } from "./atlas.js"
import type { SimbadStatus } from "./simbad.js"
import { formatDistance, galactic, landmarks, maxLog, minLog, score, scoreDirection, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, type Observation, type Point } from "./catalog.js"
import { createFlight, listSources, normalizeSources, TelescopeSource, TelescopeSources } from "./flight.js"
import { skySurveys, type SkyImageryBackdropStatus } from "./imagery-layers.js"
import { bindJournalPreviews, journalCard } from "./journal-view.js"
import { JournalSkyPreviews, journalSkyPreviewWidthDeg } from "./journal-sky-previews.js"
import { reconstructSavedAttempt } from "./saved-attempt.js"
import { acceptRangeInput, initialRange, lockedGuess } from "./lock.js"
import { BrowserPreferences } from "./browser-preferences.js"
import { AudioBinding, ClueView, nextBrowserFrame, SkySession } from "./browser-services.js"
import { CatalogReader } from "./catalog-reader.js"
import type { MosaicBoard } from "./mosaic.js"
import { bindMotionControls } from "./motion-controls.js"
import { musicControl, MusicState } from "./music.js"
import { groupJournal, JournalEntry, JournalReveal, JournalSort, JournalThumbnail, journalThumbnail,
  ObservationJournal, ObservationJournalLive } from "./observation-journal.js"
import { opticZoomStep } from "./optics.js"
import { compareReveal, renderRangeDiagram } from "./range-diagram.js"
import { DifficultySchema as Difficulty, difficultyLabels, requiresDistance } from "./sky-difficulty.js"
import { formatSeparation, skyProjections } from "./sky-geometry.js"
import { type mountSkyLabels } from "./sky-labels.js"
import { activeSurveys, bindSurveyReorder, completeSurveyOrder, decodePreferences, defaults, editSurvey, ImageryStatuses, LayerName, lightStackLimit,
  moveSurvey, noCatalogLayers, Opacity, OverlayPreferences, projectionCopy, ProjectionId, SkyLayers, storagePreferences,
  SurveyHints, SurveyId, surveySettingsKey } from "./sky-preferences.js"
import { SurveyReader } from "./survey.js"
import { actionButton, controlGroup, pressedButton } from "./ui-controls.js"
import "../vendor/eva-modern/primitives.css"
import "./style.css"

const Mode = Schema.Literals(["Observation", "Guess"])
const Inspector = Schema.NullOr(Schema.Literals(["surveys", "overlays", "projection"]))
const BackdropStatus = Schema.Literals(["off", "loading", "ready", "unavailable"]) satisfies Schema.Codec<SkyImageryBackdropStatus>
const DetailStatus = Schema.Literals(["idle", "refining", "resolution-limit"]) satisfies Schema.Codec<SkyDetailStatus>
const CatalogStatus = Schema.Literals(["off", "zoom-in", "loading", "ready", "limited", "empty", "unavailable"]) satisfies Schema.Codec<SimbadStatus>
const Tour = Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8])
const Camera = Schema.Literals(["target", "guess", "field", "reset", "reveal", "north", "pinCenter"])
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, direction: Schema.Number,
  range: Schema.NullOr(Schema.Struct({ points: Schema.Number, guessLy: Schema.Number })),
})
const FlightStats = Schema.Struct({ count: Schema.Int, sum: Schema.Int, best: Schema.Int })
const HistoryRound = Schema.Struct({ name: Schema.String, index: Schema.Int, score: Schema.Int })
const JournalListing = Schema.Struct({
  entries: Schema.Array(JournalEntry), storage: Schema.Literals(["indexeddb", "memory"]),
  skipped: Schema.Int, sessionOnly: Schema.Int,
})
const noStats = { count: 0, sum: 0, best: 0 }
const Model = Schema.Struct({
  phase: Schema.Literals(["Loading", "Select", "Guessing", "Reveal", "Review", "Summary", "Error"]),
  mode: Mode, error: Schema.String, atlas: Schema.Boolean, atlasError: Schema.Boolean,
  catalog: Catalog, round: Schema.NullOr(Round), romanCrop: Schema.Boolean, index: Schema.Number,
  result: Schema.NullOr(RoundResult), stats: FlightStats, history: Schema.Array(HistoryRound), pin: Schema.Option(Coordinate),
  attemptId: Schema.String, journalThumb: Schema.NullOr(JournalThumbnail),
  journalOpen: Schema.Boolean, journalSort: JournalSort, journalGrouped: Schema.Boolean,
  journalReadId: Schema.Int, journalLoading: Schema.Boolean, journalWriteFailed: Schema.Boolean,
  journal: Schema.NullOr(JournalListing),
  reviewing: Schema.NullOr(JournalEntry), reviewOrigin: Schema.Literals(["Select", "Summary"]),
  journalReviewFailed: Schema.Boolean,
  sources: Schema.Array(TelescopeSource), availableSources: Schema.Array(TelescopeSource),
  range: Schema.Struct({ log: Schema.Number, accepted: Schema.Boolean }),
  missingGuess: Schema.Struct({ pin: Schema.Boolean, range: Schema.Boolean }),
  hint: Schema.Number, hintsOpen: Schema.Boolean, galactic: Schema.Boolean,
  started: Schema.Number, now: Schema.Number, tour: Tour,
  science: Schema.Boolean,
  difficulty: Difficulty, seed: Schema.String,
  overlays: OverlayPreferences, inspector: Inspector, expanded: Schema.Boolean,
  soloSurvey: Schema.NullOr(SurveyId), imageryStatuses: ImageryStatuses, surveyHints: SurveyHints, backdropStatus: BackdropStatus,
  surveyDetails: Schema.NullOr(SurveyId),
  photo: Schema.Literals(["Loading", "Ready", "Error"]), photoRequest: Schema.Number, photoAttempt: Schema.Number,
  music: MusicState,
  cameraOpen: Schema.Boolean, resultOpen: Schema.Boolean,
  detailStatus: DetailStatus, catalogStatus: CatalogStatus,
})
type Model = typeof Model.Type
type Step = Exclude<typeof Tour.Type, 0>
const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Catalog, seed: Schema.String }, Failed: { error: Schema.String }, AtlasReady: {}, AtlasFailed: {}, Retry: {}, Done: {},
  Next: {}, Finish: {}, Source: { source: TelescopeSource }, AllSources: {}, Hint: {}, ToggleHints: {}, Submit: {}, Tick: {}, TourStart: {}, TourEnd: {},
  TourStep: { direction: Schema.Literals(["previous", "next"]) },
  Difficulty: { difficulty: Difficulty }, Start: {}, Home: {}, Expand: {},
  Layer: { layer: LayerName }, Photo: { request: Schema.Number, ready: Schema.Boolean }, RetryPhoto: {},
  ToggleInspector: { inspector: Schema.Literals(["surveys", "overlays", "projection"]) }, DismissInspector: {}, ChooseProjection: { id: ProjectionId },
  ToggleSurvey: { id: SurveyId }, RetrySurvey: { id: SurveyId }, SoloSurvey: { id: SurveyId },
  ToggleSurveyDetails: { id: SurveyId },
  CompareSurveys: {}, MoveSurvey: { id: SurveyId, index: Schema.Int }, ResetOverlays: {}, ResetSurveys: {},
  SurveyOpacity: { id: SurveyId, value: Opacity }, GridOpacity: { value: Opacity },
  ImageryChanged: { statuses: ImageryStatuses }, BackdropChanged: { status: BackdropStatus }, Escape: {},
  SurveyHintsChanged: { hints: SurveyHints },
  Mode: { mode: Mode }, Swap: {}, Frame: {}, Pin: { point: Coordinate },
  Range: { value: Schema.Number }, SetRange: {},
  Zoom: { scale: Schema.Number }, Camera: { action: Camera },
  Fit: { fill: Schema.Boolean }, Science: {},
  MusicChanged: { state: MusicState },
  ToggleCamera: {}, ResultDetails: {}, DetailChanged: { status: DetailStatus }, CatalogChanged: { status: CatalogStatus },
  OpenJournal: {}, CloseJournal: {}, GroupJournal: {}, SortJournal: { sort: JournalSort },
  ReviewAttempt: { attemptId: Schema.String }, BackToJournal: {},
  JournalRead: { id: Schema.Int, listing: JournalListing }, JournalWrite: { saved: Schema.Boolean },
})
type Message = typeof M.Type
const BASE = import.meta.env.BASE_URL
const tourKey = "astra-tour-pip"
const sourcesKey = "astra-sources-v1"
const difficultyKey = "astra-difficulty-v2"
const legacyDifficultyKey = "astra-difficulty-v1"
const defaultDifficulty = "Guided"
const number = new Intl.NumberFormat("en-US")
const distanceNumber = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 })
function lightYears(ly: number) {
  if (ly >= 1e9) return `${distanceNumber.format(ly / 1e9)} billion light-years`
  if (ly >= 1e6) return `${distanceNumber.format(ly / 1e6)} million light-years`
  if (ly > 0 && ly < 0.001) return `${Number(ly.toPrecision(3)).toExponential()} light-years`
  if (ly === 1) return "1 light-year"
  return `${distanceNumber.format(ly)} light-years`
}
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
const newSeed = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, "0")).join("")
const current = (m: Model) => m.round
const readSources = Schema.decodeUnknownOption(TelescopeSources)
const selectedSources = (m: Model) => readSources(normalizeSources(m.sources))
const total = (m: Model) => number.format(m.stats.sum)
const noHistory = { result: null, stats: noStats, history: [] }
function recordResult(m: Model, round: Observation, index: number, result: typeof RoundResult.Type) {
  const points = result.direction + (result.range?.points ?? 0)
  return {
    result,
    stats: { count: m.stats.count + 1, sum: m.stats.sum + points, best: Math.max(m.stats.best, points) },
    history: [...m.history.slice(-19), { name: round.name, index, score: points }],
  }
}
function mountGame(app: HTMLElement, reader: CatalogReader["Service"], preferences: BrowserPreferences["Service"],
  sky: SkySession["Service"], clueView: ClueView["Service"], audio: AudioBinding["Service"],
  journal: ObservationJournal["Service"], previews: JournalSkyPreviews["Service"]) {
let boards: readonly MosaicBoard[] = []
let flightCache: { catalog: Model["catalog"]; key: string; flight: ReturnType<typeof createFlight> } | undefined
function observationAt(catalog: Model["catalog"], seed: string, sources: typeof TelescopeSources.Type, index: number) {
  const key = `${seed}/${sources.join(",")}`
  if (!flightCache || flightCache.catalog !== catalog || flightCache.key !== key) {
    flightCache = { catalog, key, flight: createFlight(catalog, boards, seed, sources) }
  }
  return Result.flatMap(flightCache.flight, flight => flight.round(index))
}
const resetRound = { pin: Option.none<Point>(), range: initialRange, result: null, hint: 0, hintsOpen: false, science: false,
  attemptId: "", journalThumb: null,
  missingGuess: { pin: false, range: false }, cameraOpen: false, resultOpen: false, inspector: null, surveyDetails: null, started: 0, now: 0 }
const noLayers = noCatalogLayers
const events = new EventTarget()
const decodePoint = Schema.decodeUnknownOption(Coordinate)
const decodeMusic = Schema.decodeUnknownOption(MusicState)
const decodeDetailStatus = Schema.decodeUnknownOption(DetailStatus)
const decodeCatalogStatus = Schema.decodeUnknownOption(CatalogStatus)
const decodeImageryStatuses = Schema.decodeUnknownOption(ImageryStatuses)
const decodeSurveyHints = Schema.decodeUnknownOption(SurveyHints)
const decodeBackdropStatus = Schema.decodeUnknownOption(BackdropStatus)
const SurveyMove = Schema.Struct({ id: SurveyId, index: Schema.Int })
const decodeSurveyMove = Schema.decodeUnknownOption(SurveyMove)
const SkyFocus = Html.ref("sky", "div")
const OpticFocus = Html.ref("optic", "div")
const HintFocus = Html.ref("hint", "button")
const RangeFocus = Html.ref("range", "input")
const PinCenterFocus = Html.ref("pin-center", "button")
const LockFocus = Html.ref("lock", "button")
const GuideFocus = Html.ref("guide", "button")
const PipFocus = Html.ref("pip", "button")
const GuideNext = Html.ref("guide-next", "button")
const GuidePrevious = Html.ref("guide-previous", "button")
const InspectorFocus = {
  surveys: Html.ref("surveys-toggle", "button"), overlays: Html.ref("overlays-toggle", "button"),
  projection: Html.ref("projection-toggle", "button"),
}
const RevealFocus = Html.ref("reveal", "h1")
const SummaryFocus = Html.ref("summary", "h1")
const SelectFocus = Html.ref("select", "h1")
const JournalFocus = Html.ref("journal", "h1")
const LaunchJournalFocus = Html.ref("launch-journal", "button")
const ReportJournalFocus = Html.ref("report-journal", "button")
let labels: ReturnType<typeof mountSkyLabels> | undefined
let labelLayout: ResizeObserver | undefined
let wantedLayers = noLayers
let wantedOverlays = defaults
let soloSurvey: typeof SurveyId.Type | null = null
let overlayFrame = 0, labelFrame = 0, preferenceTimer = 0
let controls: ReturnType<typeof bindMotionControls> | undefined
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
  return preferences.getItem(tourKey) === "1"
}
function savedSources(available: typeof TelescopeSources.Type) {
  try {
    const saved = Schema.decodeUnknownSync(TelescopeSources)(JSON.parse(preferences.getItem(sourcesKey) ?? "null"))
    const matching = available.filter(source => saved.includes(source))
    if (matching.length) return matching
  } catch {
    // Missing or invalid selection follows the available catalog.
  }
  return available
}
function savedDifficulty(): typeof Difficulty.Type {
  const decode = Schema.decodeUnknownOption(Difficulty)
  const saved = decode(preferences.getItem(difficultyKey))
  if (Option.isSome(saved)) return saved.value
  const legacy = decode(preferences.getItem(legacyDifficultyKey))
  if (Option.isSome(legacy) && legacy.value !== "Easy") return legacy.value
  return defaultDifficulty
}
const saveDifficulty = Command.make("SaveDifficulty", { args: { difficulty: Difficulty } },
  ({ difficulty }) => Effect.sync(() => {
    preferences.setItem(difficultyKey, difficulty)
    return M.Done()
  }))
const saveSources = Command.make("SaveSources", { args: { sources: Schema.Array(TelescopeSource), all: Schema.Boolean } },
  ({ sources, all }) => Effect.sync(() => {
    if (all) preferences.removeItem(sourcesKey)
    else if (sources.length) preferences.setItem(sourcesKey, JSON.stringify(sources))
    return M.Done()
  }))

const canAttemptLock = (m: Model) => m.phase === "Guessing" && m.mode === "Guess" &&
  m.atlas && m.photo === "Ready"

function frameSource(round: Observation, attempt = 0) {
  const source = `${BASE}${round.image}`
  if (attempt) return `${source}?retry=${attempt}`
  return source
}
function frameSet(round: Observation, attempt = 0) {
  const source = frameSource(round, attempt)
  return `${source.replace(".webp", "-960.webp")} ${round.compactWidth}w, ${source} ${round.imageWidth}w`
}

const load = Command.make("Load", {}, () => reader.load.pipe(
  Effect.map(({ observations, boards: mosaics }) => {
    boards = mosaics
    return M.Loaded({ rounds: observations, seed: newSeed() })
  }),
  Effect.catch(error => Effect.succeed(M.Failed({ error: error.message }))),
))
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
  sky.current()?.setSimbadVisible(layers.simbad)
  if (!labelFrame) labelFrame = requestAnimationFrame(() => {
    labelFrame = 0
    watchLabelLayout()
  })
  return M.Done()
}))
function applyOverlays(target: Atlas) {
  target.setImageryLayers(activeSurveys(wantedOverlays.surveys, soloSurvey))
  target.setGrid(wantedOverlays.layers.grid, wantedOverlays.gridOpacity)
  target.setProjection(wantedOverlays.projection)
}
const setOverlays = Command.make("SetOverlays", { args: { preferences: OverlayPreferences, solo: Schema.NullOr(SurveyId) } },
  ({ preferences, solo }) => Effect.sync(() => {
    if (wantedOverlays !== preferences) {
      wantedOverlays = preferences
      clearTimeout(preferenceTimer)
      preferenceTimer = window.setTimeout(storeOverlays, 140)
    }
    soloSurvey = solo
    if (!overlayFrame) overlayFrame = requestAnimationFrame(() => {
      overlayFrame = 0
      const atlas = sky.current()
      if (atlas) applyOverlays(atlas)
    })
    return M.Done()
  }))
const retrySurvey = Command.make("RetrySurvey", { args: { id: SurveyId } }, ({ id }) => Effect.sync(() => {
  sky.current()?.retryImageryLayer(id)
  return M.Done()
}))
function storeOverlays() {
  preferenceTimer = 0
  preferences.setItem(surveySettingsKey, JSON.stringify(storagePreferences(wantedOverlays)))
}
const boot = Command.make("Boot", { args: { round: Round, difficulty: Difficulty, seed: Schema.String } }, ({ round, difficulty, seed }) =>
  sky.mount(({ startAtlas, boundary, mountLabels }) => {
    const host = document.getElementById("atlas")
    if (!host) return Result.fail(new Error("Missing sky mount."))
    const atlas = startAtlas(host, boundary, readout, point => events.dispatchEvent(new CustomEvent("pin", { detail: point })),
      degrees => writeReading("roll-reading", `${degrees.toFixed(0)}°`),
      ([width]) => writeReading("fov-reading", `${Number(width.toPrecision(3))}°`))
    const stops: Array<() => void> = []
    function dispose() {
      controls?.stop()
      labelLayout?.disconnect()
      labelLayout = undefined
      labels?.destroy()
      labels = undefined
      for (const stop of stops) stop()
      atlas.dispose()
    }
    try {
      stops.push(atlas.subscribeDetailStatus(status => events.dispatchEvent(new CustomEvent("sky-detail", { detail: status }))))
      stops.push(atlas.subscribeSimbadStatus(status => events.dispatchEvent(new CustomEvent("simbad-status", { detail: status }))))
      stops.push(atlas.subscribeImageryLayersStatus(status => events.dispatchEvent(new CustomEvent("imagery-status", { detail: status }))))
      stops.push(atlas.subscribeImageryBackdropStatus(status => events.dispatchEvent(new CustomEvent("imagery-backdrop", { detail: status }))))
      stops.push(atlas.subscribeSurveyHints(hints => events.dispatchEvent(new CustomEvent("survey-hints", { detail: hints }))))
      applyOverlays(atlas)
      atlas.round(round, { difficulty, seed })
      atlas.setSimbadVisible(wantedLayers.simbad)
      const labelHost = document.getElementById("sky-labels")
      if (labelHost) {
        labels = mountLabels(labelHost, atlas)
        labels.setLayers(wantedLayers)
        labelLayout = new ResizeObserver(labelExclusions)
        watchLabelLayout()
      }
      return Result.succeed({ atlas, dispose })
    } catch (error) {
      dispose()
      return Result.fail(error)
    }
  }).pipe(
    Effect.map(ready => ready && M.AtlasReady() || M.Done()),
    Effect.catch(() => Effect.succeed(M.AtlasFailed())),
  ))
const decodePhoto = Command.make("DecodePhoto", { args: {
  request: Schema.Number, catalog: Catalog, seed: Schema.String, sources: TelescopeSources, index: Schema.Number, retry: Schema.Number,
} }, ({ request, catalog, seed, sources, index, retry }) =>
  clueView.show(request, () => observationAt(catalog, seed, sources, index), retry).pipe(
    Effect.map(ready => ready && M.Photo({ request, ready }) || M.Done()),
    Effect.catch(() => Effect.succeed(M.Photo({ request, ready: false }))),
  ))
const discardPhoto = Command.make("DiscardPhoto", {}, () => Effect.sync(() => {
  clueView.discard()
  return M.Done()
}))
const decodeReviewPhoto = Command.make("DecodeReviewPhoto", { args: {
  request: Schema.Number, entry: JournalEntry, catalog: Catalog, retry: Schema.Number,
} }, ({ request, entry, catalog, retry }) => {
  const saved = reconstructSavedAttempt(entry, catalog, boards)
  if (saved.status !== "ready") return Effect.succeed(M.Photo({ request, ready: false }))
  return clueView.show(request, () => Result.succeed(saved.round), retry).pipe(
    Effect.map(ready => ready && M.Photo({ request, ready }) || M.Done()),
    Effect.catch(() => Effect.succeed(M.Photo({ request, ready: false }))),
  )
})
let journalPosition = 0
const restoreJournal = Command.make("RestoreJournal", { args: { attemptId: Schema.String } }, ({ attemptId }) =>
  Effect.gen(function*() {
    yield* nextBrowserFrame
    const page = document.querySelector(".journal-page")
    if (!(page instanceof HTMLElement) || page.hidden) return M.Done()
    const button = Array.from(page.querySelectorAll("button[data-attempt-id]"))
      .find(item => item instanceof HTMLButtonElement && item.dataset["attemptId"] === attemptId)
    if (button instanceof HTMLButtonElement) button.focus({ preventScroll: true })
    page.scrollTop = journalPosition
    return M.Done()
  }))
const photoArgs = (m: Model, sources: typeof TelescopeSources.Type, request: number, index = m.index, retry = 0) =>
  ({ request, catalog: m.catalog, seed: m.seed, sources, index, retry })
const fitOptics = Command.make("FitOptics", { args: { fill: Schema.Boolean } }, ({ fill }) => Effect.sync(() => {
  clueView.fit(fill)
  return M.Done()
}))
const steer = Command.make("Steer", { args: {
  action: Camera, savedAttempt: Schema.optional(Schema.String),
} }, ({ action, savedAttempt }) => Effect.gen(function*() {
  const atlas = sky.current()
  if (action === "north") atlas?.resetOrientation()
  else if (action === "reveal") {
    yield* nextBrowserFrame
    const blocks: SkyOcclusion[] = []
    for (const panel of document.querySelectorAll(occlusionSelector)) {
      const r = panel.getBoundingClientRect()
      if (r.width && r.height) blocks.push([r.left - 16, r.top - 16, r.right + 16, r.bottom + 16])
    }
    const view = app.querySelector("main")
    if (savedAttempt && view?.dataset["attemptId"] !== savedAttempt) return M.Done()
    if (atlas === sky.current()) atlas?.reveal(blocks, Boolean(savedAttempt))
  }
  else atlas?.[action]()
  return M.Done()
}))
const zoomOptics = Command.make("ZoomOptics", { args: { scale: Schema.Number } }, ({ scale }) => Effect.sync(() => {
  clueView.magnify(scale)
  return M.Done()
}))
const stopMotion = Command.make("StopMotion", {}, () => Effect.sync(() => {
  controls?.stop()
  clueView.stop()
  return M.Done()
}))
const warmCamera = Command.make("WarmCamera", {}, () => sky.warm.pipe(Effect.ignore, Effect.as(M.Done())))
const syncAtlas = Command.make("SyncAtlas", { args: {
  round: Schema.optionalKey(Round), point: Schema.optionalKey(Coordinate), difficulty: Schema.optionalKey(Difficulty), seed: Schema.optionalKey(Schema.String),
} }, ({ round, point, difficulty, seed }) => Effect.sync(() => {
  const atlas = sky.current()
  if (round && difficulty && seed) atlas?.round(round, { difficulty, seed })
  if (point) atlas?.place(point)
  return M.Done()
}))
const updateFrame = Command.make("UpdateFrame", { args: { galactic: Schema.Boolean } }, ({ galactic }) => Effect.sync(() => {
  useGalactic = galactic
  readout(lastPoint, lastRegion)
  return M.Done()
}))
const refreshReadings = Command.make("RefreshReadings", {}, () => Effect.sync(() => {
  sky.current()?.refreshReadings()
  return M.Done()
}))
const saveTour = Command.make("SaveTour", {}, () => Effect.sync(() => {
  preferences.setItem(tourKey, "1")
  return M.Done()
}))
const tourCopy = {
  1: ["Tap Guess to place your pin", "Open the sky map using this preview."],
  2: ["Read the clues", "Open Hints for up to two clues, including the constellation."],
  3: ["Place a sky pin", "Drag to steer, pinch or scroll to zoom, and roll to align the field. Tap the sky or use Pin center to mark a position."],
  4: ["Explore projection", "Try another projection to see the sky drawn differently. Your pin stays put."],
  5: ["Explore overlays", "Try the Coordinate grid switch. Markings sit above the imagery."],
  6: ["Explore surveys", "Try a survey switch or its Opacity slider. Fainter layers let imagery underneath show through."],
  7: ["Estimate distance from Earth", "Move the slider to set your estimate, or select Use preview to keep the starting distance."],
  8: ["Lock both inputs", "Lock Coordinates needs your sky pin and a confirmed distance. If either is missing, it will point you to the control."],
}
const tourLast = 8
const tourInspectors: Partial<Record<Step, typeof Inspector.Type>> = { 4: "projection", 5: "overlays", 6: "surveys" }
const opposite = (mode: Model["mode"]) => {
  if (mode === "Guess") return "Observation"
  return "Guess"
}
const isFlight = (m: Model) => m.phase === "Guessing" || m.phase === "Reveal" || m.phase === "Review"
const visibleLayers = (m: Model) => {
  if ((m.phase === "Guessing" || m.phase === "Review") && m.mode === "Guess") return m.overlays.layers
  return noLayers
}
const difficultyCopy = {
  Guided: "Small search guide",
  Easy: "Tight search guide",
  Medium: "Wider search guide",
  Hard: "Broad search guide",
  Hardcore: "No search guide",
}
const catalogCopy = {
  off: "",
  "zoom-in": "Zoom in to see SIMBAD objects.",
  loading: "Looking up SIMBAD objects…",
  ready: "",
  limited: "Showing a limited set of SIMBAD objects.",
  empty: "No SIMBAD objects in this field.",
  unavailable: "SIMBAD is unavailable right now.",
} satisfies Record<SimbadStatus, string>
const imageryCopy = {
  loading: "Connecting…",
  ready: "Configured",
  unavailable: "Unavailable",
}
const overlayNames = { stars: "Stars", constellations: "Constellations", galaxies: "Galaxies", simbad: "SIMBAD", grid: "Coordinate grid" }
function opacityValue(value: string) {
  if (value.trim()) return Math.max(0, Math.min(1, Number(value) / 100 || 0))
  return 0
}

const decodeJournalSort = Schema.decodeUnknownOption(JournalSort)
const decodeJournalTelescope = Schema.decodeUnknownOption(TelescopeSource)
const sortLabels = { newest: "Newest first", oldest: "Oldest first", "best-sky": "Best sky accuracy", "worst-sky": "Worst sky accuracy" }
const makeGame = (journal: ObservationJournal["Service"]) => {
  const readJournal = Command.make("ReadJournal", { args: { id: Schema.Int, sort: JournalSort } }, ({ id, sort }) =>
    journal.list(sort).pipe(Effect.map(listing => M.JournalRead({ id, listing }))))
  const writeJournal = Command.make("WriteJournal", { args: { reveal: JournalReveal } }, ({ reveal }) =>
    journal.record(reveal).pipe(Effect.match({
      onFailure: () => M.JournalWrite({ saved: false }),
      onSuccess: () => M.JournalWrite({ saved: true }),
    })))
  return Html.component({ name: "AstraGuessr", model: Model, message: M }).make({
  init: $ => {
    wantedOverlays = decodePreferences(preferences.getItem(surveySettingsKey))
    const difficulty = savedDifficulty()
    return $.set({
    ...resetRound, phase: "Loading", mode: "Observation", error: "", atlas: false, atlasError: false,
    ...noHistory, catalog: [], round: null, romanCrop: false, index: 0, galactic: false, tour: 0, difficulty, seed: "",
    sources: [], availableSources: [],
    overlays: wantedOverlays,
    soloSurvey: null, imageryStatuses: {}, surveyHints: {}, backdropStatus: "off", expanded: false, photo: "Loading", photoRequest: 0, photoAttempt: 0,
    detailStatus: "idle", catalogStatus: "off",
    journalOpen: false, journalSort: "newest", journalGrouped: false, journalReadId: 0,
    journalLoading: false, journalWriteFailed: false, journal: null,
    reviewing: null, reviewOrigin: "Select", journalReviewFailed: false,
    music: "Off",
    }).run(load.make())
  },
  update: {
    Loaded: ($, { rounds, seed }) => {
      const sources = listSources(rounds, boards)
      if (!sources.length) return $.evolve({ phase: "Error", error: "No telescope observations were available." })
      return $.evolve({ phase: "Select", catalog: rounds, seed, sources: savedSources(sources), availableSources: sources })
        .run(warmCamera.make(), HtmlCommand.focus(SelectFocus, done))
    },
    Difficulty: ($, { difficulty }) => {
      if ($.model.phase !== "Select") return $.model
      return $.evolve({ difficulty }).run(saveDifficulty.make({ difficulty }))
    },
    Source: ($, { source }) => {
      const m = $.model
      if (m.phase !== "Select" || !m.availableSources.includes(source)) return m
      const included = m.sources.includes(source)
      const sources = m.availableSources.filter(entry => (entry !== source && m.sources.includes(entry)) || entry === source && !included)
      return $.evolve({ sources }).run(saveSources.make({ sources, all: sources.length === m.availableSources.length }))
    },
    AllSources: $ => {
      const m = $.model
      if (m.phase !== "Select") return m
      return $.evolve({ sources: m.availableSources }).run(saveSources.make({ sources: m.availableSources, all: true }))
    },
    Start: $ => {
      const m = $.model, sources = selectedSources(m)
      if (m.phase !== "Select" || Option.isNone(sources)) return m
      const selected = observationAt(m.catalog, m.seed, sources.value, 0)
      if (Result.isFailure(selected)) return $.evolve({ phase: "Error", error: selected.failure.message })
      const entry = selected.success
      const round = entry.observation, request = m.photoRequest + 1
      let tour: typeof Tour.Type = 0
      if (!hasSeenTour()) tour = 1
      const update = $.evolve({ phase: "Guessing", round, romanCrop: entry.kind === "mosaic", tour,
        attemptId: crypto.randomUUID(), journalThumb: journalThumbnail(entry),
        photo: "Loading", photoRequest: request, photoAttempt: 0 })
      const roundArgs = { round, difficulty: m.difficulty, seed: m.seed }
      const commands = [m.atlas && syncAtlas.make(roundArgs) || boot.make(roundArgs), decodePhoto.make(photoArgs(m, sources.value, request, 0))]
      if (tour === 1) return update.run(...commands, HtmlCommand.focus(PipFocus, done))
      return update.run(...commands, HtmlCommand.focus(OpticFocus, done))
    },
    Home: $ => {
      const m = $.model
      if (m.journalOpen && m.phase === "Select") {
        return $.evolve({ journalOpen: false }).run(HtmlCommand.focus(SelectFocus, done))
      }
      if (!isFlight(m) && m.phase !== "Summary") return m
      return $.evolve({
        ...resetRound, ...noHistory, phase: "Select", mode: "Observation", index: 0, expanded: false, round: null, romanCrop: false, seed: newSeed(),
        tour: 0, photo: "Loading", photoAttempt: 0, photoRequest: m.photoRequest + 1, journalOpen: false, reviewing: null,
      }).run(stopMotion.make(), setLabels.make({ layers: noLayers }), discardPhoto.make(), HtmlCommand.focus(SelectFocus, done))
    },
    OpenJournal: $ => {
      const m = $.model
      if (m.journalOpen || (m.phase !== "Select" && m.phase !== "Summary")) return m
      const id = m.journalReadId + 1
      return $.evolve({ journalOpen: true, journalLoading: true, journalReadId: id, journalReviewFailed: false })
        .run(readJournal.make({ id, sort: m.journalSort }), HtmlCommand.focus(JournalFocus, done))
    },
    CloseJournal: $ => {
      const m = $.model
      if (!m.journalOpen) return m
      let focus = LaunchJournalFocus
      if (m.phase === "Summary") focus = ReportJournalFocus
      return $.evolve({ journalOpen: false }).run(HtmlCommand.focus(focus, done))
    },
    ReviewAttempt: ($, { attemptId }) => {
      const m = $.model
      if (!m.journalOpen || (m.phase !== "Select" && m.phase !== "Summary")) return m
      const entry = m.journal?.entries.find(item => item.attemptId === attemptId)
      if (!entry) return m
      const saved = reconstructSavedAttempt(entry, m.catalog, boards)
      if (saved.status !== "ready") return $.evolve({ journalReviewFailed: true })
      const page = document.querySelector(".journal-page")
      journalPosition = page?.scrollTop ?? 0
      const request = m.photoRequest + 1
      const round = { ...saved.round.observation, center: entry.target.point,
        distanceLy: entry.version === 1 && entry.target.distanceLy || saved.round.observation.distanceLy }
      const bound = { round, difficulty: entry.difficulty, seed: entry.attemptId }
      const result = { angle: entry.angleDeg, within: false, direction: entry.score.direction,
        range: entry.version === 1 && { points: entry.score.distance, guessLy: entry.guess.distanceLy } || null }
      const update = $.evolve({ ...resetRound, phase: "Review", mode: "Guess", reviewing: entry, reviewOrigin: m.phase,
        round, result, pin: Option.some(entry.guess.point), romanCrop: saved.round.kind === "mosaic",
        expanded: false, tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0, journalReviewFailed: false })
      return update.run(stopMotion.make(), setLabels.make({ layers: m.overlays.layers }),
        m.atlas && syncAtlas.make({ ...bound, point: entry.guess.point }) || boot.make(bound),
        decodeReviewPhoto.make({ request, entry, catalog: m.catalog, retry: 0 }), HtmlCommand.focus(RevealFocus, done),
        ...(m.atlas && [steer.make({ action: "reveal", savedAttempt: entry.attemptId })] || []))
    },
    BackToJournal: $ => {
      const m = $.model
      if (!m.reviewing || m.phase !== "Review") return m
      return $.evolve({ ...resetRound, phase: m.reviewOrigin, mode: "Observation", reviewing: null,
        round: null, romanCrop: false, expanded: false, photoRequest: m.photoRequest + 1 })
        .run(stopMotion.make(), discardPhoto.make(), setLabels.make({ layers: noLayers }),
          restoreJournal.make({ attemptId: m.reviewing.attemptId }))
    },
    GroupJournal: $ => $.evolve({ journalGrouped: !$.model.journalGrouped }),
    SortJournal: ($, { sort }) => {
      const m = $.model
      if (!m.journalOpen || sort === m.journalSort) return m
      const id = m.journalReadId + 1
      return $.evolve({ journalSort: sort, journalLoading: true, journalReadId: id }).run(readJournal.make({ id, sort }))
    },
    JournalRead: ($, { id, listing }) => {
      if (!$.model.journalOpen || $.model.journalReadId !== id) return $.model
      return $.evolve({ journal: listing, journalLoading: false })
    },
    JournalWrite: ($, { saved }) => {
      const m = $.model
      if (!saved) return $.evolve({ journalWriteFailed: true })
      if (!m.journalOpen) return m
      const id = m.journalReadId + 1
      return $.evolve({ journalReadId: id }).run(readJournal.make({ id, sort: m.journalSort }))
    },
    Photo: ($, { request, ready }) => {
      const m = $.model
      if (m.photoRequest !== request || m.photo !== "Loading") return m
      if (!ready) return $.evolve({ photo: "Error" })
      if (m.phase !== "Guessing") return $.evolve({ photo: "Ready" })
      const start = Date.now()
      return $.evolve({ photo: "Ready", started: start, now: start })
    },
    RetryPhoto: $ => {
      const m = $.model
      const retry = m.photoAttempt + 1
      if (m.reviewing && m.photo === "Error") {
        const request = m.photoRequest + 1
        return $.evolve({ photo: "Loading", photoRequest: request, photoAttempt: retry })
          .run(decodeReviewPhoto.make({ request, entry: m.reviewing, catalog: m.catalog, retry }))
      }
      const sources = selectedSources(m)
      if (m.photo !== "Error" || Option.isNone(sources)) return m
      const request = m.photoRequest + 1
      return $.evolve({ photo: "Loading", photoRequest: request, photoAttempt: retry })
        .run(decodePhoto.make(photoArgs(m, sources.value, request, m.index, retry)))
    },
    Failed: ($, { error }) => $.evolve({ phase: "Error", error }),
    AtlasReady: $ => {
      const m = $.model
      const update = $.evolve({ atlas: true, atlasError: false })
      if (m.phase !== "Reveal" && m.phase !== "Review") return update
      const reveal = steer.make({ action: "reveal", savedAttempt: m.reviewing?.attemptId })
      if (Option.isSome(m.pin)) return update.run(syncAtlas.make({ point: m.pin.value }), reveal)
      return update.run(steer.make({ action: "reveal" }))
    },
    AtlasFailed: $ => $.evolve({ atlasError: true, detailStatus: "idle", catalogStatus: "off" }),
    Retry: $ => {
      const round = current($.model)
      if ($.model.atlas || !$.model.atlasError || !round) return $.model
      return $.evolve({ atlasError: false }).run(boot.make({
        round, difficulty: $.model.reviewing?.difficulty ?? $.model.difficulty, seed: $.model.reviewing?.attemptId ?? $.model.seed,
      }))
    },
    Done: $ => $.model,
    MusicChanged: ($, { state }) => $.evolve({ music: state }),
    DetailChanged: ($, { status }) => $.evolve({ detailStatus: status }),
    CatalogChanged: ($, { status }) => $.evolve({ catalogStatus: status }),
    ToggleCamera: $ => $.evolve({ cameraOpen: !$.model.cameraOpen, hintsOpen: false, inspector: null })
      .run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    ResultDetails: $ => {
      const m = $.model
      if (m.phase !== "Reveal" && m.phase !== "Review") return m
      const update = $.evolve({ resultOpen: !m.resultOpen, cameraOpen: false, science: false })
      if (m.resultOpen && m.mode === "Guess" && !m.reviewing) return update.run(steer.make({ action: "reveal" }))
      return update
    },
    Mode: ($, { mode }) => {
      if (!isFlight($.model) || mode === $.model.mode) return $.model
      const update = $.evolve({ mode, inspector: null })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess" && $.model.tour === 1) return $.evolve({ mode, inspector: null, tour: 2 })
        .run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(HintFocus, done))
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Swap: $ => {
      if (!isFlight($.model)) return $.model
      const mode = opposite($.model.mode)
      const update = $.evolve({ mode, inspector: null })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess" && $.model.tour === 1) return $.evolve({ mode, inspector: null, tour: 2 })
        .run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(HintFocus, done))
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Expand: $ => $.evolve({ expanded: !$.model.expanded }).run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    ToggleInspector: ($, { inspector }) => $.evolve({
      inspector: $.model.inspector !== inspector && inspector || null, cameraOpen: false, hintsOpen: false, surveyDetails: null,
    })
      .run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    DismissInspector: $ => {
      const m = $.model
      if (!m.inspector) return m
      return $.evolve({ inspector: null, surveyDetails: null }).run(HtmlCommand.focus(InspectorFocus[m.inspector], done))
    },
    ChooseProjection: ($, { id }) => {
      const m = $.model
      const overlays = { ...m.overlays, projection: id }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }))
    },
    ToggleSurvey: ($, { id }) => {
      const m = $.model
      const surveys = editSurvey(completeSurveyOrder(m.overlays.surveys), id, layer => ({ ...layer, enabled: !layer.enabled }))
      const overlays = { ...m.overlays, surveys }
      return $.evolve({ overlays, soloSurvey: null }).run(setOverlays.make({ preferences: overlays, solo: null }))
    },
    ToggleSurveyDetails: ($, { id }) => $.evolve({ surveyDetails: $.model.surveyDetails !== id && id || null }),
    RetrySurvey: ($, { id }) => {
      const m = $.model
      if (m.imageryStatuses[id] !== "unavailable" && !(id === "dss2" && m.backdropStatus === "unavailable")) return m
      return $.run(retrySurvey.make({ id }))
    },
    SoloSurvey: ($, { id }) => {
      const m = $.model
      const solo = m.soloSurvey !== id && id || null
      return $.evolve({ soloSurvey: solo }).run(setOverlays.make({ preferences: m.overlays, solo }))
    },
    CompareSurveys: $ => $.evolve({ soloSurvey: null }).run(setOverlays.make({ preferences: $.model.overlays, solo: null })),
    MoveSurvey: ($, { id, index }) => {
      const m = $.model
      const current = completeSurveyOrder(m.overlays.surveys)
      const surveys = moveSurvey(current, id, index)
      if (surveys === current) return m
      const overlays = { ...m.overlays, surveys }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }))
    },
    SurveyOpacity: ($, { id, value }) => {
      const m = $.model
      const surveys = editSurvey(completeSurveyOrder(m.overlays.surveys), id, layer => ({ ...layer, opacity: value }))
      const overlays = { ...m.overlays, surveys }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }))
    },
    GridOpacity: ($, { value }) => {
      const m = $.model
      const overlays = { ...m.overlays, gridOpacity: value }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }))
    },
    ResetOverlays: $ => {
      const m = $.model
      const overlays = { ...m.overlays, layers: defaults.layers, gridOpacity: defaults.gridOpacity }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }),
        setLabels.make({ layers: visibleLayers({ ...m, overlays }) }))
    },
    ResetSurveys: $ => {
      const overlays = { ...$.model.overlays, surveys: defaults.surveys }
      return $.evolve({ overlays, soloSurvey: null }).run(setOverlays.make({ preferences: overlays, solo: null }))
    },
    Layer: ($, { layer }) => {
      const m = $.model
      const layers = { ...m.overlays.layers, [layer]: !m.overlays.layers[layer] }
      const overlays = { ...m.overlays, layers }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }),
        setLabels.make({ layers: visibleLayers({ ...m, overlays }) }))
    },
    ImageryChanged: ($, { statuses }) => $.evolve({ imageryStatuses: statuses }),
    SurveyHintsChanged: ($, { hints }) => $.evolve({ surveyHints: hints }),
    BackdropChanged: ($, { status }) => $.evolve({ backdropStatus: status }),
    Escape: $ => {
      const m = $.model
      if (m.tour !== 0) return $.evolve({ tour: 0, inspector: null })
        .run(saveTour.make(), setLabels.make({ layers: visibleLayers(m) }), HtmlCommand.focus(GuideFocus, done))
      if (m.inspector) return $.evolve({ inspector: null, surveyDetails: null }).run(HtmlCommand.focus(InspectorFocus[m.inspector], done))
      return m
    },
    Pin: ($, { point }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess") return m
      const command = syncAtlas.make({ point })
      const placed = { pin: Option.some(point), missingGuess: { ...m.missingGuess, pin: false } }
      if (m.tour === 2 || m.tour === 3) return $.evolve({ ...placed, tour: 4, inspector: "projection" })
        .run(command, HtmlCommand.focus(GuideNext, done))
      return $.evolve(placed).run(command)
    },
    Range: ($, { value }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess" || !requiresDistance(m.difficulty) || !Number.isFinite(value)) return m
      return $.evolve({ range: acceptRangeInput(m.range, value), missingGuess: { ...m.missingGuess, range: false } })
    },
    SetRange: $ => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess" || !requiresDistance(m.difficulty) || m.range.accepted) return m
      const range = { ...m.range, accepted: true }
      const confirmed = { range, missingGuess: { ...m.missingGuess, range: false } }
      if (m.tour === 7) return $.evolve({ ...confirmed, tour: 8 }).run(HtmlCommand.focus(LockFocus, done))
      return $.evolve(confirmed).run(HtmlCommand.focus(RangeFocus, done))
    },
    Frame: $ => {
      const galactic = !$.model.galactic
      return $.evolve({ galactic }).run(updateFrame.make({ galactic }))
    },
    Hint: $ => $.evolve({ hintsOpen: true, hint: Math.min($.model.hint + 1, 2) }).run(setLabels.make({ layers: visibleLayers($.model) })),
    ToggleHints: $ => $.evolve({ hintsOpen: !$.model.hintsOpen, inspector: null })
      .run(setLabels.make({ layers: visibleLayers($.model) })),
    Tick: $ => $.evolve({ now: Date.now() }),
    Zoom: ($, { scale }) => $.run(zoomOptics.make({ scale })),
    Camera: ($, { action }) => {
      if ($.model.mode !== "Guess" || !$.model.atlas) return $.model
      return $.run(steer.make({ action, savedAttempt: $.model.reviewing?.attemptId }))
    },
    Fit: ($, { fill }) => $.run(fitOptics.make({ fill })),
    Science: $ => $.evolve({ science: !$.model.science }),
    TourStart: $ => {
      if ($.model.phase !== "Guessing") return $.model
      return $.evolve({ mode: "Observation", tour: 1, hintsOpen: false, inspector: null, cameraOpen: false })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(PipFocus, done))
    },
    TourStep: ($, { direction }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.tour === 0) return m
      if (direction === "next" && m.tour === tourLast) {
        return $.evolve({ tour: 0, inspector: null }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
      }
      let delta = direction === "previous" && -1 || 1
      if (!requiresDistance(m.difficulty) && m.tour + delta === 7) delta *= 2
      const tour = Tour.literals[m.tour + delta]
      if (!tour) return m
      const mode = tour === 1 && "Observation" || "Guess"
      const focus = direction === "previous" && tour > 1 && GuidePrevious || GuideNext
      const update = $.evolve({ tour, mode, inspector: tourInspectors[tour] ?? null, hintsOpen: false, cameraOpen: false })
      const activate = HtmlCommand.focus(focus, done)
      if (mode === m.mode) return update.run(activate)
      const labels = setLabels.make({ layers: visibleLayers({ ...m, mode }) })
      if (mode === "Guess") return update.run(stopMotion.make(), labels, refreshReadings.make(), activate)
      return update.run(stopMotion.make(), labels, activate)
    },
    TourEnd: $ => {
      if ($.model.tour === 0) return $.model
      return $.evolve({ tour: 0, inspector: null }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
    },
    Submit: $ => {
      const m = $.model, round = current(m)
      if (!canAttemptLock(m) || !round) return m
      const distanceRequired = requiresDistance(m.difficulty)
      const guess = distanceRequired && lockedGuess(m.pin, m.range)
      if (Option.isNone(m.pin) || distanceRequired && !guess) {
        const missingGuess = { pin: Option.isNone(m.pin), range: distanceRequired && !m.range.accepted }
        const update = $.evolve({ missingGuess, inspector: null, cameraOpen: false, hintsOpen: false })
        if (missingGuess.pin) return update.run(HtmlCommand.focus(PinCenterFocus, done))
        return update.run(HtmlCommand.focus(RangeFocus, done))
      }
      const pin = m.pin.value
      const directional = scoreDirection(round, pin)
      const range = guess && { points: score(round, pin, guess.lightYears).distance, guessLy: guess.lightYears } || null
      const result = { ...directional, range }
      const telescope = decodeJournalTelescope(round.telescope)
      const record = []
      if (m.journalThumb && Option.isSome(telescope)) {
        const common = { attemptId: m.attemptId, revealedAt: new Date().toISOString(), difficulty: m.difficulty,
          telescope: telescope.value, observation: { id: round.id, name: round.name }, thumbnail: m.journalThumb }
        if (range) record.push(writeJournal.make({ reveal: { ...common, mode: "sky-and-distance",
          target: { point: round.center, distanceLy: round.distanceLy }, guess: { point: pin, distanceLy: range.guessLy },
          score: { direction: result.direction, distance: range.points },
        } }))
        else record.push(writeJournal.make({ reveal: { ...common, mode: "sky-only",
          target: { point: round.center }, guess: { point: pin }, score: { direction: result.direction },
        } }))
      }
      return $.evolve({ ...recordResult(m, round, m.index, result), phase: "Reveal", mode: "Guess", tour: 0,
        hintsOpen: false, inspector: null, cameraOpen: false, resultOpen: false })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), steer.make({ action: "reveal" }), saveTour.make(),
          HtmlCommand.focus(RevealFocus, done), ...record)
    },
    Next: $ => {
      const m = $.model
      const sources = selectedSources(m)
      if (m.phase !== "Reveal" || Option.isNone(sources)) return m
      const index = m.index + 1
      const selected = observationAt(m.catalog, m.seed, sources.value, index)
      if (Result.isFailure(selected)) return $.evolve({ phase: "Error", error: selected.failure.message })
      const entry = selected.success, round = entry.observation
      const request = m.photoRequest + 1
      return $.evolve({ ...resetRound, phase: "Guessing", mode: "Observation", index, round, romanCrop: entry.kind === "mosaic",
        attemptId: crypto.randomUUID(), journalThumb: journalThumbnail(entry),
        tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0 })
        .run(stopMotion.make(), syncAtlas.make({ round, difficulty: m.difficulty, seed: m.seed }),
          decodePhoto.make(photoArgs(m, sources.value, request, index)), HtmlCommand.focus(OpticFocus, done))
    },
    Finish: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      return $.evolve({ phase: "Summary", mode: "Observation", tour: 0, science: false, round: null, inspector: null })
        .run(stopMotion.make(), discardPhoto.make(), HtmlCommand.focus(SummaryFocus, done))
    },
  },
  subscriptions: ({ model }) => [
    Subscription.make("sky-detail", Stream.fromEventListener(events, "sky-detail").pipe(
      Stream.filterMap(event => {
        if (!(event instanceof CustomEvent)) return Result.fail("Expected atlas detail status")
        return Result.fromOption(decodeDetailStatus(event.detail), () => "Invalid atlas detail status")
      }),
      Stream.map(status => M.DetailChanged({ status })),
    )),
    Subscription.make("simbad-status", Stream.fromEventListener(events, "simbad-status").pipe(
      Stream.filterMap(event => {
        if (!(event instanceof CustomEvent)) return Result.fail("Expected SIMBAD catalog status")
        return Result.fromOption(decodeCatalogStatus(event.detail), () => "Invalid SIMBAD catalog status")
      }),
      Stream.map(status => M.CatalogChanged({ status })),
    )),
    Subscription.make("imagery-status", Stream.fromEventListener(events, "imagery-status").pipe(
      Stream.filterMap(event => {
        if (!(event instanceof CustomEvent)) return Result.fail("Expected survey status")
        return Result.fromOption(decodeImageryStatuses(event.detail), () => "Invalid survey status")
      }),
      Stream.map(statuses => M.ImageryChanged({ statuses })),
    )),
    Subscription.make("imagery-backdrop", Stream.fromEventListener(events, "imagery-backdrop").pipe(
      Stream.filterMap(event => {
        if (!(event instanceof CustomEvent)) return Result.fail("Expected survey backdrop status")
        return Result.fromOption(decodeBackdropStatus(event.detail), () => "Invalid survey backdrop status")
      }),
      Stream.map(status => M.BackdropChanged({ status })),
    )),
    Subscription.make("survey-hints", Stream.fromEventListener(events, "survey-hints").pipe(
      Stream.filterMap(event => {
        if (!(event instanceof CustomEvent)) return Result.fail("Expected survey hints")
        return Result.fromOption(decodeSurveyHints(event.detail), () => "Invalid survey hints")
      }),
      Stream.map(hints => M.SurveyHintsChanged({ hints })),
    )),
    Subscription.make("survey-move", Stream.fromEventListener(events, "survey-move").pipe(
      Stream.filterMap(event => {
        if (!(event instanceof CustomEvent)) return Result.fail("Expected survey move")
        return Result.fromOption(decodeSurveyMove(event.detail), () => "Invalid survey move")
      }),
      Stream.map(move => M.MoveSurvey(move)),
    )),
    Subscription.make("music", Stream.fromEventListener(events, "music").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodeMusic(event.detail), () => "Invalid music state")
        return Result.fail("Expected a music state")
      }),
      Stream.map(state => M.MusicChanged({ state })),
    )),
    Subscription.make("pin", Stream.fromEventListener(events, "pin").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodePoint(event.detail), () => "Invalid pin position")
        return Result.fail("Expected a pin position")
      }),
      Stream.map(point => M.Pin({ point })),
    )),
    model.phase === "Guessing" && model.mode === "Guess" && requiresDistance(model.difficulty) && Subscription.make("range-inputs", Stream.callback<Message>(queue => {
      // Read the live value before the browser host restores the controlled field.
      const input = (event: Event) => {
        const field = event.target
        if (!event.isTrusted || !(field instanceof HTMLInputElement) || field.id !== "range" || field.type !== "range") return
        Queue.offerUnsafe(queue, M.Range({ value: field.valueAsNumber }))
      }
      const change = (event: Event) => {
        const field = event.target
        if (!event.isTrusted || !(field instanceof HTMLSelectElement) || field.id !== "range-landmark" || !field.value) return
        Queue.offerUnsafe(queue, M.Range({ value: Number(field.value) }))
      }
      return Effect.acquireRelease(Effect.sync(() => {
        app.addEventListener("input", input, true)
        app.addEventListener("change", change, true)
      }), () => Effect.sync(() => {
        app.removeEventListener("input", input, true)
        app.removeEventListener("change", change, true)
      }))
    })),
    Subscription.make("shortcuts", Stream.fromEventListener(window, "keydown").pipe(
      Stream.filter(event => event instanceof KeyboardEvent),
      Stream.filter(event => {
        if (event.key === "Escape") return true
        const target = event.target
        if (target instanceof HTMLElement && target.closest("input, select, textarea, [contenteditable]")) return false
        return !event.repeat && !event.altKey && !event.metaKey && !event.ctrlKey && event.key.toLowerCase() === "v"
      }),
      Stream.map(event => {
        if (event.key === "Escape") return M.Escape()
        return M.Swap()
      }),
    )),
    model.phase === "Guessing" && model.started > 0 && Subscription.make("clock", Stream.tick("1 second").pipe(Stream.map(() => M.Tick()))),
  ],
  view: (h, m) => {
    const round = current(m), result = m.result
    const reviewing = m.phase === "Review"
    const reveal = m.phase === "Reveal", guessing = m.phase === "Guessing"
    const distanceRequired = requiresDistance(m.difficulty)
    const maximum = distanceRequired && 10_000 || 5_000
    const compared = (reveal || reviewing) && round && result?.range && Option.isSome(m.pin) && compareReveal({
      guess: { point: m.pin.value, rangeLy: result.range.guessLy },
      target: { point: round.center, rangeLy: round.distanceLy },
      angleDeg: result.angle, skyPoints: result.direction, rangePoints: result.range.points,
    })
    const comparison = compared && Result.isSuccess(compared) && compared.success
    const flight = isFlight(m)
    const allSources = m.sources.length === m.availableSources.length
    const entries = m.journal?.entries ?? []
    const discoveries = new Set(entries.map(entry => entry.observation.id)).size
    const discoveryLabel = discoveries === 1 && " discovery" || " discoveries"
    const attemptLabel = entries.length === 1 && " attempt" || " attempts"
    const journalList = (rows: readonly JournalEntry[]) => h.ol.class("journal-list").children(
      ...rows.map(entry => journalCard(h, entry, lightYears, M.ReviewAttempt({ attemptId: entry.attemptId }))),
    )
    const sourceNames = m.sources.join(" · ")
    const observation = m.mode === "Observation", preview = opposite(m.mode)
    const selectedImagery = activeSurveys(m.overlays.surveys, m.soloSurvey)
    const pendingSky = skySurveys.filter(({ id }) => m.imageryStatuses[id] === "loading"
      && selectedImagery.some(layer => layer.id === id)).map(({ label }) => label)
    if (m.backdropStatus === "loading" && !pendingSky.includes("DSS2 color")) pendingSky.push("DSS2 backdrop")
    if (visibleLayers(m).simbad && m.catalogStatus === "loading") pendingSky.unshift("SIMBAD")
    let skyStatus = ""
    if (pendingSky.length) skyStatus = `Loading ${pendingSky[0]}${pendingSky.length > 1 && ` +${pendingSky.length - 1}` || ""}`
    else if (m.detailStatus === "refining") skyStatus = "Refining sky imagery…"
    else if (m.detailStatus === "resolution-limit") skyStatus = "Survey detail limit"
    else if (m.backdropStatus === "unavailable") skyStatus = "DSS2 backdrop unavailable"
    else if (m.backdropStatus === "ready") skyStatus = "Temporary DSS2 backdrop"
    const pipGuide = observation && guessing && m.tour === 1
    const pinSet = Option.isSome(m.pin), rangeSet = m.range.accepted
    const canLock = canAttemptLock(m)
    const fieldStatus = (set: boolean, missing: boolean) => {
      if (set) return "provided"
      if (missing) return "missing"
      return "pending"
    }
    const button = (label: string, message: Message, className = "", variant: "primary" | "secondary" = "secondary") =>
      actionButton(h, message, { className, variant }).children(label)
    const tool = (symbol: string, label: string, message: Message) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label }).on("click", message).children(symbol)
    const inspectorButton = (label: string, inspector: NonNullable<typeof Inspector.Type>, controls: string) =>
      h.button.ref(InspectorFocus[inspector]).class("eu-btn utility-button").attrs({
        type: "button", "aria-expanded": yes(m.inspector === inspector), "aria-controls": controls,
      }).on("click", M.ToggleInspector({ inspector })).children(label)
    const opacitySlider = (label: string, opacity: number, change: (value: number) => Message) => {
      const percentage = Math.round(opacity * 100)
      return h.label.class("opacity-control").children(
        h.span.attr("aria-hidden", "true").children("Opacity"),
        h.input.attrs({ type: "range", min: "0", max: "100", step: "1", "aria-label": label })
          .value(String(percentage)).on("input", ({ value }) => change(opacityValue(value))),
        h.output.children(`${percentage}%`),
      )
    }
    const surveyOrder = completeSurveyOrder(m.overlays.surveys)
    const enabledSurveys = surveyOrder.filter(layer => layer.enabled)
    const surveyIndex = (id: typeof SurveyId.Type) => surveyOrder.findIndex(layer => layer.id === id)
    const hold = (symbol: string, label: string, motion: SkyMotion) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label, "data-sky-motion": motion, disabled: present(!m.atlas) }).children(symbol)
    const identity = () => h.img.class("identity-lockup").attrs({
      src: `${BASE}astraguessr-lockup.svg`, alt: "AstraGuessr", width: "1876", height: "280",
    })
    const badge = (label: string, status: ReturnType<typeof fieldStatus>) => {
      let variant = "amber"
      if (status === "provided") variant = "mint"
      return h.span.class("eu-badge status-badge").attr("data-variant", variant).children(label)
    }
    const sighting = (label: string, entry: { ra: string; dec: string; rangeLy?: number }) => h.div.class("sighting").children(
      h.h2.children(label),
      h.div.children(h.span.children("RA"), h.strong.children(entry.ra)),
      h.div.children(h.span.children("Dec"), h.strong.children(entry.dec)),
      entry.rangeLy !== undefined && h.div.class("sighting-range").children(h.span.children("From Earth"), h.strong.children(lightYears(entry.rangeLy))),
    )
    const tip = (step: Step, placement = "") => {
      if (m.tour !== step || !guessing) return null
      let [title, copy] = tourCopy[step]
      let visibleStep: number = step, steps = tourLast
      if (!distanceRequired) {
        steps = 7
        if (step === tourLast) {
          visibleStep = 7
          title = "Lock your sky pin"
          copy = "Easy and Medium need only a sky pin. Select Lock Coordinates when you’re ready."
        }
      }
      let next = "Next"
      if (step === tourLast) next = "Finish"
      return h.aside.key(`guide-${step}`).class(`eu-tooltip tour-tip tour-${step} ${placement}`).attrs({
        id: `guide-${step}`, "aria-label": `Flight guide, step ${visibleStep} of ${steps}`, role: "region", "aria-live": "polite",
      }).children(
        h.span.class("tip-index").children(`FLIGHT GUIDE / ${visibleStep} OF ${steps}`), h.strong.children(title), h.p.children(copy),
        h.div.class("tip-actions").children(
          actionButton(h, M.TourStep({ direction: "previous" })).ref(GuidePrevious)
            .attr("disabled", present(step === 1)).children("Previous"),
          actionButton(h, M.TourStep({ direction: "next" }), { variant: "primary" }).ref(GuideNext).children(next),
          h.button.class("tip-skip").attr("type", "button").on("click", M.TourEnd()).children("Skip tour"),
        ),
      )
    }

    let alt = "Unidentified telescope observation"
    if (round && (reveal || reviewing || m.phase === "Summary")) alt = round.name
    let frameA = "RA", frameB = "DEC", frameLabel = "ICRS"
    if (m.galactic) { frameA = "L"; frameB = "B"; frameLabel = "GALACTIC" }
    let hintText = "Two clues are available for this observation."
    if (round && m.hint > 0) hintText = round.hint
    if (round && m.hint > 1) hintText = `${round.hint} Constellation: ${round.constellation}.`
    const pinned = Option.map(m.pin, sexagesimal)
    const pinState = fieldStatus(pinSet, m.missingGuess.pin), rangeState = fieldStatus(rangeSet, m.missingGuess.range)
    let lockCopy = "Set a sky pin and distance to lock."
    if (pinSet) lockCopy = "Set a distance to lock."
    if (rangeSet) lockCopy = "Place a sky pin to lock."
    if (pinSet && rangeSet) lockCopy = "Sky pin and distance ready."
    if (m.missingGuess.pin && m.missingGuess.range) lockCopy = "Sky pin and distance are missing."
    else if (m.missingGuess.pin) lockCopy = "Sky pin is missing."
    else if (m.missingGuess.range) lockCopy = "Distance is missing."
    if (!distanceRequired && !pinSet && !m.missingGuess.pin) lockCopy = "Place a sky pin to lock."
    if (!distanceRequired && pinSet) lockCopy = "Sky pin ready."
    if (!m.atlas) lockCopy = "Waiting for the atlas."
    if (m.photo !== "Ready") lockCopy = "Waiting for the observation image."
    const cameraOpen = m.cameraOpen || m.tour === 3
    const cameraLabel = cameraOpen && "Hide sky camera" || "Show sky camera"
    const detailLabel = m.resultOpen && "Hide details" || "Details"
    let surveyLabel = "Starting atlas"
    if (m.atlasError) surveyLabel = "Atlas unavailable"
    let pipSize = "Expand preview", pipGlyph = "⛶"
    if (m.expanded) { pipSize = "Collapse preview"; pipGlyph = "⊟" }
    let sourceLabel = "Open image source in a new tab (may reveal the target)"
    if (reveal || reviewing) sourceLabel = "Open image source in a new tab"
    let photoLabel = "Downloading and decoding exposure"
    if (m.photo === "Error") photoLabel = "Exposure could not load"
    let fieldScale = ""
    if (round) fieldScale = `${(round.fovDeg[0] * 60).toPrecision(3)}′ × ${(round.fovDeg[1] * 60).toPrecision(3)}′`
    const rangeReading = lightYears(10 ** m.range.log)
    const rangeUnitStart = rangeReading.lastIndexOf(" ") + 1
    let nextHint = "Read first hint"
    if (m.hint > 0) nextHint = "Read second hint"

    const skyGame = h.main.class("eu-shell flight").attrs({
      "data-theme": "modern", "data-fui": "", "data-mode": m.mode, "data-phase": m.phase,
      "data-expanded": yes(m.expanded), "data-photo": m.photo,
      "data-pip-guide": yes(pipGuide), "data-camera-open": yes(cameraOpen),
      "data-result-open": yes(m.resultOpen), "data-journal-open": yes(m.journalOpen && !reviewing),
      "data-attempt-id": m.reviewing?.attemptId,
    }).children(
      h.div.class("view optical").attr("data-primary", yes(observation)).children(
        h.div.ref(OpticFocus).class("optic-port").attrs({
          id: "optics", tabindex: observation && flight && "0" || "-1", role: "region",
          "aria-label": "Telescope image. Drag or use arrow keys to pan. Pinch, scroll or use plus and minus to zoom.",
          "aria-hidden": yes(!observation),
        }).children(round && h.canvas.class("optic-backdrop").attrs({ id: "observation-backdrop", "aria-hidden": "true" }),
          round && m.romanCrop && h.canvas.class("optic-image optic-clue").attrs({
          id: "observation-image", role: "img", "aria-label": alt,
        }), round && !m.romanCrop && h.img.class("optic-image").attrs({
          id: "observation-image", src: frameSource(round, m.photoAttempt), srcset: frameSet(round, m.photoAttempt),
          sizes: "100vw", alt, draggable: "false", fetchpriority: "high",
        })),
      ),
      h.div.class("view survey").attr("data-primary", yes(!observation)).children(
        h.div.ref(SkyFocus).class("atlas").attrs({
          id: "atlas", tabindex: !observation && flight && "0" || "-1", role: "region",
          "aria-label": reviewing && "Saved sky atlas. Arrow keys steer, plus and minus zoom, Q and E roll, 0 resets north."
            || "Sky atlas. Arrow keys steer, plus and minus zoom, Q and E roll, 0 resets north, Enter pins the center.",
          "aria-hidden": yes(observation),
          "aria-describedby": m.tour === 3 && "guide-3" || undefined,
        }),
        h.div.class("sky-labels").attrs({ id: "sky-labels", "aria-hidden": "true", hidden: present(observation || !(guessing || reviewing)) }),
        flight && !m.atlas && h.div.class("atlas-signal").attr("role", "status").children(h.i, h.span.children(surveyLabel)),
      ),
      h.div.class("edge-shade").attr("aria-hidden", "true"),
      flight && h.div.class("sight-frame").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && h.header.class("flight-head").children(
        h.button.class("identity instrument cockpit-home").attrs({
          type: "button", "aria-label": "Home", title: "Return to home",
        }).on("click", M.Home()).children(
          identity(),
        ),
        h.div.class("view-select instrument").children(
          controlGroup(h, "View mode").children(
            pressedButton(h, M.Mode({ mode: "Observation" }), observation).children("Observation"),
            pressedButton(h, M.Mode({ mode: "Guess" }), !observation).children("Guess"),
          ),
          h.kbd.attr("title", "Swap view").children("V"),
        ),
        reviewing && button("← ASTRADEX", M.BackToJournal(), "review-back"),
        !reviewing && h.div.class("flight-data instrument").children(
          h.span.class("flight-stat difficulty-stat").children(h.span.children("DIFF"), h.strong.children(difficultyLabels[m.difficulty])),
          h.span.class("flight-stat").children(h.span.children("SCORE"), h.strong.children(total(m))),
          round && h.span.class("flight-stat compact-observation").children(
            h.span.attr("aria-label", "Observation").children("OBS"), h.strong.children(zero(m.index + 1)),
          ),
          h.span.class("flight-stat elapsed").children(h.span.children("TIME"), h.strong.children(clock(Math.max(0, Math.floor((m.now - m.started) / 1000))))),
        ),
      ),
      flight && !reviewing && round && h.div.class("field-label").children(
        h.div.class("field-index").attrs({ "data-round-id": round.id, "data-source": round.telescope })
          .children(h.span.children("OBSERVATION"), h.strong.children(zero(m.index + 1))),
      ),
      pipGuide && tip(1),
      flight && h.button.ref(PipFocus).class("pip-hit").attrs({
        type: "button", "aria-label": `Switch to ${preview}`, "aria-describedby": pipGuide && "guide-1" || undefined,
      }).on("click", M.Swap())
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
          guessing && h.span.class("source-warning").children("May reveal target"),
        ), h.strong.children(round.telescope),
          h.span.class("optic-spec").children(`${round.instrument}  /  ${fieldScale}`)),
      ),
      flight && observation && h.div.class("optic-tools instrument").children(
        tool("−", "Zoom observation out", M.Zoom({ scale: 1 / opticZoomStep })),
        tool("+", "Zoom observation in", M.Zoom({ scale: opticZoomStep })),
        button("Fit", M.Fit({ fill: false }), "fit-control").attrs({ "aria-label": "Fit image", title: "Fit image (0)" }),
        button("Fill", M.Fit({ fill: true }), "fit-control").attrs({ "aria-label": "Fill screen", title: "Fill screen", disabled: present(m.photo !== "Ready") }),
      ),
      flight && h.div.class("help-tools").attrs({ role: "group", "aria-label": "Flight help" }).children(
        musicControl(h, m.music, true),
        guessing && h.button.ref(HintFocus).class("eu-btn utility-button").attrs({
          type: "button", "aria-expanded": yes(m.hintsOpen), "aria-describedby": m.tour === 2 && "guide-2" || undefined,
        }).on("click", M.ToggleHints()).children("Hints", h.span.children(`${m.hint}/2`)),
        guessing && h.button.ref(GuideFocus).class("eu-btn utility-button").attr("type", "button").on("click", M.TourStart()).children("Tutorial"),
        guessing && !observation && tip(2),
        m.hintsOpen && guessing && h.aside.class("drawer instrument hint-drawer").attr("aria-label", "Observation hints").children(
          h.div.class("drawer-title").children(h.strong.children("Observation hints"), tool("×", "Close hints", M.ToggleHints())),
          h.p.attr("aria-live", "polite").children(hintText),
          m.hint < 2 && button(nextHint, M.Hint()),
        ),
      ),
      flight && !observation && m.inspector && h.div.class("inspector-dismiss").attr("aria-hidden", "true").on("click", M.DismissInspector()),
      flight && !observation && h.div.class("utility").children(
        !observation && h.div.class("sky-tools").attrs({ role: "group", "aria-label": "Sky map settings" }).children(
          inspectorButton("Projection", "projection", "projection-drawer"),
          inspectorButton("Surveys", "surveys", "survey-drawer"),
          inspectorButton("Overlays", "overlays", "layer-drawer"),
        ),
        m.tour !== 3 && h.button.class("eu-btn utility-button camera-toggle").attrs({
          type: "button", "aria-label": cameraLabel, "aria-expanded": yes(cameraOpen), "aria-controls": "sky-camera-controls",
        }).on("click", M.ToggleCamera()).children("Camera"),
        guessing && !observation && m.inspector !== "projection" && tip(4, "tour-inspector-anchor"),
        guessing && !observation && m.inspector !== "overlays" && tip(5, "tour-inspector-anchor"),
        guessing && !observation && m.inspector !== "surveys" && tip(6, "tour-inspector-anchor"),
        flight && !observation && m.inspector === "surveys" && h.aside.class("drawer instrument layer-drawer survey-drawer").attrs({
          id: "survey-drawer", "aria-label": "Sky surveys",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Surveys"), tool("×", "Close surveys", M.DismissInspector())),
          tip(6, "tour-inspector-inline"),
          h.p.class("surveys-intro").children("Turn on imagery and blend it with opacity. Partial surveys can be blank in this field."),
          h.div.class("inspector-actions").children(
            button("Reset surveys", M.ResetSurveys()),
            m.soloSurvey && button("Show stack", M.CompareSurveys()),
          ),
          enabledSurveys.length > lightStackLimit && h.p.class("stack-caution")
            .children("Large stacks use more graphics memory. On reload, only DSS2 will be on; your order and opacity are kept."),
          h.div.class("inspector-heading").children(h.span.class("channel").children("IMAGERY LAYERS"), h.small.children("Base first · lower rows on top")),
          h.ol.class("survey-stack").attr("aria-label", "Survey stack").children(
            ...surveyOrder.map(layer => {
              const meta = skySurveys.find(item => item.id === layer.id)
              if (!meta) return null
              const active = m.soloSurvey === layer.id || !m.soloSurvey && layer.enabled
              const status = active && (m.imageryStatuses[layer.id] ?? "loading") || "off"
              const retryBackdrop = layer.id === "dss2" && m.backdropStatus === "unavailable"
              const hint = status === "ready" && m.surveyHints[layer.id]
              const hintCopy = hint === "outside-coverage" && "No coverage here" || hint === "native-detail-limit" && "Detail limit" || ""
              const statusId = `survey-status-${layer.id}`
              const rank = enabledSurveys.findIndex(item => item.id === layer.id)
              const above = enabledSurveys[rank - 1], below = rank >= 0 && enabledSurveys[rank + 1]
              const expanded = m.surveyDetails === layer.id, detailsId = `survey-details-${layer.id}`
              return h.li.class("survey-row").key(layer.id).attrs({
                "data-survey-row": layer.id, "data-survey-index": layer.enabled && String(surveyIndex(layer.id)) || undefined,
                "data-status": status, "data-enabled": yes(layer.enabled),
              }).children(
                h.div.class("survey-row-main").children(
                  h.button.class("eu-toggle layer-toggle survey-toggle").attrs({
                    type: "button", "aria-pressed": yes(layer.enabled),
                    "aria-describedby": statusId + (hintCopy && ` ${statusId}-hint` || ""),
                    "aria-label": `Show ${meta.label}`,
                  }).on("click", M.ToggleSurvey({ id: layer.id })).children(
                    h.i.attr("aria-hidden", "true"), h.strong.children(meta.label),
                    h.span.attr("aria-hidden", "true").children(layer.enabled && "On" || "Off"),
                  ),
                  h.button.class("eu-btn survey-expand").attrs({ type: "button", "aria-controls": detailsId,
                    "aria-expanded": yes(expanded), "aria-label": `${meta.label} details`,
                  }).on("click", M.ToggleSurveyDetails({ id: layer.id })).children(expanded && "−" || "+"),
                ),
                h.div.class("survey-blend").children(
                  opacitySlider(`${meta.label} opacity`, layer.opacity, value => M.SurveyOpacity({ id: layer.id, value })),
                  h.div.class("survey-state-slot").children(
                    h.small.class(retryBackdrop && "visually-hidden" || "survey-status").attrs({ id: statusId, role: "status" }).children(
                      status === "off" && (layer.enabled && "Hidden by Solo" || "Off")
                        || status === "ready" && layer.opacity === 0 && "Transparent"
                        || status !== "off" && imageryCopy[status]),
                    hintCopy && h.small.class("survey-hint").attr("id", `${statusId}-hint`).children(hintCopy),
                    retryBackdrop && button("Retry", M.RetrySurvey({ id: layer.id }), "survey-backdrop-retry")
                      .attrs({ "aria-label": "Retry DSS2 background", title: "DSS2 backdrop unavailable" }),
                  ),
                ),
                h.div.class("survey-details").attrs({ id: detailsId, hidden: present(!expanded) }).children(
                  h.p.class("survey-meta").children(meta.band, " · ", meta.coverage, " · ",
                    h.a.attrs({ href: meta.creditUrl, target: "_blank", rel: "noreferrer", "aria-label": `${meta.label} credit: ${meta.credit}` }).children("Credit ↗")),
                  h.div.class("survey-row-controls").children(
                  layer.enabled && h.span.children(
                  h.span.class("survey-grip").attrs({ "aria-hidden": "true", "data-survey-grip": layer.id, title: "Drag to reorder" }).children("⠿"),
                  tool("↑", `Move ${meta.label} up`, M.MoveSurvey({ id: layer.id, index: above && surveyIndex(above.id) || 0 }))
                    .attr("disabled", present(!above)),
                  tool("↓", `Move ${meta.label} down`, M.MoveSurvey({ id: layer.id, index: below && surveyIndex(below.id) || 0 }))
                    .attr("disabled", present(!below)),
                  ),
                  h.button.class("eu-btn survey-solo").attrs({ type: "button", "aria-pressed": yes(m.soloSurvey === layer.id), "aria-label": `Solo ${meta.label}` })
                    .on("click", M.SoloSurvey({ id: layer.id })).children("Solo"),
                  status === "unavailable" && !retryBackdrop && button("Retry", M.RetrySurvey({ id: layer.id })).attr("aria-label", `Retry ${meta.label}`),
                  ),
                ),
              )
            }),
          ),
        ),
        flight && !observation && m.inspector === "overlays" && h.aside.class("drawer instrument layer-drawer overlay-drawer").attrs({
          id: "layer-drawer", "aria-label": "Sky map overlays",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Overlays"), tool("×", "Close sky map overlays", M.DismissInspector())),
          tip(5, "tour-inspector-inline"),
          h.p.children("Objects, labels and the coordinate grid drawn over the sky."),
          h.div.class("inspector-actions").children(button("Reset overlays", M.ResetOverlays())),
          h.div.class("inspector-heading").children(h.span.class("channel").children("MAP MARKINGS")),
          h.div.class("layer-switches").attrs({ role: "group", "aria-label": "Map legend and overlays" }).children(
            ...LayerName.literals.map(layer => {
              return h.button.class("eu-toggle layer-toggle").attrs({
                type: "button", "aria-pressed": yes(m.overlays.layers[layer]), "data-layer": layer,
                "aria-describedby": layer === "simbad" && "simbad-status" || undefined,
              }).on("click", M.Layer({ layer })).children(h.i.attr("aria-hidden", "true"), overlayNames[layer],
                h.span.attr("aria-hidden", "true").children(m.overlays.layers[layer] && "On" || "Off"))
            }),
          ),
          opacitySlider("Coordinate grid opacity", m.overlays.gridOpacity, value => M.GridOpacity({ value })),
          h.p.attr("id", "simbad-status").attr("role", "status").children(m.overlays.layers.simbad && catalogCopy[m.catalogStatus]),
          h.p.children("Catalog markings change with zoom."),
          h.a.attrs({ href: `${BASE}sky-credits.txt`, target: "_blank", rel: "noopener noreferrer" }).children("Map data credits ↗"),
          " · ", h.a.attrs({ href: "https://simbad.cds.unistra.fr/simbad/", target: "_blank", rel: "noopener noreferrer" }).children("SIMBAD · CDS ↗"),
        ),
        flight && !observation && m.inspector === "projection" && h.aside.class("drawer instrument layer-drawer projection-drawer").attrs({
          id: "projection-drawer", "aria-label": "Sky projection",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Projection"), tool("×", "Close projection settings", M.DismissInspector())),
          tip(4, "tour-inspector-inline"),
          h.p.children("Change how the sphere is drawn. Your pin coordinates stay the same; wide fields may be limited by the projection."),
          h.div.class("projection-options").attrs({ role: "group", "aria-label": "Sky projections" }).children(
            ...skyProjections.map(({ id, label }) => h.button.class("eu-toggle projection-option").attrs({
              type: "button", "aria-pressed": yes(m.overlays.projection === id),
            }).on("click", M.ChooseProjection({ id })).children(h.strong.children(`${label} · ${id}`), h.span.children(projectionCopy[id]))),
          ),
          button("Restore default (AIT)", M.ChooseProjection({ id: "AIT" })).attr("disabled", present(m.overlays.projection === "AIT")),
        ),
      ),
      flight && h.div.class("coordinate-ribbon instrument").attrs({
        hidden: present(observation), role: "group", "aria-label": "Live sky coordinates",
      }).children(
        button(frameLabel, M.Frame(), "frame-toggle"),
        h.div.children(h.span.children(frameA), h.output.attr("id", "coord-a")),
        h.div.children(h.span.children(frameB), h.output.attr("id", "coord-b")),
        h.div.class("coordinate-region").children(h.span.children("IAU"), h.output.attr("id", "coord-region")),
      ),
      flight && h.div.class("pilot instrument").attrs({
        id: "sky-camera-controls", hidden: present(observation), role: "group", "aria-label": "Atlas camera controls",
      }).children(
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
      guessing && !observation && h.div.class("aim").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && !observation && m.atlasError && h.div.class("retry instrument").children(
        h.p.children("Sky navigation could not start. WebGL 2 is required."),
        h.p.children("If the sky download failed, reload the page."), button("Retry atlas", M.Retry()),
      ),
      (guessing || reviewing || reveal && observation) && m.photo !== "Ready" && h.div.class("photo-status instrument").children(
        h.span.attr("role", "status").children(photoLabel),
        m.photo === "Loading" && h.progress.attr("aria-label", "Exposure download and decode"),
        m.photo === "Error" && button("Retry exposure", M.RetryPhoto()),
      ),
      m.phase === "Select" && !m.journalOpen && h.section.class("launch").attr("aria-labelledby", "launch-title").children(
        h.div.class("launch-art").attr("aria-hidden", "true"),
        h.div.class("launch-inner").children(
          h.div.class("launch-kicker").children("DEEP SKY NAVIGATION"),
          h.h1.ref(SelectFocus).attrs({ id: "launch-title", tabindex: "-1" }).children(identity()),
          h.p.class("launch-intro").children("Find telescope observations in the sky. Choose how much to guess."),
          controlGroup(h, "Search difficulty", "launch-options").children(
            h.span.class("channel").children("DIFFICULTY"),
            ...Difficulty.literals.map(difficulty => pressedButton(h, M.Difficulty({ difficulty }), m.difficulty === difficulty, "launch-option")
              .attr("data-difficulty", difficultyLabels[difficulty]).children(
              h.i.attr("aria-hidden", "true"), h.strong.children(difficultyLabels[difficulty]), h.span.class("launch-tier-copy").children(
                h.b.children(requiresDistance(difficulty) && "Sky pin + distance" || "Sky pin only"),
                h.small.children(difficultyCopy[difficulty])),
            )),
          ),
          h.div.class("launch-sources").attrs({ role: "group", "aria-labelledby": "sources-title" }).children(
            h.div.class("source-heading").children(h.span.class("channel").attr("id", "sources-title").children("SOURCES"),
              button("All sources", M.AllSources(), "source-all").attr("aria-describedby", "source-status")),
            controlGroup(h, "Telescope sources", "source-options").children(...m.availableSources.map(source =>
              pressedButton(h, M.Source({ source }), m.sources.includes(source), "source-option").children(source))),
            h.p.class("source-status").attrs({ id: "source-status", role: "status" }).children(
              allSources && "All telescopes selected" || !m.sources.length && "Select at least one telescope" ||
              `${m.sources.length} of ${m.availableSources.length} telescopes selected`),
          ),
          h.div.class("launch-play").children(button("Start", M.Start(), "launch-start", "primary")
            .attrs({ disabled: present(!m.sources.length), "aria-describedby": "source-status" })),
          h.button.ref(LaunchJournalFocus).class("eu-btn journal-launch").attrs({ type: "button", "aria-label": "ASTRADEX" })
            .on("click", M.OpenJournal()).children(h.strong.children("ASTRADEX"), h.small.children("Observation journal ↗")),
          h.div.class("launch-audio").children(musicControl(h, m.music, false),
            h.a.attrs({ href: `${BASE}music-credits.txt`, target: "_blank", rel: "noopener noreferrer",
              title: "Hymn To The Dawn by Scott Buckley · CC BY 4.0" }).children("Music credits ↗")),
        ),
      ),
      m.phase === "Loading" && h.div.class("system-message").attr("role", "status").children("Loading observation catalog…"),
      m.phase === "Error" && h.div.class("system-message").attr("role", "alert").children(m.error),
      guessing && !observation && h.section.class("lock-console instrument").attr("aria-labelledby", "lock-title").children(
        h.div.class("lock-heading").children(h.h1.attr("id", "lock-title").children("Lock Coordinates"), h.span.children(`${zero(Number(pinSet) + Number(distanceRequired && rangeSet))} / ${distanceRequired && "02" || "01"}`)),
        h.div.class("lock-body").attrs({ tabindex: "0", role: "region", "aria-label": distanceRequired && "Pin and range controls" || "Sky pin controls" }).children(
        h.div.class("lock-stage").attrs({ "data-guess-field": "pin", "data-status": pinState }).children(
          h.span.class("stage-id").children("01"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.strong.children("Sky pin"), badge(pinSet && "Pinned" || m.missingGuess.pin && "Missing" || "Not pinned", pinState)),
            h.div.class("pin-entry").children(
              h.div.attrs({ id: "pin-status", role: "status" }).children(
                Option.isSome(pinned) && h.div.class("pinned-coords").attr("aria-label", "Pinned coordinates").children(
                  h.span.children(h.b.children("RA"), pinned.value[0]),
                  h.span.children(h.b.children("Dec"), pinned.value[1]),
                ),
                !pinSet && h.span.children(m.missingGuess.pin && "Missing. Place a sky pin." || "Click or tap the sky to pin."),
              ),
              h.button.ref(PinCenterFocus).class("eu-btn pin-command").attrs({
                type: "button", "data-variant": "secondary", "aria-describedby": "pin-status", disabled: present(!m.atlas),
              }).on("click", M.Camera({ action: "pinCenter" })).children("Pin center"),
            ),
          ),
        ),
        distanceRequired && h.div.class("lock-stage range-stage").attrs({ "data-guess-field": "range", "data-status": rangeState }).children(
          h.span.class("stage-id").children("02"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.label.attr("for", "range").children("Range estimate"),
              badge(rangeSet && "Set" || m.missingGuess.range && "Missing" || "Not set", rangeState)),
            h.p.class("range-instruction").attr("id", "range-instruction").children(m.romanCrop
              && "Distance from Earth to the parent system, not the crop itself."
              || "Distance from Earth to the target."),
            h.div.class("range-entry").children(
              h.output.attrs({ id: "range-preview", for: "range", "aria-live": "off" }).children(
                h.small.children(rangeSet && "Confirmed" || "Preview"), h.strong.children(
                  rangeReading.slice(0, rangeUnitStart), h.span.class("range-unit").children(rangeReading.slice(rangeUnitStart)))),
              actionButton(h, M.SetRange(), { className: "range-set" }).attrs({
                disabled: present(rangeSet), "data-satisfied": yes(rangeSet), "aria-describedby": "range-preview range-confirm",
              }).children("Use preview")),
            h.p.class("range-confirm").attr("id", "range-confirm").children("Moving the slider sets your estimate."),
            h.div.class("eu-slider").children(h.div.class("eu-slider-ctrl").children(
              h.div.class("eu-slider-track").attr("aria-hidden", "true").children(
                h.i.class("eu-slider-fill").attr("style", `width:${100 * (m.range.log - minLog) / (maxLog - minLog)}%`)),
              h.input.ref(RangeFocus).class("native-range").attrs({
              id: "range", type: "range", min: String(minLog), max: String(maxLog), step: "0.001",
                "aria-valuetext": rangeReading, "aria-describedby": "range-instruction range-confirm range-scale" + (m.tour === 7 && " guide-7" || ""),
              }).value(String(m.range.log)),
            )),
            h.div.class("range-scale").attr("id", "range-scale").children(
              h.span.children("Moon"),
              h.span.attr("style", `left:${100 * -minLog / (maxLog - minLog)}%`).children("1 ly"),
              h.span.children("46.3B ly"),
              h.span.class("visually-hidden").children("Log scale. Equal steps multiply distance.")),
            h.label.class("landmark-picker").children(h.span.children("Range landmarks"),
              h.select.attrs({ id: "range-landmark", "aria-label": "Range landmarks" }).children(
                h.option.attrs({ value: "", disabled: "", selected: "" }).children("Jump to landmark…"),
                ...landmarks.map(([name, distance]) => h.option.attr("value", String(Math.log10(distance))).children(`${name} · ${formatDistance(distance)}`)),
              )),
            h.details.class("range-help").children(h.summary.children("Scale & examples"),
              h.p.class("instrument").children("The slider multiplies distance as you move right. Each equal step is a bigger jump in light-years. ",
                "Proxima Centauri is about 4.25 light-years away; the center of our galaxy is about 26,700, and Andromeda is about 2.54 million.")),
          ),
        )),
        h.div.class("lock-commit").children(h.span.attrs({ id: "lock-status", role: "status" }).children(lockCopy),
          h.button.ref(LockFocus).class("eu-btn commit").attrs({
            type: "button", "data-variant": "primary", disabled: present(!canLock), "aria-describedby": "lock-status",
          }).on("click", M.Submit()).children("Lock Coordinates", h.span.attr("aria-hidden", "true").children("↳")),
        ),
        distanceRequired && tip(7), tip(8),
      ),
      (reveal || reviewing) && round && result && h.section.class("result-console instrument").attr("aria-labelledby", "target-title").children(
        h.div.class("result-header").children(
          h.span.class("channel").children(reviewing && "ASTRADEX / SAVED ATTEMPT" || "TARGET VERIFIED"),
          h.h1.ref(RevealFocus).attrs({ id: "target-title", tabindex: "-1" }).children(round.name),
          h.p.class("result-points").children(reviewing && "Saved score: " || "Points: ",
            comparison && comparison.points || `Sky ${number.format(result.direction)} / 5,000`),
        ),
        reviewing && !observation && h.div.class("comparison-controls review-viewpoints").attr("aria-label", "Saved viewpoints").children(
          button("Pair", M.Camera({ action: "reveal" }), "pair-action"),
          button("◇ Your pin", M.Camera({ action: "guess" }), "pin-action"),
          button("⊙ Target", M.Camera({ action: "target" }), "target-action"),
        ),
        h.div.class("result-copy").attrs({ id: "round-result-details", tabindex: "0", role: "region", "aria-label": "Result details" }).children(
          compared && Result.isFailure(compared) && h.p.attr("role", "status").children(compared.failure.message),
          comparison && h.div.class("result-comparison").children(
            h.div.class("sighting-grid").children(sighting("Your guess", comparison.guess), sighting(m.romanCrop && "Crop center · parent distance" || "Target", comparison.target)),
            h.p.class("result-misses").children(h.strong.children("Angular miss: "), comparison.angularMiss),
            h.p.class("result-misses").children(h.strong.children("Distance miss: "),
              comparison.rangeDeltaLy && `${lightYears(Math.abs(comparison.rangeDeltaLy))} ` || "",
              comparison.rangeDeltaLy > 0 && "farther than target" || comparison.rangeDeltaLy < 0 && "nearer than target" || "Exact match"),
            h.details.class("result-diagram").children(h.summary.children("Compare sightlines"),
              renderRangeDiagram(h, comparison), h.p.children(comparison.rangeFactor, ". ", comparison.rangeExplanation)),
          ),
          !result.range && Option.isSome(m.pin) && h.div.class("result-comparison").children(
            h.div.class("sighting-grid").children(
              ...([["Your guess", m.pin.value], [m.romanCrop && "Crop center" || "Target", round.center]] satisfies ReadonlyArray<readonly [string, Point]>)
                .map(([label, point]) => {
                  const [ra, dec] = sexagesimal(point)
                  return sighting(label, { ra, dec })
                })),
            h.p.class("result-misses").children(h.strong.children("Angular miss: "), formatSeparation(result.angle)),
          ),
          result.within && h.span.class("within").children("Inside the footprint"),
          reveal && !observation && h.div.class("comparison-controls").attr("aria-label", "Comparison viewpoints").children(
            button("Pair", M.Camera({ action: "reveal" }), "pair-action"),
            result && button("◇ Your Pin", M.Camera({ action: "guess" }), "pin-action"),
            button("⊙ Target", M.Camera({ action: "target" }), "target-action"),
          ),
          result && button("Science & credits", M.Science(), "science-action-mobile"),
        ),
        h.div.class("result-actions").children(
          h.button.class("eu-btn result-toggle").attrs({
            type: "button", "aria-controls": "round-result-details", "aria-expanded": yes(m.resultOpen),
          }).on("click", M.ResultDetails()).children(detailLabel),
          result && button("Science & credits", M.Science(), "science-action"),
          reveal && button("Finish flight", M.Finish(), "finish-action"),
          reveal && button("Next observation", M.Next(), "next-action", "primary")),
      ),
      (reveal || reviewing) && round && result && m.science && h.aside.class("drawer science-drawer instrument").attr("aria-label", "Science and credits").children(
        h.div.class("drawer-title").children(h.strong.children("Science & credits"), tool("×", "Close science and credits", M.Science())),
        h.p.children(round.explanation),
        result.range && h.p.children(`Estimated range ${formatDistance(result.range.guessLy)}. Actual range uncertainty ±${formatDistance(round.uncertaintyLy)}.`),
        h.p.children(`Filters: ${round.filters.join(" · ")}. Color: ${round.colors.join(" · ")}.`),
        h.p.children(`Pointing: ${round.astrometry}`),
        h.p.children(h.a.attrs({ href: round.distanceSource, target: "_blank", rel: "noreferrer" }).children("Distance citation"), ` · ${round.distanceCitation}`),
        h.p.children(h.a.attrs({ href: round.source, target: "_blank", rel: "noreferrer" }).children("Image source"), ` · ${round.credit} · ${round.license}`),
      ),
      m.phase === "Summary" && !m.journalOpen && h.section.class("flight-report instrument").children(
        h.span.class("channel").children(`FLIGHT REPORT / ${difficultyLabels[m.difficulty].toUpperCase()}`),
        h.h1.ref(SummaryFocus).attr("tabindex", "-1").children("Flight complete"),
        h.p.children(sourceNames),
        h.div.class("report-score").children(total(m), h.span.children(` / ${number.format(m.stats.count * maximum)} total pts`)),
        h.p.class("report-statistics").children(
          `${number.format(m.stats.count)} played`, " · ",
          `${number.format(Math.round(m.stats.sum / Math.max(1, m.stats.count)))} avg`, " · ",
          `${number.format(m.stats.best)} best round`),
        !!m.history.length && h.ol.class("report-rounds").attrs({ tabindex: "0", "aria-label": "Recent observation results" }).children(
          ...m.history.map(entry => h.li.children(h.span.children(zero(entry.index + 1)), h.strong.children(entry.name),
            h.output.children(number.format(entry.score))))),
        h.div.class("report-actions").children(button("New flight", M.Home(), "reselect"),
          h.button.ref(ReportJournalFocus).class("eu-btn").attr("type", "button").on("click", M.OpenJournal()).children("ASTRADEX")),
      ),
      m.journalOpen && !reviewing && h.section.class("journal-page").attr("aria-labelledby", "journal-title").children(
        h.div.class("sight-frame journal-frame").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
        h.div.class("journal-shell").children(
          h.div.class("journal-nav").children(
            h.button.class("identity instrument cockpit-home").attrs({ type: "button", "aria-label": "Home" }).on("click", M.Home()).children(identity()),
            h.span.class("journal-nav-index").children(h.i, "LOCAL OBSERVATION RECORD"),
            m.phase === "Summary" && button("← Flight report", M.CloseJournal(), "journal-home"),
          ),
          h.header.class("journal-banner instrument").children(
            h.div.children(h.span.class("channel").children("PERSONAL SKY ARCHIVE"),
              h.h1.ref(JournalFocus).attrs({ id: "journal-title", tabindex: "-1" }).children("ASTRADEX"),
              h.p.children("A field journal of the sky you’ve explored."),
              h.div.class("journal-summary").attr("aria-live", "polite").children(
                h.span.children(number.format(discoveries), discoveryLabel),
                h.span.children(number.format(entries.length), attemptLabel),
              ),
            ),
          ),
          h.div.class("journal-controls instrument").children(
            h.label.children("Sort by",
              h.select.attr("aria-label", "Sort journal").value(m.journalSort).on("change", ({ value }) => {
                const sort = decodeJournalSort(value)
                if (Option.isSome(sort)) return M.SortJournal({ sort: sort.value })
                return M.Done()
              }).children(...JournalSort.literals.map(sort => h.option.attr("value", sort).children(sortLabels[sort]))),
            ),
            pressedButton(h, M.GroupJournal(), m.journalGrouped).children("Group by constellation"),
            h.span.class("journal-feed-context").children(`DSS2 · ${journalSkyPreviewWidthDeg}° · north up`),
          ),
          (m.journal?.storage === "memory" || !!m.journal?.sessionOnly) && h.p.class("journal-notice").attr("role", "status")
            .children("Browser storage is unavailable for some records. Session-only attempts won’t survive a reload."),
          !!m.journal?.skipped && h.p.class("journal-notice").children("Unreadable entries were skipped."),
          m.journalReviewFailed && h.p.class("journal-notice").attr("role", "status").children("The original observation is unavailable for that attempt."),
          m.journalWriteFailed && h.p.class("journal-notice").children("A completed attempt could not be added to the journal."),
          m.journalLoading && h.p.class("journal-empty instrument").attr("role", "status").children("Reading your journal…"),
          !m.journalLoading && !entries.length && h.div.class("journal-empty instrument").children(
            h.strong.children("No observations logged yet"),
            h.p.children("Complete a round to add your first observation. Unplayed targets stay hidden.")),
          !m.journalLoading && !!entries.length && (m.journalGrouped
            && h.div.children(...groupJournal(entries).map(group => h.section.key(group.constellation).class("journal-group")
              .children(h.h2.children(group.constellation), journalList(group.entries))))
            || journalList(entries)),
        ),
      ),
      flight && !observation && h.div.class("atlas-refining")
        .attrs({ role: "status", "aria-atomic": "true", "data-detail": m.detailStatus,
          "data-sky-loading": yes(pendingSky.length > 0), title: pendingSky.join(", ") || undefined }).children(
          skyStatus && (pendingSky.length > 0 || m.detailStatus === "refining") && h.i.attr("aria-hidden", "true"),
          skyStatus && h.span.children(skyStatus)),
      flight && h.a.class("survey-credit").attrs({
        href: "https://aladin.cds.unistra.fr/AladinLite/", target: "_blank", rel: "noreferrer",
      }).children("ALADIN LITE · MAP CREDITS"),
    )
    return skyGame
  },
})
}

return Effect.gen(function*() {
  controls = yield* Effect.acquireRelease(
    Effect.sync(() => bindMotionControls(app, sky.current)),
    binding => Effect.sync(binding.destroy),
  )
  yield* audio.bind(app, `${BASE}audio/hymn-to-the-dawn-loop.mp3`, state => events.dispatchEvent(new CustomEvent("music", { detail: state })))
  yield* Effect.acquireRelease(
    Effect.sync(() => bindSurveyReorder(app, (id, index) => events.dispatchEvent(new CustomEvent("survey-move", { detail: { id, index } })))),
    stop => Effect.sync(stop),
  )
  yield* Effect.acquireRelease(Effect.sync(() => bindJournalPreviews(app, previews)), stop => Effect.sync(stop))
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    cancelAnimationFrame(labelFrame)
    cancelAnimationFrame(overlayFrame)
    if (preferenceTimer) {
      clearTimeout(preferenceTimer)
      storeOverlays()
    }
  }))
  const pageExit = Effect.callback<void>((resume, signal) => {
    function onHide(event: PageTransitionEvent) {
      controls?.stop()
      clueView.stop()
      if (event.persisted) return
      window.removeEventListener("pagehide", onHide)
      resume(Effect.void)
    }
    window.addEventListener("pagehide", onHide, { signal })
  })
  yield* Effect.raceFirst(Layer.launch(BrowserHost.mount(makeGame(journal), {}, app)), pageExit)
})
}

const app = document.getElementById("app")
const dependencies = Layer.mergeAll(
  CatalogReader.browser(BASE),
  Layer.mergeAll(SkySession.layer(), JournalSkyPreviews.layer()).pipe(Layer.provide(SurveyReader.layer())),
  ClueView.live,
  AudioBinding.live.pipe(Layer.provideMerge(BrowserPreferences.live)),
  ObservationJournalLive,
)
Effect.gen(function*() {
  if (!app) return yield* Effect.logError("The application root is missing.")
  yield* mountGame(app, yield* CatalogReader, yield* BrowserPreferences, yield* SkySession,
    yield* ClueView, yield* AudioBinding, yield* ObservationJournal, yield* JournalSkyPreviews)
}).pipe(Effect.scoped, Effect.provide(dependencies), Effect.runFork)

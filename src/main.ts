import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Option, Queue, Result, Schema, Stream } from "effect"
import { type Atlas, type SkyDetailStatus, type SkyMotion, type SkyOcclusion } from "./atlas.js"
import type { SimbadStatus } from "./simbad.js"
import { formatDistance, galactic, landmarks, maxLog, minLog, score, scoreDirection, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, type Observation, type Point } from "./catalog.js"
import { createFlight, FlightSeed, listSources, normalizeSources, TelescopeSource, TelescopeSources } from "./flight.js"
import { BrowserRouter } from "./browser-router.js"
import { createFlightSnapshots, type FlightSnapshotSlot } from "./flight-snapshots.js"
import type { Route } from "./routes.js"
import { astrodexScoreHash, summarizeAstrodex } from "./astrodex-summary.js"
import { defaultExploreView, encodeExploreView, type ExploreCamera, type ExploreView } from "./explore-view.js"
import { createGallery, loadGalleryRegistration, type GalleryItem } from "./gallery-data.js"
import { galleryDetail } from "./gallery-detail.js"
import { bindGalleryOriginal, galleryOriginal } from "./gallery-original.js"
import { parseGalleryId, type GalleryId } from "./gallery-id.js"
import { creditSections } from "./credits.js"
import { defaultSurveyFilters, SurveyCoverage, SurveyDetail, SurveyFilters, surveyMatchesFilters, SurveyWavelength } from "./survey-filters.js"
import { skySurveys, type SkyImageryBackdropStatus } from "./imagery-layers.js"
import { bindJournalPreviews, journalCard, thumbnail } from "./journal-view.js"
import { JournalSkyPreviews, journalSkyPreviewWidthDeg } from "./journal-sky-previews.js"
import { reconstructSavedAttempt } from "./saved-attempt.js"
import { acceptRangeInput, initialRange, lockedGuess } from "./lock.js"
import { BrowserPreferences } from "./browser-preferences.js"
import { AudioBinding, ClueView, nextBrowserFrame, SkySession } from "./browser-services.js"
import { CatalogReader } from "./catalog-reader.js"
import { loadMosaicImage, type MosaicBoard } from "./mosaic.js"
import { bindMotionControls } from "./motion-controls.js"
import { musicControl, MusicState } from "./music.js"
import { groupJournal, JournalEntry, JournalReveal, JournalSort, JournalThumbnail, journalThumbnail,
  ObservationJournal, ObservationJournalLive } from "./observation-journal.js"
import { opticZoomStep } from "./optics.js"
import { compareReveal, renderRangeDiagram } from "./range-diagram.js"
import { DifficultySchema as Difficulty, difficultyLabels, requiresDistance } from "./sky-difficulty.js"
import { formatSeparation, skyProjections, targetImageRoll } from "./sky-geometry.js"
import { type mountSkyLabels } from "./sky-labels.js"
import { activeSurveys, bindSurveyReorder, completeSurveyOrder, decodePreferences, defaults, editSurvey, ImageryStatuses, LayerName, lightStackLimit,
  moveSurvey, noCatalogLayers, Opacity, OverlayPreferences, projectionCopy, ProjectionId, SkyLayers, storagePreferences,
  SurveyHints, SurveyId, surveySettingsKey } from "./sky-preferences.js"
import { SurveyReader } from "./survey.js"
import { actionButton, controlGroup, pressedButton } from "./ui-controls.js"
import { bindCockpitDropdowns, cockpitDropdown } from "./cockpit-dropdown.js"
import "../vendor/eva-modern/primitives.css"
import "./style.css"
import "./cockpit-dropdown.css"
import "./gallery-original.css"

const Mode = Schema.Literals(["Observation", "Guess"])
const Inspector = Schema.NullOr(Schema.Literals(["surveys", "overlays", "projection"]))
const BackdropStatus = Schema.Literals(["off", "loading", "ready", "unavailable"]) satisfies Schema.Codec<SkyImageryBackdropStatus>
const DetailStatus = Schema.Literals(["idle", "refining", "resolution-limit"]) satisfies Schema.Codec<SkyDetailStatus>
const CatalogStatus = Schema.Literals(["off", "zoom-in", "loading", "ready", "limited", "empty", "unavailable"]) satisfies Schema.Codec<SimbadStatus>
const Tour = Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8])
const Camera = Schema.Literals(["target", "guess", "field", "reset", "reveal", "north"])
const BlendStatus = Schema.Literals(["loading", "image", "preview", "refining", "detail", "unavailable"])
const BlendPhase = Schema.Literals(["Guessing", "Reveal", "Review"])
const blendReady = (status: typeof BlendStatus.Type) => status !== "loading" && status !== "unavailable"
function comparisonStatus(status: import("./sky-comparison.js").ComparisonDetailStatus): typeof BlendStatus.Type {
  if (status === "loading") return "refining"
  return status
}
function comparisonNotice(status: typeof BlendStatus.Type) {
  if (status === "preview") return "Observation preview"
  if (status === "refining") return "Loading image detail…"
  if (status === "detail") return "Higher detail visible"
  return ""
}
const AimPose = Schema.Struct({ center: Coordinate, horizontalFov: Schema.Finite.check(Schema.isGreaterThan(0)),
  roll: Schema.Finite, projection: ProjectionId })
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, direction: Schema.Number,
  range: Schema.NullOr(Schema.Struct({ points: Schema.Number, guessLy: Schema.Number })),
})
const LockDraft = Schema.Struct({ result: RoundResult, revealedAt: Schema.String })
const FlightStats = Schema.Struct({ count: Schema.Int, sum: Schema.Int, best: Schema.Int })
const HistoryRound = Schema.Struct({ name: Schema.String, index: Schema.Int, score: Schema.Int })
const FlightCheckpoint = Schema.Struct({
  version: Schema.Literal(1), seed: FlightSeed, sources: TelescopeSources, difficulty: Difficulty,
  stats: FlightStats, history: Schema.Array(HistoryRound).check(Schema.isMaxLength(20)),
  round: Schema.NullOr(Schema.Struct({
    observationId: Schema.String, attemptId: Schema.String,
    pin: Schema.NullOr(Coordinate), pinRotation: Schema.optionalKey(Schema.Finite), aim: Schema.optionalKey(AimPose),
    range: Schema.Struct({ log: Schema.Finite, accepted: Schema.Boolean }),
    result: Schema.NullOr(RoundResult), lockDraft: Schema.optionalKey(LockDraft), sessionOnly: Schema.optionalKey(Schema.Boolean),
    hint: Schema.Int, started: Schema.Finite,
  })),
})
const JournalListing = Schema.Struct({
  entries: Schema.Array(JournalEntry), storage: Schema.Literals(["indexeddb", "memory"]),
  skipped: Schema.Int, sessionOnly: Schema.Int,
})
const noStats = { count: 0, sum: 0, best: 0 }
const Model = Schema.Struct({
  phase: Schema.Literals(["Loading", "Select", "Guessing", "Reveal", "Review", "Summary", "SharedScore", "Explore", "Gallery", "Credits", "Error"]),
  mode: Mode, error: Schema.String, atlas: Schema.Boolean, atlasError: Schema.Boolean,
  catalog: Catalog, round: Schema.NullOr(Round), romanCrop: Schema.Boolean, index: Schema.Number,
  result: Schema.NullOr(RoundResult), stats: FlightStats, history: Schema.Array(HistoryRound), pin: Schema.Option(Coordinate),
  aim: Schema.NullOr(AimPose), legacyAimCenter: Schema.NullOr(Coordinate), legacyAimRoll: Schema.NullOr(Schema.Finite),
  lockDraft: Schema.NullOr(LockDraft), lockRequest: Schema.String, sessionOnly: Schema.Boolean,
  attemptId: Schema.String, journalThumb: Schema.NullOr(JournalThumbnail), flightId: Schema.String,
  routeNotice: Schema.String, sharedScore: Schema.NullOr(Schema.Struct({
    totalScore: Schema.Int, possibleScore: Schema.Int, attempts: Schema.Int, discoveries: Schema.Int,
  })), shareLink: Schema.String, shareNotice: Schema.String, pendingAttempt: Schema.String,
  journalOpen: Schema.Boolean, journalSort: JournalSort, journalGrouped: Schema.Boolean,
  journalReadId: Schema.Int, journalLoading: Schema.Boolean, journalWriteFailed: Schema.Boolean,
  journal: Schema.NullOr(JournalListing),
  reviewing: Schema.NullOr(JournalEntry), reviewOrigin: Schema.Literals(["Select", "Summary"]),
  journalReviewFailed: Schema.Boolean,
  sources: Schema.Array(TelescopeSource), availableSources: Schema.Array(TelescopeSource),
  range: Schema.Struct({ log: Schema.Number, accepted: Schema.Boolean }),
  missingGuess: Schema.Struct({ range: Schema.Boolean }),
  hint: Schema.Number, hintsOpen: Schema.Boolean, galactic: Schema.Boolean,
  started: Schema.Number, now: Schema.Number, tour: Tour,
  science: Schema.Boolean,
  difficulty: Difficulty, seed: Schema.String,
  overlays: OverlayPreferences, inspector: Inspector, expanded: Schema.Boolean,
  soloSurvey: Schema.NullOr(SurveyId), imageryStatuses: ImageryStatuses, surveyHints: SurveyHints, backdropStatus: BackdropStatus,
  surveyDetails: Schema.NullOr(SurveyId),
  surveyFilters: SurveyFilters, expandedSurveys: Schema.Array(SurveyId), exploreMarker: Schema.NullOr(Coordinate),
  exploreLocationError: Schema.String, exploreCenter: Coordinate,
  photo: Schema.Literals(["Loading", "Ready", "Error"]), photoRequest: Schema.Number, photoAttempt: Schema.Number,
  blendStatus: BlendStatus, blendOpacity: Schema.Number, blendAdded: Schema.Boolean,
  galleryId: Schema.String, galleryPeek: Schema.Boolean, galleryShelfOpen: Schema.Boolean, galleryOriginalOpen: Schema.Boolean,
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
  BlendReady: { request: Schema.Number, phase: BlendPhase, status: BlendStatus },
  BlendChanged: { request: Schema.Number, phase: BlendPhase, value: Schema.Number },
  ToggleGuessBlend: {},
  OpenGallery: {}, GallerySelect: { id: Schema.String }, GalleryTarget: {}, GalleryPeek: {}, GalleryShelf: {},
  GalleryOriginalOpen: {}, GalleryOriginalClose: {},
  GalleryReady: { request: Schema.Number, status: BlendStatus },
  GalleryOpacity: { request: Schema.Number, value: Schema.Number }, ShareGallery: {},
  ToggleInspector: { inspector: Schema.Literals(["surveys", "overlays", "projection"]) },
  DismissInspector: { outside: Schema.optionalKey(Schema.Boolean) }, ChooseProjection: { id: ProjectionId },
  ToggleSurvey: { id: SurveyId }, RetrySurvey: { id: SurveyId }, SoloSurvey: { id: SurveyId },
  ToggleSurveyDetails: { id: SurveyId },
  CompareSurveys: {}, MoveSurvey: { id: SurveyId, index: Schema.Int }, ResetOverlays: {}, ResetSurveys: {},
  SurveyOpacity: { id: SurveyId, value: Opacity }, GridOpacity: { value: Opacity },
  ImageryChanged: { statuses: ImageryStatuses }, BackdropChanged: { status: BackdropStatus }, Escape: {},
  SurveyHintsChanged: { hints: SurveyHints },
  Mode: { mode: Mode }, Swap: {}, Frame: {}, ExploreMarker: { point: Coordinate },
  Range: { value: Schema.Number }, SetRange: {},
  Zoom: { scale: Schema.Number }, Camera: { action: Camera },
  Fit: { fill: Schema.Boolean }, Science: {},
  MusicChanged: { state: MusicState },
  ToggleCamera: {}, ResultDetails: {}, DetailChanged: { status: DetailStatus }, CatalogChanged: { status: CatalogStatus },
  OpenJournal: {}, CloseJournal: {}, GroupJournal: {}, SortJournal: { sort: JournalSort },
  ReviewAttempt: { attemptId: Schema.String, readId: Schema.optionalKey(Schema.Int) }, BackToJournal: {},
  RouteChanged: {}, OpenExplore: {}, ShareScore: {}, ShareExplore: {}, DismissExploreShare: {}, ShareDone: { url: Schema.String, copied: Schema.Boolean },
  ExploreLocate: {}, ClearExploreMarker: {}, FilterSurveys: { filters: SurveyFilters },
  ExploreCenter: { point: Coordinate },
  JournalRead: { id: Schema.Int, listing: JournalListing },
  JournalWrite: { request: Schema.String, outcome: Schema.Literals(["indexeddb", "memory", "invalid"]) },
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
  journal: ObservationJournal["Service"], previews: JournalSkyPreviews["Service"], router: BrowserRouter["Service"]) {
const checkpoints = createFlightSnapshots(FlightCheckpoint)
const roundSlot = (index: number): FlightSnapshotSlot => ({ kind: "round", roundIndex: index })
function persistAim(flightId: string, index: number, pose: ExploreCamera) {
  const slot = roundSlot(index)
  const saved = checkpoints.load(flightId, slot)
  if (saved.status !== "ready" || !saved.snapshot.round || saved.snapshot.round.result || saved.snapshot.round.lockDraft) return
  checkpoints.save(flightId, slot, { ...saved.snapshot, round: { ...saved.snapshot.round, aim: pose } })
}
function flushAim(m: Model) {
  if (m.phase !== "Guessing" || !m.atlas || m.lockDraft || m.result) return
  const pose = sky.current()?.readCameraPose()
  if (pose) persistAim(m.flightId, m.index, pose)
}
let exploreView: ExploreView | undefined
let exploreTimeout = 0
let exploreHash = ""
let gallery = createGallery([], [])
let gallerySelection: { id: GalleryId; opacity: number } | undefined
function cancelExploreWrite() {
  clearTimeout(exploreTimeout)
  exploreTimeout = 0
}
function flushExplore() {
  cancelExploreWrite()
  if (!exploreView || exploreHash !== window.location.hash) return
  const camera = sky.current()?.readExploreCamera() ?? exploreView.camera
  exploreView = { ...exploreView, camera, overlays: { ...exploreView.overlays, projection: camera.projection } }
  const route: Route = gallerySelection && { kind: "gallery", itemId: gallerySelection.id,
    opacity: gallerySelection.opacity, view: exploreView } || { kind: "explore", view: exploreView }
  if (gallerySelection || !app.querySelector("main[data-phase=Gallery]")) {
    if (navigate(route, "replace")) exploreHash = window.location.hash
  }
  events.dispatchEvent(new CustomEvent("explore-center", { detail: camera.center }))
}
function updateExplore(changes: Partial<ExploreView>) {
  if (!exploreView) return
  exploreView = { ...exploreView, ...changes }
  if (!exploreTimeout) exploreTimeout = window.setTimeout(flushExplore, 150)
}
function navigate(route: Route, mode: "push" | "replace" = "push") {
  if (mode === "push" && route.kind !== "explore") flushExplore()
  return Effect.runSync(router.navigate(route, mode).pipe(Effect.match({ onFailure: () => false, onSuccess: () => true })))
}
function playRoute(m: Model, view: "observation" | "guess" | "reveal"): Route {
  return { kind: "play", flightId: m.flightId, roundIndex: m.index, view }
}
function saveCheckpoint(m: Model, slot: FlightSnapshotSlot) {
  const sources = selectedSources(m)
  if (Option.isNone(sources)) return
  const { round, stats, history, seed, difficulty, attemptId, pin, range, result, lockDraft, sessionOnly, hint, started,
    legacyAimCenter, legacyAimRoll } = m
  const previous = slot.kind === "round" && checkpoints.load(m.flightId, slot)
  const aim = lockDraft && m.aim || previous && previous.status === "ready" && previous.snapshot.round?.attemptId === attemptId &&
    previous.snapshot.round.aim || m.aim
  checkpoints.save(m.flightId, slot, { version: 1, seed, difficulty, sources: sources.value, stats, history,
    round: slot.kind === "round" && round && { observationId: round.id, attemptId,
      pin: Option.getOrNull(pin) ?? (!aim && legacyAimCenter || null), ...(aim && { aim }),
      ...(!aim && legacyAimRoll !== null && { pinRotation: legacyAimRoll }),
      range, result, ...(lockDraft && { lockDraft }), ...(sessionOnly && { sessionOnly }), hint, started } || null })
}
function saveRound(m: Model) { saveCheckpoint(m, roundSlot(m.index)) }
function navigateMode(m: Model, mode: Model["mode"], replace = false) {
  if (m.phase !== "Guessing") return
  flushAim(m)
  saveRound(m)
  navigate(playRoute(m, mode === "Guess" && "guess" || "observation"), replace && "replace" || "push")
}
const readLocation = Command.make("ReadLocation", {}, () => Effect.succeed(M.RouteChanged()))
const readAttempt = Command.make("ReadAttempt", { args: { attemptId: Schema.String, readId: Schema.Int } }, args =>
  Effect.succeed(M.ReviewAttempt(args)))
const copyLink = Command.make("CopyLink", { args: { url: Schema.String } }, ({ url }) => Effect.tryPromise({
  try: () => navigator.clipboard.writeText(url), catch: error => error,
}).pipe(Effect.match({ onFailure: () => M.ShareDone({ url, copied: false }), onSuccess: () => M.ShareDone({ url, copied: true }) })))
function absoluteLink(hash: string) {
  const url = new URL(hash, window.location.href)
  url.search = ""
  url.username = ""
  url.password = ""
  return url.href
}
const restoreScienceFocus = Command.make("RestoreScienceFocus", {}, () => Effect.sync(() => {
  for (const trigger of app.querySelectorAll<HTMLButtonElement>(".science-action, .science-action-mobile")) {
    if (trigger.getClientRects().length) { trigger.focus(); break }
  }
  return M.Done()
}))
let boards: readonly MosaicBoard[] = []
let flightCache: { catalog: Model["catalog"]; key: string; flight: ReturnType<typeof createFlight> } | undefined
function observationAt(catalog: Model["catalog"], seed: string, sources: typeof TelescopeSources.Type, index: number) {
  const key = `${seed}/${sources.join(",")}`
  if (!flightCache || flightCache.catalog !== catalog || flightCache.key !== key) {
    flightCache = { catalog, key, flight: createFlight(catalog, boards, seed, sources) }
  }
  return Result.flatMap(flightCache.flight, flight => flight.round(index))
}
const resetRound = { pin: Option.none<Point>(), aim: null, legacyAimCenter: null, legacyAimRoll: null,
  range: initialRange, result: null, hint: 0, hintsOpen: false, science: false,
  blendStatus: "loading", blendOpacity: 0, blendAdded: false,
  attemptId: "", journalThumb: null, lockDraft: null, lockRequest: "", sessionOnly: false, journalWriteFailed: false,
  missingGuess: { range: false }, cameraOpen: false, resultOpen: false, inspector: null, surveyDetails: null, started: 0, now: 0 } satisfies Partial<Model>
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
const LockFocus = Html.ref("lock", "button")
const GuideFocus = Html.ref("guide", "button")
const CameraFocus = Html.ref("camera", "button")
const ShareViewFocus = Html.ref("share-view", "button")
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
const GalleryFocus = Html.ref("gallery", "h1")
const CreditsFocus = Html.ref("credits", "h1")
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
  !m.lockRequest && (m.lockDraft !== null || m.result !== null || m.atlas && m.photo === "Ready")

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
const occlusionSelector = ".pip-hit, .pip-size, .pilot, .coordinate-ribbon, .flight-head > *, .explore-head, .explore-location, .explore-share, .gallery-shelf, .gallery-detail, .utility > *, .help-tools > *, .field-label, .lock-console, .result-console, .science-drawer, .aim, .photo-status, .tour-tip, .survey-credit"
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
function applyExploreOverlays(target: Atlas, view: ExploreView) {
  target.setImageryLayers(activeSurveys(view.overlays.surveys, view.solo))
  target.setGrid(view.overlays.layers.grid, view.overlays.gridOpacity)
  target.setProjection(view.overlays.projection)
  target.setSimbadVisible(view.overlays.layers.simbad)
}
const setOverlays = Command.make("SetOverlays", { args: { preferences: OverlayPreferences, solo: Schema.NullOr(SurveyId) } },
  ({ preferences, solo }) => Effect.sync(() => {
    if (exploreView) {
      updateExplore({ overlays: preferences, solo })
      const atlas = sky.current()
      if (atlas && exploreView) applyExploreOverlays(atlas, exploreView)
      return M.Done()
    }
    if (wantedOverlays !== preferences) {
      wantedOverlays = preferences
      clearTimeout(preferenceTimer)
      preferenceTimer = window.setTimeout(storeOverlays, 140)
    }
    soloSurvey = solo
    if (!overlayFrame) overlayFrame = requestAnimationFrame(() => {
      overlayFrame = 0
      const atlas = sky.current()
        if (atlas && !exploreView) applyOverlays(atlas)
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
function mountAtlas(binding?: { round: Observation; difficulty: typeof Difficulty.Type; seed: string }) {
  return sky.mount(({ startAtlas, boundary, mountLabels }) => {
    const host = document.getElementById("atlas")
    if (!host) return Result.fail(new Error("Missing sky mount."))
    const atlas = startAtlas(host, boundary, readout, point =>
      events.dispatchEvent(new CustomEvent("explore-marker", { detail: point })),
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
      if (binding) {
        applyOverlays(atlas)
        atlas.round(binding.round, binding)
        atlas.setSimbadVisible(wantedLayers.simbad)
      } else if (exploreView) {
        const initial = exploreView
        applyExploreOverlays(atlas, initial)
        atlas.setExploreMarker(initial.marker)
        if (app.querySelector("main[data-phase=Gallery]")) atlas.restoreCameraPose(initial.camera)
        else atlas.restoreExploreCamera(initial.camera)
        let initialReading = true
        stops.push(atlas.subscribeExploreCamera(camera => {
          if (initialReading) {
            initialReading = false
            if (app.querySelector("main[data-phase=Gallery]")) return
          }
          if (!exploreView) return
          const previous = exploreView.camera
          if (camera.center[0] === previous.center[0] && camera.center[1] === previous.center[1] &&
              camera.horizontalFov === previous.horizontalFov && camera.roll === previous.roll && camera.projection === previous.projection) return
          updateExplore({ camera })
        }))
      }
      let aimTimer = 0
      const flush = () => {
        clearTimeout(aimTimer)
        aimTimer = 0
        const view = app.querySelector("main[data-phase=Guessing][data-atlas-ready]")
        const location = router.current()
        if (atlas !== sky.current() || !(view instanceof HTMLElement) || location.kind === "invalid") return
        const route = location.route
        if (route.kind !== "play" || route.view === "reveal" || view.dataset["flightId"] !== route.flightId ||
          view.dataset["roundIndex"] !== String(route.roundIndex)) return
        const pose = atlas.readCameraPose()
        if (pose) persistAim(route.flightId, route.roundIndex, pose)
      }
      stops.push(atlas.subscribeCameraPose(() => {
        clearTimeout(aimTimer)
        aimTimer = window.setTimeout(flush, 200)
      }))
      window.addEventListener("pagehide", flush)
      stops.push(() => {
        clearTimeout(aimTimer)
        window.removeEventListener("pagehide", flush)
      })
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
  )
}
const boot = Command.make("Boot", { args: { round: Round, difficulty: Difficulty, seed: Schema.String } }, mountAtlas)
const bootExplore = Command.make("BootExplore", {}, () => mountAtlas())
function galleryPose(item: GalleryItem, current: ExploreCamera): ExploreCamera {
  const observation = item.round.observation
  return { ...current, center: observation.center, roll: targetImageRoll(observation.imageUpPositionAngleDeg) ?? 0,
    horizontalFov: Math.min(100, Math.max(.00015, 2.8 * Math.hypot(...observation.fovDeg))) }
}
const frameGallery = Command.make("FrameGallery", { args: { id: Schema.String, preserveScale: Schema.Boolean } }, ({ id, preserveScale }) =>
  Effect.sync(() => {
    const atlas = sky.current(), item = gallery.select(id)
    if (!atlas || !item || gallerySelection?.id !== item.id) return M.Done()
    const current = atlas.readCameraPose()
    if (current) {
      const pose = preserveScale && { ...current, center: item.round.observation.center } || galleryPose(item, current)
      atlas.restoreCameraPose(pose)
      atlas.refreshReadings()
      updateExplore({ camera: atlas.readExploreCamera() ?? pose })
    }
    return M.Done()
  }))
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
  else if (action === "reveal" || action === "target") {
    yield* nextBrowserFrame
    const blocks: SkyOcclusion[] = []
    // Measure the expanded result space without opening Details or moving the sky on a toggle.
    for (const panel of document.querySelectorAll(`${occlusionSelector}, .result-layout-reserve`)) {
      const r = panel.getBoundingClientRect()
      if (!r.width || !r.height) continue
      blocks.push([r.left - 8, r.top - 8, r.right + 8, r.bottom + 8])
    }
    const view = app.querySelector("main")
    if (savedAttempt && view?.dataset["attemptId"] !== savedAttempt) return M.Done()
    if (atlas === sky.current()) {
      if (action === "target") atlas?.target(blocks)
      else atlas?.reveal(blocks, Boolean(savedAttempt))
    }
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
function observationComparison(request: number, phase: typeof BlendPhase.Type) {
  return Stream.callback<Message>(queue => Effect.gen(function*() {
    const atlas = sky.current()
    const clue = clueView.decodedClue(request)
    const current = () => {
      const view = app.querySelector("main")
      return atlas === sky.current() && view?.dataset["phase"] === phase &&
        view.dataset["photoRequest"] === String(request) && clue === clueView.decodedClue(request)
    }
    const publish = (status: typeof BlendStatus.Type) => {
      if (current()) Queue.offerUnsafe(queue, M.BlendReady({ request, phase, status }))
    }
    if (!atlas || !clue) {
      publish("unavailable")
      return
    }
    let placement: import("./sky-comparison.js").ComparisonPlacement | undefined
    if (phase !== "Guessing") {
      const registration = yield* Effect.tryPromise(() => import("./observation-registration.js"))
      if (!current()) return
      const result = registration.revealObservationRegistration(clue.round)
      if (result.status !== "verified") {
        publish("unavailable")
        return
      }
      placement = (u, v) => registration.projectObservationUv(result.transform, u, v)
    }
    const renderer = yield* Effect.tryPromise(() => import("./sky-comparison.js"))
    if (!current()) return
    let detailed = phase === "Guessing" && clue.detailedCrop?.() || undefined
    const source = detailed || clue.round.kind === "mosaic" && renderer.comparisonCrop(clue.image, clue.round.crop.bounds) || clue.image
    if (clue.round.kind === "mosaic" && source === clue.image) {
      publish("unavailable")
      return
    }
    const mounted = phase === "Guessing" && atlas.mountGuessed(renderer.mountSkyComparison) ||
      phase !== "Guessing" && atlas.mountRegistered(renderer.mountSkyComparison)
    if (!mounted) {
      publish("unavailable")
      return
    }
    yield* Effect.addFinalizer(() => Effect.sync(mounted.dispose))
    if (placement) mounted.layer.setPlacement(placement)
    if (!mounted.layer.setSource(source)) {
      mounted.dispose()
      publish("unavailable")
      return
    }
    const unavailable = () => {
      mounted.dispose()
      publish("unavailable")
    }
    let opacity = 0
    const applyOpacity = (value: number) => {
      if (!current() || !Number.isFinite(value)) return
      if (phase === "Guessing" && value > 0 && opacity === 0 && !detailed) {
        detailed = clue.detailedCrop?.()
        if (detailed && mounted.layer.setSource(detailed)) publish("image")
      }
      if (!mounted.layer.setOpacity(value / 100)) {
        unavailable()
        return
      }
      opacity = value
      Queue.offerUnsafe(queue, M.BlendChanged({ request, phase, value }))
    }
    const input = (event: Event) => {
      const field = event.target
      const id = phase === "Guessing" && "guess-observation-blend" || "observation-blend"
      if (event.isTrusted && field instanceof HTMLInputElement && field.id === id) applyOpacity(field.valueAsNumber)
    }
    const listener = new AbortController()
    yield* Effect.addFinalizer(() => Effect.sync(() => listener.abort()))
    app.addEventListener("input", input, { capture: true, signal: listener.signal })
    if (phase === "Guessing") events.addEventListener("guess-blend", event => {
      if (event instanceof CustomEvent && typeof event.detail === "number") applyOpacity(event.detail)
    }, { signal: listener.signal })
    if (clue.round.kind === "catalog") clue.image.addEventListener("load", () => {
      const uri = clue.image.currentSrc
      clue.image.decode().then(() => {
        if (!listener.signal.aborted && current() && clue.image.currentSrc === uri && !mounted.layer.setSource(clue.image)) unavailable()
      }).catch(() => {
        if (!listener.signal.aborted && current() && clue.image.currentSrc === uri) unavailable()
      })
    }, { signal: listener.signal })
    if (clue.round.kind === "mosaic" && phase !== "Guessing") {
      mounted.layer.setDetail({ kind: "mosaic", board: clue.round.board, bounds: clue.round.crop.bounds },
        status => publish(comparisonStatus(status)))
    } else publish(clue.round.kind === "mosaic" && !detailed && "preview" || "image")
  }).pipe(Effect.catch(() => Effect.sync(() => {
    Queue.offerUnsafe(queue, M.BlendReady({ request, phase, status: "unavailable" }))
  }))))
}
const setGuessBlend = Command.make("SetGuessBlend", { args: { value: Schema.Finite } }, ({ value }) => Effect.sync(() => {
  events.dispatchEvent(new CustomEvent("guess-blend", { detail: value }))
  return M.Done()
}))
const setGalleryBlend = Command.make("SetGalleryBlend", { args: { value: Schema.Finite } }, ({ value }) => Effect.sync(() => {
  events.dispatchEvent(new CustomEvent("gallery-blend", { detail: value }))
  return M.Done()
}))
const setGalleryOriginalVisible = Command.make("SetGalleryOriginalVisible", { args: { visible: Schema.Boolean } }, ({ visible }) => Effect.sync(() => {
  events.dispatchEvent(new CustomEvent("gallery-original-visibility", { detail: visible }))
  return M.Done()
}))
function galleryComparison(id: string, request: number, initialOpacity: number) {
  return Stream.callback<Message>(queue => Effect.gen(function*() {
    const item = gallery.select(id), atlas = sky.current()
    if (!item || !atlas) return
    const current = () => gallerySelection?.id === item.id && sky.current() === atlas &&
      !!app.querySelector(`main[data-phase=Gallery][data-photo-request="${request}"]`)
    const publish = (status: typeof BlendStatus.Type) => {
      if (current()) Queue.offerUnsafe(queue, M.GalleryReady({ request, status }))
    }
    const registration = yield* Effect.tryPromise(() => loadGalleryRegistration(item))
    if (!current()) return
    if (registration.status !== "verified") {
      publish("unavailable")
      return
    }
    const renderer = yield* Effect.tryPromise(() => import("./sky-comparison.js"))
    const project = yield* Effect.tryPromise(() => import("./observation-registration.js"))
    const entry = item.round
    const source = yield* Effect.tryPromise(async signal => {
      if (entry.kind === "mosaic") {
        const decoded = await loadMosaicImage(entry.board, signal)
        if (Result.isFailure(decoded)) return undefined
        if (item.kind === "mosaic-board") return decoded.success
        return renderer.comparisonCrop(decoded.success, entry.crop.bounds)
      }
      const image = new Image()
      image.src = frameSource(entry.observation)
      const clear = () => image.removeAttribute("src")
      signal.addEventListener("abort", clear, { once: true })
      try {
        await image.decode()
        if (!signal.aborted) return image
      } finally {
        signal.removeEventListener("abort", clear)
      }
      return undefined
    })
    if (!current()) return
    const mounted = source && atlas.mountRegistered(renderer.mountSkyComparison)
    if (!mounted) {
      publish("unavailable")
      return
    }
    yield* Effect.addFinalizer(() => Effect.sync(mounted.dispose))
    mounted.layer.setPlacement((u, v) => project.projectObservationUv(registration.transform, u, v))
    if (!mounted.layer.setSource(source) || !mounted.layer.setOpacity(initialOpacity / 100)) {
      mounted.dispose()
      publish("unavailable")
      return
    }
    let originalOpen = !!app.querySelector("dialog[data-gallery-original]")
    mounted.layer.setDetailVisible(!originalOpen)
    const updateDetail = (status: import("./sky-comparison.js").ComparisonDetailStatus) => publish(comparisonStatus(status))
    if (entry.kind === "mosaic") {
      if (item.kind === "mosaic-window") mounted.layer.setDetail({
        kind: "mosaic", board: entry.board, bounds: entry.crop.bounds,
      }, updateDetail)
      else mounted.layer.setDetail({ kind: "mosaic", board: entry.board }, updateDetail)
    } else {
      const detail = galleryDetail(entry.observation, BASE)
      if (detail) mounted.layer.setDetail(detail, updateDetail)
      else publish("image")
    }
    const apply = (value: number) => {
      if (!current()) return false
      if (mounted.layer.setOpacity(value / 100)) return true
      mounted.dispose()
      publish("unavailable")
      return false
    }
    const listener = new AbortController()
    yield* Effect.addFinalizer(() => Effect.sync(() => listener.abort()))
    app.addEventListener("input", event => {
      const field = event.target
      if (!event.isTrusted || !(field instanceof HTMLInputElement) || field.id !== "gallery-observation-blend") return
      const value = field.valueAsNumber
      if (!Number.isFinite(value)) return
      mounted.layer.setDetailVisible(!originalOpen)
      if (apply(value)) Queue.offerUnsafe(queue, M.GalleryOpacity({ request, value }))
    }, { capture: true, signal: listener.signal })
    events.addEventListener("gallery-blend", event => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "number" || !current()) return
      if (event.detail <= 0) mounted.layer.setDetailVisible(false)
      if (apply(event.detail) && event.detail > 0) mounted.layer.setDetailVisible(!originalOpen)
    }, { signal: listener.signal })
    events.addEventListener("gallery-original-visibility", event => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "boolean" || !current()) return
      originalOpen = event.detail
      mounted.layer.setDetailVisible(!originalOpen)
    }, { signal: listener.signal })
  }).pipe(Effect.catch(() => Effect.sync(() => Queue.offerUnsafe(queue, M.GalleryReady({ request, status: "unavailable" }))))))
}
const warmCamera = Command.make("WarmCamera", {}, () => sky.warm.pipe(Effect.ignore, Effect.as(M.Done())))
const syncAtlas = Command.make("SyncAtlas", { args: {
  round: Schema.optionalKey(Round), point: Schema.optionalKey(Coordinate),
  aim: Schema.optionalKey(AimPose), legacyAimCenter: Schema.optionalKey(Coordinate), legacyAimRoll: Schema.optionalKey(Schema.Finite),
  difficulty: Schema.optionalKey(Difficulty), seed: Schema.optionalKey(Schema.String),
} }, ({ round, point, aim, legacyAimCenter, legacyAimRoll, difficulty, seed }) => Effect.sync(() => {
  const atlas = sky.current()
  if (round && difficulty && seed) atlas?.round(round, { difficulty, seed })
  if (point) atlas?.place(point)
  if (aim) atlas?.restoreCameraPose(aim)
  else if (legacyAimCenter) {
    const pose = atlas?.readCameraPose()
    if (pose) atlas?.restoreCameraPose({ ...pose, center: legacyAimCenter, roll: legacyAimRoll ?? pose.roll })
  }
  return M.Done()
}))
function aimArgs(m: Pick<Model, "aim" | "legacyAimCenter" | "legacyAimRoll">) {
  return { ...(m.aim && { aim: m.aim }), ...(m.legacyAimCenter && { legacyAimCenter: m.legacyAimCenter }),
    ...(m.legacyAimRoll !== null && { legacyAimRoll: m.legacyAimRoll }) }
}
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
  1: ["Tap Guess to aim at the sky", "Open the sky map using this preview."],
  2: ["Read the clues", "Open Hints for up to two clues, including the constellation."],
  3: ["Aim the sky frame", "Drag to steer, pinch or scroll to zoom, and roll to align the field. The center of the frame is your aim."],
  4: ["Explore projection", "Try another projection to see the sky drawn differently without changing where you aim."],
  5: ["Explore overlays", "Try the Coordinate grid switch. Markings sit above the imagery."],
  6: ["Explore surveys", "Try a survey switch or its Opacity slider. Fainter layers let imagery underneath show through."],
  7: ["Estimate distance from Earth", "Move the slider to set your estimate, or select Use preview to keep the starting distance."],
  8: ["Lock your guess", "Lock Coordinates uses the center of the sky frame and your distance estimate."],
}
const tourLast = 8
const tourInspectors: Partial<Record<Step, typeof Inspector.Type>> = { 4: "projection", 5: "overlays", 6: "surveys" }
const opposite = (mode: Model["mode"]) => {
  if (mode === "Guess") return "Observation"
  return "Guess"
}
const isFlight = (m: Model) => m.phase === "Guessing" || m.phase === "Reveal" || m.phase === "Review"
const visibleLayers = (m: Model) => {
  if (m.phase === "Explore" || m.phase === "Gallery") return m.overlays.layers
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

const decodeJournalTelescope = Schema.decodeUnknownOption(TelescopeSource)
const sortLabels = { newest: "Newest first", oldest: "Oldest first", "best-sky": "Best sky accuracy", "worst-sky": "Worst sky accuracy" }
const makeGame = (journal: ObservationJournal["Service"]) => {
  const readJournal = Command.make("ReadJournal", { args: { id: Schema.Int, sort: JournalSort } }, ({ id, sort }) =>
    journal.list(sort).pipe(Effect.map(listing => M.JournalRead({ id, listing }))))
  const writeJournal = Command.make("WriteJournal", { args: { request: Schema.String, reveal: JournalReveal } }, ({ request, reveal }) =>
    journal.record(reveal).pipe(Effect.match({
      onFailure: () => M.JournalWrite({ request, outcome: "invalid" }),
      onSuccess: value => M.JournalWrite({ request, outcome: value.storage }),
    })))
  return Html.component({ name: "AstroGuessr", model: Model, message: M }).make({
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
    journalLoading: false, journal: null,
    reviewing: null, reviewOrigin: "Select", journalReviewFailed: false,
    flightId: "", routeNotice: "", sharedScore: null, shareLink: "", shareNotice: "", pendingAttempt: "",
    surveyFilters: defaultSurveyFilters, expandedSurveys: [], exploreMarker: null, exploreLocationError: "", exploreCenter: [0, 0],
    galleryId: "", galleryPeek: false, galleryShelfOpen: true, galleryOriginalOpen: false,
    music: "Off",
    }).run(load.make())
  },
  update: {
    Loaded: ($, { rounds, seed }) => {
      const sources = listSources(rounds, boards)
      if (!sources.length) return $.evolve({ phase: "Error", error: "No telescope observations were available." })
      gallery = createGallery(rounds, boards)
      return $.evolve({ phase: "Select", catalog: rounds, seed, sources: savedSources(sources), availableSources: sources })
        .run(warmCamera.make(), readLocation.make())
    },
    RouteChanged: $ => {
      const m = $.model
      if (m.phase === "Loading") return m
      flushAim(m)
      const location = router.current()
      cancelExploreWrite()
      if (exploreView) sky.clear()
      exploreView = undefined
      exploreHash = ""
      gallerySelection = undefined
      const leaving = { ...resetRound, phase: "Select", mode: "Observation", round: null,
        ...noHistory, index: 0, expanded: false, tour: 0, journalOpen: false, reviewing: null, pendingAttempt: "",
        photo: "Loading", photoRequest: m.photoRequest + 1, photoAttempt: 0, routeNotice: "",
        journalReviewFailed: false, sharedScore: null, shareLink: "", shareNotice: "", flightId: "",
        difficulty: savedDifficulty(), sources: savedSources(m.availableSources), seed: newSeed(),
        atlas: !!sky.current(), atlasError: false, overlays: wantedOverlays, soloSurvey,
        surveyFilters: defaultSurveyFilters, expandedSurveys: [], exploreMarker: null, exploreLocationError: "",
        galactic: false, galleryId: "", galleryPeek: false, galleryShelfOpen: true, galleryOriginalOpen: false } satisfies Partial<Model>
      const cleanup = [stopMotion.make(), discardPhoto.make(), setLabels.make({ layers: noLayers })]
      const unavailable = "This flight page isn’t available in this browser."
      if (location.kind === "invalid") return $.evolve({ ...leaving, routeNotice: "This AstroGuessr address is invalid." })
        .run(...cleanup, HtmlCommand.focus(SelectFocus, done))
      const route = location.route
      if (route.kind === "home") return $.evolve(leaving).run(...cleanup, HtmlCommand.focus(SelectFocus, done))
      if (route.kind === "credits") return $.evolve({ ...leaving, phase: "Credits" })
        .run(...cleanup, HtmlCommand.focus(CreditsFocus, done))
      if (route.kind === "gallery") {
        const item = route.itemId && gallery.select(route.itemId) || undefined
        const baseView = route.view ?? defaultExploreView
        const camera = !route.view && item && galleryPose(item, baseView.camera) || baseView.camera
        exploreView = { ...baseView, camera, marker: null, inspector: null, cameraOpen: false }
        exploreHash = window.location.hash
        if (item) gallerySelection = { id: item.id, opacity: route.opacity ?? 50 }
        sky.clear()
        return $.evolve({ ...leaving, phase: "Gallery", mode: "Guess", atlas: false,
          galleryId: item?.id ?? "", blendOpacity: gallerySelection?.opacity ?? 0,
          routeNotice: route.itemId && !item && "This observation is not in the Gallery." || "",
          overlays: { ...baseView.overlays, projection: camera.projection }, soloSurvey: baseView.solo,
          surveyFilters: baseView.filters, expandedSurveys: baseView.expandedSurveys, exploreCenter: camera.center,
          imageryStatuses: {}, surveyHints: {}, backdropStatus: "off", detailStatus: "idle", catalogStatus: "off",
        }).run(...cleanup, setLabels.make({ layers: baseView.overlays.layers }), bootExplore.make(), HtmlCommand.focus(GalleryFocus, done))
      }
      if (route.kind === "score") return $.evolve({ ...leaving, phase: "SharedScore", sharedScore: route.summary })
        .run(...cleanup, HtmlCommand.focus(SummaryFocus, done))
      if (route.kind === "explore") {
        sky.clear()
        exploreView = route.view
        exploreHash = window.location.hash
        return $.evolve({ ...leaving, phase: "Explore", mode: "Guess", atlas: false,
          overlays: route.view.overlays, soloSurvey: route.view.solo, inspector: route.view.inspector,
          expandedSurveys: route.view.expandedSurveys, cameraOpen: route.view.cameraOpen,
          exploreMarker: route.view.marker, surveyFilters: route.view.filters, exploreCenter: route.view.camera.center,
          imageryStatuses: {}, surveyHints: {}, backdropStatus: "off", detailStatus: "idle", catalogStatus: "off" })
          .run(stopMotion.make(), discardPhoto.make(), updateFrame.make({ galactic: false }), setLabels.make({ layers: route.view.overlays.layers }),
            bootExplore.make(), HtmlCommand.focus(SkyFocus, done))
      }
      if (route.kind === "astrodex" || route.kind === "attempt") {
        const id = m.journalReadId + 1
        const returnFlightId = route.kind === "attempt" && route.returnFlightId
        const report = returnFlightId && checkpoints.load(returnFlightId, { kind: "report" })
        const origin = report && report.status === "ready" && report.snapshot.round === null && report.snapshot
        const attemptId = route.kind === "attempt" && route.attemptId || ""
        return $.evolve({ ...leaving, ...(origin && { ...origin, phase: "Summary", flightId: returnFlightId || "" }), round: null,
          journalOpen: true, journalSort: route.sort, journalGrouped: route.grouped, journalLoading: true,
          journalReadId: id, pendingAttempt: attemptId })
          .run(...cleanup, readJournal.make({ id, sort: route.sort }), HtmlCommand.focus(JournalFocus, done))
      }
      if (route.kind === "report") {
        const saved = checkpoints.load(route.flightId, { kind: "report" })
        if (saved.status !== "ready" || saved.snapshot.round !== null || saved.snapshot.stats.count < 1) {
          return $.evolve({ ...leaving, routeNotice: unavailable }).run(...cleanup, HtmlCommand.focus(SelectFocus, done))
        }
        return $.evolve({ ...leaving, ...saved.snapshot, round: null, flightId: route.flightId, phase: "Summary" })
          .run(...cleanup, HtmlCommand.focus(SummaryFocus, done))
      }
      const saved = checkpoints.load(route.flightId, roundSlot(route.roundIndex))
      if (saved.status !== "ready" || !saved.snapshot.round) {
        return $.evolve({ ...leaving, routeNotice: unavailable }).run(...cleanup, HtmlCommand.focus(SelectFocus, done))
      }
      const { round: state, seed, difficulty, sources, stats, history } = saved.snapshot
      const selected = observationAt(m.catalog, seed, sources, route.roundIndex)
      if (Result.isFailure(selected) || selected.success.observation.id !== state.observationId ||
        route.view === "reveal" && (!state.pin || !state.result) || state.lockDraft && (!state.pin || state.result)) {
        return $.evolve({ ...leaving, routeNotice: unavailable }).run(...cleanup, HtmlCommand.focus(SelectFocus, done))
      }
      const entry = selected.success
      const round = entry.observation, index = route.roundIndex, request = m.photoRequest + 1
      const phase = route.view === "reveal" && "Reveal" || "Guessing"
      const mode = route.view === "observation" && "Observation" || "Guess"
      const bound = { round, difficulty, seed }
      const pin = Option.fromNullOr((state.lockDraft || state.result) && state.pin || null)
      const savedAim = { aim: state.aim ?? null, legacyAimCenter: state.pin, legacyAimRoll: state.pinRotation ?? null }
      const update = $.evolve({ ...leaving, phase, mode, flightId: route.flightId, round, index, seed, difficulty, sources, stats, history,
        pin, ...savedAim, range: state.range, result: state.result,
        lockDraft: state.lockDraft ?? null, sessionOnly: state.sessionOnly ?? false,
        hint: state.hint, started: state.started, now: Date.now(),
        attemptId: state.attemptId, journalThumb: journalThumbnail(entry), romanCrop: entry.kind === "mosaic", photoRequest: request })
      const focus = route.view === "reveal" && RevealFocus || (mode === "Guess" && SkyFocus || OpticFocus)
      const labels = setLabels.make({ layers: visibleLayers({ ...m, phase, mode }) })
      if (!leaving.atlas) return update.run(stopMotion.make(), labels, boot.make(bound),
        decodePhoto.make({ ...photoArgs(m, sources, request, index), seed }), HtmlCommand.focus(focus, done))
      return update.run(stopMotion.make(), labels, syncAtlas.make({ ...bound, ...(phase === "Guessing" && aimArgs(savedAim)) }),
        ...(phase === "Reveal" && Option.isSome(pin) && [syncAtlas.make({ point: pin.value })] || []),
        ...(phase === "Reveal" && [steer.make({ action: "reveal" })] || []),
        decodePhoto.make({ ...photoArgs(m, sources, request, index), seed }), HtmlCommand.focus(focus, done))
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
      const next = { phase: "Guessing", round, romanCrop: entry.kind === "mosaic", tour,
        attemptId: crypto.randomUUID(), flightId: crypto.randomUUID(), journalThumb: journalThumbnail(entry),
        photo: "Loading", photoRequest: request, photoAttempt: 0 } satisfies Partial<Model>
      const checkpoint = { ...m, ...next }
      saveRound(checkpoint)
      navigate(playRoute(checkpoint, "observation"))
      const update = $.evolve(next)
      const roundArgs = { round, difficulty: m.difficulty, seed: m.seed }
      const commands = [m.atlas && syncAtlas.make(roundArgs) || boot.make(roundArgs), decodePhoto.make(photoArgs(m, sources.value, request, 0))]
      if (tour === 1) return update.run(...commands, HtmlCommand.focus(PipFocus, done))
      return update.run(...commands, HtmlCommand.focus(OpticFocus, done))
    },
    Home: $ => {
      const m = $.model
      flushAim(m)
      navigate({ kind: "home" })
      if (m.phase === "SharedScore" || m.phase === "Explore" || m.phase === "Gallery" || m.phase === "Error" || m.routeNotice) {
        return $.run(readLocation.make())
      }
      if (m.journalOpen && m.phase === "Select") {
        return $.evolve({ journalOpen: false }).run(HtmlCommand.focus(SelectFocus, done))
      }
      if (!isFlight(m) && m.phase !== "Summary") return m
      return $.evolve({
        ...resetRound, ...noHistory, phase: "Select", mode: "Observation", index: 0, expanded: false, round: null, romanCrop: false, seed: newSeed(),
        tour: 0, photo: "Loading", photoAttempt: 0, photoRequest: m.photoRequest + 1, journalOpen: false, reviewing: null, flightId: "",
        difficulty: savedDifficulty(), sources: savedSources(m.availableSources),
      }).run(stopMotion.make(), setLabels.make({ layers: noLayers }), discardPhoto.make(), HtmlCommand.focus(SelectFocus, done))
    },
    OpenJournal: $ => {
      const m = $.model
      if (m.journalOpen || (m.phase !== "Select" && m.phase !== "Summary")) return m
      const id = m.journalReadId + 1
      navigate({ kind: "astrodex", sort: m.journalSort, grouped: m.journalGrouped })
      return $.evolve({ journalOpen: true, journalLoading: true, journalReadId: id, journalReviewFailed: false })
        .run(readJournal.make({ id, sort: m.journalSort }), HtmlCommand.focus(JournalFocus, done))
    },
    CloseJournal: $ => {
      const m = $.model
      if (!m.journalOpen) return m
      let focus = LaunchJournalFocus
      if (m.phase === "Summary") {
        focus = ReportJournalFocus
        navigate({ kind: "report", flightId: m.flightId })
      } else navigate({ kind: "home" })
      return $.evolve({ journalOpen: false, pendingAttempt: "" }).run(HtmlCommand.focus(focus, done))
    },
    ReviewAttempt: ($, { attemptId, readId }) => {
      const m = $.model
      if (!m.journalOpen || (m.phase !== "Select" && m.phase !== "Summary")) return m
      if (readId !== undefined && (readId !== m.journalReadId || m.pendingAttempt !== attemptId)) return m
      const entry = m.journal?.entries.find(item => item.attemptId === attemptId)
      if (!entry) return $.evolve({ journalReviewFailed: true, pendingAttempt: "" })
      const saved = reconstructSavedAttempt(entry, m.catalog, boards)
      if (saved.status !== "ready") return $.evolve({ journalReviewFailed: true, pendingAttempt: "" })
      if (m.pendingAttempt !== attemptId) navigate({ kind: "attempt", attemptId, sort: m.journalSort, grouped: m.journalGrouped,
        ...(m.phase === "Summary" && { returnFlightId: m.flightId }) })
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
        expanded: false, tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0, journalReviewFailed: false, pendingAttempt: "" })
      return update.run(stopMotion.make(), setLabels.make({ layers: m.overlays.layers }),
        m.atlas && syncAtlas.make({ ...bound, point: entry.guess.point }) || boot.make(bound),
        decodeReviewPhoto.make({ request, entry, catalog: m.catalog, retry: 0 }), HtmlCommand.focus(RevealFocus, done),
        ...(m.atlas && [steer.make({ action: "reveal", savedAttempt: entry.attemptId })] || []))
    },
    BackToJournal: $ => {
      const m = $.model
      if (!m.reviewing || m.phase !== "Review") return m
      navigate({ kind: "astrodex", sort: m.journalSort, grouped: m.journalGrouped })
      return $.evolve({ ...resetRound, phase: m.reviewOrigin, mode: "Observation", reviewing: null,
        round: null, romanCrop: false, expanded: false, photoRequest: m.photoRequest + 1 })
        .run(stopMotion.make(), discardPhoto.make(), setLabels.make({ layers: noLayers }),
          restoreJournal.make({ attemptId: m.reviewing.attemptId }))
    },
    GroupJournal: $ => {
      const m = $.model
      navigate({ kind: "astrodex", sort: m.journalSort, grouped: !m.journalGrouped }, "replace")
      return $.evolve({ journalGrouped: !m.journalGrouped, shareLink: "", shareNotice: "" })
    },
    SortJournal: ($, { sort }) => {
      const m = $.model
      if (!m.journalOpen || sort === m.journalSort) return m
      const id = m.journalReadId + 1
      navigate({ kind: "astrodex", sort, grouped: m.journalGrouped }, "replace")
      return $.evolve({ journalSort: sort, journalLoading: true, journalReadId: id }).run(readJournal.make({ id, sort }))
    },
    JournalRead: ($, { id, listing }) => {
      if (!$.model.journalOpen || $.model.journalReadId !== id) return $.model
      const update = $.evolve({ journal: listing, journalLoading: false })
      if ($.model.pendingAttempt) return update.run(readAttempt.make({ attemptId: $.model.pendingAttempt, readId: id }))
      return update
    },
    ShareScore: $ => {
      const m = $.model
      if (!m.journalOpen || m.journalLoading) return m
      const hash = astrodexScoreHash(summarizeAstrodex(m.journal?.entries ?? []))
      if (!hash) return $.evolve({ shareNotice: "This score could not be shared." })
      const url = absoluteLink(hash)
      return $.evolve({ shareLink: url, shareNotice: "" }).run(copyLink.make({ url }))
    },
    ShareDone: ($, { url, copied }) => {
      if ($.model.shareLink !== url) return $.model
      return $.evolve({ shareNotice: copied && "Link copied." || "Copy the link below." })
    },
    OpenExplore: $ => {
      if (!navigate({ kind: "explore", view: defaultExploreView })) return $.model
      return $.run(readLocation.make())
    },
    OpenGallery: $ => {
      if (!navigate({ kind: "gallery" })) return $.model
      return $.run(readLocation.make())
    },
    GalleryShelf: $ => $.evolve({ galleryShelfOpen: !$.model.galleryShelfOpen }),
    GallerySelect: ($, { id }) => {
      const m = $.model
      if (m.phase !== "Gallery" || !exploreView) return m
      const valid = parseGalleryId(id), item = valid && gallery.select(valid)
      if (!item) return m
      if (id === m.galleryId) return $.run(frameGallery.make({ id, preserveScale: false }))
      const camera = galleryPose(item, sky.current()?.readCameraPose() ?? exploreView.camera)
      exploreView = { ...exploreView, camera }
      gallerySelection = { id: item.id, opacity: 50 }
      cancelExploreWrite()
      if (navigate({ kind: "gallery", itemId: item.id }, "replace")) exploreHash = window.location.hash
      return $.evolve({ galleryId: item.id, photoRequest: m.photoRequest + 1, blendStatus: "loading",
        blendOpacity: 50, galleryPeek: false, routeNotice: "" }).run(frameGallery.make({ id, preserveScale: false }))
    },
    GalleryTarget: $ => {
      if ($.model.phase !== "Gallery" || !$.model.galleryId) return $.model
      return $.run(frameGallery.make({ id: $.model.galleryId, preserveScale: true }))
    },
    GalleryOriginalOpen: $ => {
      const m = $.model
      if (m.phase !== "Gallery" || !m.galleryId || m.galleryOriginalOpen) return m
      return $.evolve({ galleryOriginalOpen: true }).run(stopMotion.make(), setGalleryOriginalVisible.make({ visible: true }))
    },
    GalleryOriginalClose: $ => {
      if ($.model.phase !== "Gallery" || !$.model.galleryOriginalOpen) return $.model
      return $.evolve({ galleryOriginalOpen: false }).run(setGalleryOriginalVisible.make({ visible: false }))
    },
    GalleryReady: ($, { request, status }) => {
      if ($.model.phase !== "Gallery" || $.model.photoRequest !== request) return $.model
      return $.evolve({ blendStatus: status })
    },
    GalleryOpacity: ($, { request, value }) => {
      if ($.model.phase !== "Gallery" || $.model.photoRequest !== request || !gallerySelection) return $.model
      gallerySelection = { ...gallerySelection, opacity: value }
      updateExplore({})
      return $.evolve({ blendOpacity: value, galleryPeek: false })
    },
    GalleryPeek: $ => {
      const m = $.model
      if (m.phase !== "Gallery" || !blendReady(m.blendStatus)) return m
      return $.evolve({ galleryPeek: !m.galleryPeek }).run(setGalleryBlend.make({ value: m.galleryPeek && m.blendOpacity || 0 }))
    },
    ShareGallery: $ => {
      if ($.model.phase !== "Gallery" || !gallerySelection) return $.model
      flushExplore()
      const url = absoluteLink(window.location.hash)
      return $.evolve({ shareLink: url, shareNotice: "" }).run(copyLink.make({ url }))
    },
    ShareExplore: $ => {
      flushExplore()
      if (!exploreView) return $.model
      const url = absoluteLink(`#/explore?${encodeExploreView(exploreView)}`)
      return $.evolve({ shareLink: url, shareNotice: "" }).run(copyLink.make({ url }))
    },
    DismissExploreShare: $ => $.evolve({ shareLink: "", shareNotice: "" }).run(HtmlCommand.focus(ShareViewFocus, done)),
    ExploreLocate: $ => {
      if (!exploreView) return $.model
      const raField = document.getElementById("explore-ra"), decField = document.getElementById("explore-dec")
      if (!(raField instanceof HTMLInputElement) || !(decField instanceof HTMLInputElement)) return $.model
      const ra = raField.valueAsNumber, dec = decField.valueAsNumber
      if (!Number.isFinite(ra) || ra < 0 || ra >= 360 || !Number.isFinite(dec) || Math.abs(dec) > 90) {
        return $.evolve({ exploreLocationError: "Enter RA from 0 to less than 360° and Dec from −90 to 90°." })
      }
      const atlas = sky.current()
      if (atlas) {
        const current = atlas.readExploreCamera() ?? exploreView.camera
        atlas.restoreExploreCamera({ ...current, center: [ra, dec] })
        updateExplore({ camera: atlas.readExploreCamera() ?? current })
      }
      return $.evolve({ exploreLocationError: "" })
    },
    ClearExploreMarker: $ => {
      if (!exploreView) return $.model
      sky.current()?.setExploreMarker(null)
      updateExplore({ marker: null })
      return $.evolve({ exploreMarker: null })
    },
    ExploreCenter: ($, { point }) => {
      const m = $.model
      if (m.phase !== "Explore" || point[0] === m.exploreCenter[0] && point[1] === m.exploreCenter[1]) return m
      return $.evolve({ exploreCenter: point })
    },
    FilterSurveys: ($, { filters }) => {
      updateExplore({ filters })
      return $.evolve({ surveyFilters: filters })
    },
    JournalWrite: ($, { request, outcome }) => {
      const m = $.model
      const location = router.current()
      if (m.phase !== "Guessing" || request !== m.lockRequest || !m.round || !m.lockDraft || location.kind === "invalid" ||
        location.route.kind !== "play" || location.route.flightId !== m.flightId || location.route.roundIndex !== m.index ||
        location.route.view !== "guess" || Option.isNone(m.pin)) return m
      if (outcome === "invalid") return $.evolve({ lockRequest: "", journalWriteFailed: true }).run(HtmlCommand.focus(LockFocus, done))
      const revealed = { ...recordResult(m, m.round, m.index, m.lockDraft.result), phase: "Reveal", mode: "Guess", tour: 0,
        lockRequest: "", lockDraft: null, sessionOnly: outcome === "memory", hintsOpen: false, inspector: null,
        cameraOpen: false, resultOpen: false, blendStatus: "loading", blendOpacity: 0, blendAdded: false } satisfies Partial<Model>
      saveRound({ ...m, ...revealed })
      navigate(playRoute(m, "reveal"))
      return $.evolve(revealed).run(stopMotion.make(), setLabels.make({ layers: noLayers }),
        syncAtlas.make({ point: m.pin.value }), steer.make({ action: "reveal" }),
        saveTour.make(), HtmlCommand.focus(RevealFocus, done))
    },
    Photo: ($, { request, ready }) => {
      const m = $.model
      if (m.photoRequest !== request || m.photo !== "Loading") return m
      if (!ready) return $.evolve({ photo: "Error" })
      if (m.phase !== "Guessing") return $.evolve({ photo: "Ready" })
      if (m.started) return $.evolve({ photo: "Ready" })
      const start = Date.now()
      saveRound({ ...m, started: start })
      return $.evolve({ photo: "Ready", started: start, now: start })
    },
    BlendReady: ($, { request, phase, status }) => {
      const m = $.model
      if (m.photoRequest !== request || m.phase !== phase) return m
      if (status === "unavailable") return $.evolve({ blendStatus: status, blendAdded: false, blendOpacity: 0 })
      return $.evolve({ blendStatus: status })
    },
    BlendChanged: ($, { request, phase, value }) => {
      const m = $.model
      if (m.photoRequest !== request || m.phase !== phase) return m
      return $.evolve({ blendOpacity: value })
    },
    RetryPhoto: $ => {
      const m = $.model
      const retry = m.photoAttempt + 1
      if (m.reviewing && m.photo === "Error") {
        const request = m.photoRequest + 1
        return $.evolve({ photo: "Loading", photoRequest: request, photoAttempt: retry, blendStatus: "loading", blendOpacity: 0 })
          .run(decodeReviewPhoto.make({ request, entry: m.reviewing, catalog: m.catalog, retry }))
      }
      const sources = selectedSources(m)
      if (m.photo !== "Error" || Option.isNone(sources)) return m
      const request = m.photoRequest + 1
      return $.evolve({ photo: "Loading", photoRequest: request, photoAttempt: retry, blendStatus: "loading", blendOpacity: 0, blendAdded: false })
        .run(decodePhoto.make(photoArgs(m, sources.value, request, m.index, retry)))
    },
    Failed: ($, { error }) => {
      const location = router.current()
      if (location.kind !== "invalid" && location.route.kind === "credits") {
        return $.evolve({ phase: "Credits" }).run(HtmlCommand.focus(CreditsFocus, done))
      }
      return $.evolve({ phase: "Error", error })
    },
    AtlasReady: $ => {
      const m = $.model
      const update = $.evolve({ atlas: true, atlasError: false })
      if (m.phase === "Guessing") return update.run(syncAtlas.make(aimArgs(m)))
      if (m.phase !== "Reveal" && m.phase !== "Review") return update
      const reveal = steer.make({ action: "reveal", savedAttempt: m.reviewing?.attemptId })
      if (Option.isSome(m.pin)) return update.run(syncAtlas.make({ point: m.pin.value }), reveal)
      return update.run(steer.make({ action: "reveal" }))
    },
    AtlasFailed: $ => $.evolve({ atlasError: true, detailStatus: "idle", catalogStatus: "off" }),
    Retry: $ => {
      if (($.model.phase === "Explore" || $.model.phase === "Gallery") && $.model.atlasError) {
        return $.evolve({ atlasError: false }).run(bootExplore.make())
      }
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
    ToggleCamera: $ => {
      const cameraOpen = !$.model.cameraOpen || ($.model.phase === "Explore" || $.model.phase === "Gallery") && !!$.model.inspector
      updateExplore({ cameraOpen, inspector: null })
      const update = $.evolve({ cameraOpen, hintsOpen: false, inspector: null })
        .run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) }))
      if (!cameraOpen) return update.run(HtmlCommand.focus(CameraFocus, done))
      return update
    },
    ResultDetails: $ => {
      const m = $.model
      if (m.phase !== "Reveal" && m.phase !== "Review") return m
      return $.evolve({ resultOpen: !m.resultOpen, cameraOpen: false, science: false })
    },
    ToggleGuessBlend: $ => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess" || m.lockDraft ||
        !blendReady(m.blendStatus)) return m
      const blendAdded = !m.blendAdded
      return $.evolve({ blendAdded }).run(setGuessBlend.make({ value: blendAdded && 60 || 0 }))
    },
    Mode: ($, { mode }) => {
      if (!isFlight($.model) || mode === $.model.mode || $.model.lockRequest) return $.model
      navigateMode($.model, mode)
      const update = $.evolve({ mode, inspector: null })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess" && $.model.tour === 1) return $.evolve({ mode, inspector: null, tour: 2 })
        .run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(HintFocus, done))
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Swap: $ => {
      if (!isFlight($.model) || $.model.lockRequest) return $.model
      const mode = opposite($.model.mode)
      navigateMode($.model, mode)
      const update = $.evolve({ mode, inspector: null })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess" && $.model.tour === 1) return $.evolve({ mode, inspector: null, tour: 2 })
        .run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(HintFocus, done))
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Expand: $ => $.evolve({ expanded: !$.model.expanded }).run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    ToggleInspector: ($, { inspector }) => {
      const next = $.model.inspector !== inspector && inspector || null
      updateExplore({ inspector: next, cameraOpen: false })
      return $.evolve({ inspector: next, cameraOpen: false, hintsOpen: false, surveyDetails: null })
        .run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) }))
    },
    DismissInspector: ($, { outside }) => {
      const m = $.model
      if (!m.inspector) return m
      updateExplore({ inspector: null })
      const closed = $.evolve({ inspector: null, surveyDetails: null })
      if (outside) return closed
      return closed.run(HtmlCommand.focus(InspectorFocus[m.inspector], done))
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
    ToggleSurveyDetails: ($, { id }) => {
      const m = $.model
      if (m.phase !== "Explore") return $.evolve({ surveyDetails: m.surveyDetails !== id && id || null })
      const expandedSurveys = m.expandedSurveys.includes(id) && m.expandedSurveys.filter(item => item !== id) ||
        [...m.expandedSurveys, id]
      updateExplore({ expandedSurveys })
      return $.evolve({ expandedSurveys })
    },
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
      if (m.inspector) {
        updateExplore({ inspector: null })
        return $.evolve({ inspector: null, surveyDetails: null }).run(HtmlCommand.focus(InspectorFocus[m.inspector], done))
      }
      if (m.science) return $.evolve({ science: false }).run(restoreScienceFocus.make())
      if (m.hintsOpen) return $.evolve({ hintsOpen: false }).run(HtmlCommand.focus(HintFocus, done))
      if (m.cameraOpen) {
        updateExplore({ cameraOpen: false })
        return $.evolve({ cameraOpen: false }).run(stopMotion.make(), HtmlCommand.focus(CameraFocus, done))
      }
      if ((m.phase === "Explore" || m.phase === "Gallery") && m.shareLink) {
        return $.evolve({ shareLink: "", shareNotice: "" }).run(HtmlCommand.focus(ShareViewFocus, done))
      }
      return m
    },
    ExploreMarker: ($, { point }) => {
      if ($.model.phase !== "Explore") return $.model
      sky.current()?.setExploreMarker(point)
      updateExplore({ marker: point })
      return $.evolve({ exploreMarker: point })
    },
    Range: ($, { value }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess" || m.result || m.lockDraft || !requiresDistance(m.difficulty) || !Number.isFinite(value)) return m
      const range = acceptRangeInput(m.range, value)
      saveRound({ ...m, range })
      return $.evolve({ range, missingGuess: { ...m.missingGuess, range: false } })
    },
    SetRange: $ => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess" || m.result || m.lockDraft || !requiresDistance(m.difficulty) || m.range.accepted) return m
      const range = { ...m.range, accepted: true }
      const confirmed = { range, missingGuess: { ...m.missingGuess, range: false } }
      saveRound({ ...m, range })
      if (m.tour === 7) return $.evolve({ ...confirmed, tour: 8 }).run(HtmlCommand.focus(LockFocus, done))
      return $.evolve(confirmed).run(HtmlCommand.focus(RangeFocus, done))
    },
    Frame: $ => {
      const galactic = !$.model.galactic
      return $.evolve({ galactic }).run(updateFrame.make({ galactic }))
    },
    Hint: $ => {
      const m = $.model
      if (m.lockDraft || m.result) return m
      const hint = Math.min(m.hint + 1, 2)
      if (m.phase === "Guessing") saveRound({ ...m, hint })
      return $.evolve({ hintsOpen: true, hint }).run(setLabels.make({ layers: visibleLayers(m) }))
    },
    ToggleHints: $ => {
      const m = $.model
      const update = $.evolve({ hintsOpen: !m.hintsOpen, inspector: null })
      const labels = setLabels.make({ layers: visibleLayers(m) })
      if (m.hintsOpen) return update.run(labels, HtmlCommand.focus(HintFocus, done))
      return update.run(labels)
    },
    Tick: $ => $.evolve({ now: Date.now() }),
    Zoom: ($, { scale }) => $.run(zoomOptics.make({ scale })),
    Camera: ($, { action }) => {
      if ($.model.mode !== "Guess" || !$.model.atlas) return $.model
      if (exploreView && action === "reset") {
        const camera = { ...defaultExploreView.camera, projection: $.model.overlays.projection }
        sky.current()?.restoreExploreCamera(camera)
        updateExplore({ camera })
        return $.model
      }
      return $.run(steer.make({ action, savedAttempt: $.model.reviewing?.attemptId }))
    },
    Fit: ($, { fill }) => $.run(fitOptics.make({ fill })),
    Science: $ => {
      const m = $.model
      if (m.science) return $.evolve({ science: false }).run(restoreScienceFocus.make())
      return $.evolve({ science: true, cameraOpen: false, inspector: null, hintsOpen: false })
    },
    TourStart: $ => {
      if ($.model.phase !== "Guessing" || $.model.lockDraft || $.model.result) return $.model
      navigateMode($.model, "Observation", true)
      return $.evolve({ mode: "Observation", tour: 1, hintsOpen: false, inspector: null, cameraOpen: false })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(PipFocus, done))
    },
    TourStep: ($, { direction }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.tour === 0 || m.lockRequest) return m
      if (direction === "next" && m.tour === tourLast) {
        return $.evolve({ tour: 0, inspector: null }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
      }
      let delta = direction === "previous" && -1 || 1
      if (!requiresDistance(m.difficulty) && m.tour + delta === 7) delta *= 2
      const tour = Tour.literals[m.tour + delta]
      if (!tour) return m
      const mode = tour === 1 && "Observation" || "Guess"
      if (mode !== m.mode) navigateMode(m, mode, true)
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
      if (m.result) {
        navigate(playRoute(m, "reveal"))
        return $.evolve({ phase: "Reveal", mode: "Guess" }).run(stopMotion.make(), setLabels.make({ layers: noLayers }),
          ...(Option.isSome(m.pin) && [syncAtlas.make({ point: m.pin.value })] || []),
          steer.make({ action: "reveal" }), HtmlCommand.focus(RevealFocus, done))
      }
      const distanceRequired = requiresDistance(m.difficulty)
      if (!m.lockDraft && distanceRequired && !m.range.accepted) {
        return $.evolve({ missingGuess: { range: true }, inspector: null, cameraOpen: false, hintsOpen: false })
          .run(HtmlCommand.focus(RangeFocus, done))
      }
      const atlas = sky.current()
      atlas?.stopMotion()
      const pose = !m.lockDraft && atlas?.readCameraPose() || undefined
      const pin = m.lockDraft && Option.getOrUndefined(m.pin) || pose?.center
      if (!pin) return m
      const telescope = decodeJournalTelescope(round.telescope)
      if (!m.journalThumb || Option.isNone(telescope)) return $.evolve({ journalWriteFailed: true })
      let lockDraft = m.lockDraft
      if (!lockDraft) {
        const guess = distanceRequired && lockedGuess(Option.some(pin), m.range)
        const directional = scoreDirection(round, pin)
        const range = guess && { points: score(round, pin, guess.lightYears).distance, guessLy: guess.lightYears } || null
        lockDraft = { result: { ...directional, range }, revealedAt: new Date().toISOString() }
      }
      const { result, revealedAt } = lockDraft
      const common = { attemptId: m.attemptId, revealedAt, difficulty: m.difficulty,
        telescope: telescope.value, observation: { id: round.id, name: round.name }, thumbnail: m.journalThumb }
      const request = crypto.randomUUID()
      // Persist the exact lock before the asynchronous write so an explicit retry cannot re-score it.
      const locked = { pin: Option.some(pin), lockDraft, aim: pose ?? m.aim }
      saveRound({ ...m, ...locked })
      const update = $.evolve({ ...locked, lockRequest: request, journalWriteFailed: false })
      if (result.range) return update.run(stopMotion.make(), writeJournal.make({ request, reveal: { ...common, mode: "sky-and-distance",
        target: { point: round.center, distanceLy: round.distanceLy }, guess: { point: pin, distanceLy: result.range.guessLy },
        score: { direction: result.direction, distance: result.range.points },
      } }))
      return update.run(stopMotion.make(), writeJournal.make({ request, reveal: { ...common, mode: "sky-only",
        target: { point: round.center }, guess: { point: pin }, score: { direction: result.direction },
      } }))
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
      const saved = checkpoints.load(m.flightId, roundSlot(index))
      if (saved.status === "ready") {
        navigate(playRoute({ ...m, index }, "observation"))
        return $.run(readLocation.make())
      }
      const next = { ...resetRound, phase: "Guessing", mode: "Observation", index, round, romanCrop: entry.kind === "mosaic",
        attemptId: crypto.randomUUID(), journalThumb: journalThumbnail(entry),
        tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0 } satisfies Partial<Model>
      const checkpoint = { ...m, ...next }
      saveRound(checkpoint)
      navigate(playRoute(checkpoint, "observation"))
      return $.evolve(next)
        .run(stopMotion.make(), syncAtlas.make({ round, difficulty: m.difficulty, seed: m.seed }),
          decodePhoto.make(photoArgs(m, sources.value, request, index)), HtmlCommand.focus(OpticFocus, done))
    },
    Finish: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      saveCheckpoint(m, { kind: "report" })
      navigate({ kind: "report", flightId: m.flightId })
      return $.evolve({ phase: "Summary", mode: "Observation", tour: 0, science: false, round: null, inspector: null })
        .run(stopMotion.make(), discardPhoto.make(), HtmlCommand.focus(SummaryFocus, done))
    },
  },
  subscriptions: ({ model }) => [
    model.phase === "Gallery" && model.atlas && !!model.galleryId &&
      Subscription.make(`gallery-comparison:${model.photoRequest}`, galleryComparison(model.galleryId, model.photoRequest, model.blendOpacity)),
    (model.phase === "Guessing" || model.phase === "Reveal" || model.phase === "Review") && model.atlas && model.photo === "Ready" &&
      Subscription.make(`observation-comparison:${model.phase}:${model.photoRequest}`, observationComparison(model.photoRequest, model.phase)),
    Subscription.make("route", Stream.callback<Message>(queue =>
      Effect.acquireRelease(Effect.sync(() => router.subscribe(() => Queue.offerUnsafe(queue, M.RouteChanged()))),
        unsubscribe => Effect.sync(unsubscribe)))),
    model.phase === "Explore" && Subscription.make("explore-center", Stream.fromEventListener(events, "explore-center").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodePoint(event.detail), () => "Invalid Explore center")
        return Result.fail("Expected an Explore center")
      }),
      Stream.map(point => M.ExploreCenter({ point })),
    )),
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
    model.phase === "Explore" && Subscription.make("explore-marker", Stream.fromEventListener(events, "explore-marker").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodePoint(event.detail), () => "Invalid marker position")
        return Result.fail("Expected a marker position")
      }),
      Stream.map(point => M.ExploreMarker({ point })),
    )),
    model.phase === "Guessing" && model.mode === "Guess" && requiresDistance(model.difficulty) && Subscription.make("range-inputs", Stream.callback<Message>(queue => {
      // Read the live value before the browser host restores the controlled field.
      const input = (event: Event) => {
        const field = event.target
        if (!event.isTrusted || !(field instanceof HTMLInputElement) || field.id !== "range" || field.type !== "range") return
        Queue.offerUnsafe(queue, M.Range({ value: field.valueAsNumber }))
      }
      return Effect.acquireRelease(Effect.sync(() => app.addEventListener("input", input, true)),
        () => Effect.sync(() => app.removeEventListener("input", input, true)))
    })),
    Subscription.make("shortcuts", Stream.fromEventListener(window, "keydown").pipe(
      Stream.filter(event => event instanceof KeyboardEvent),
      Stream.filter(event => {
        if (app.querySelector("dialog[data-gallery-original]")) return false
        if (event.key === "Escape") return !event.defaultPrevented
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
    const exploring = m.phase === "Explore"
    const inGallery = m.phase === "Gallery"
    const skyPage = flight || exploring || inGallery
    const selectedItem = inGallery && gallery.select(m.galleryId)
    const exploreCoordinates = sexagesimal(m.exploreCenter)
    const allSources = m.sources.length === m.availableSources.length
    const entries = m.journal?.entries ?? []
    const journalSummary = summarizeAstrodex(entries)
    const journalList = (rows: readonly JournalEntry[]) => h.ol.class("journal-list").children(
      ...rows.map(entry => journalCard(h, entry, lightYears, M.ReviewAttempt({ attemptId: entry.attemptId }))),
    )
    const sourceNames = m.sources.join(" · ")
    const observation = m.mode === "Observation", preview = opposite(m.mode)
    const blendAvailable = blendReady(m.blendStatus)
    const comparisonCopy = m.blendOpacity > 0 && !m.galleryPeek && comparisonNotice(m.blendStatus)
    const blendUnavailable = m.blendStatus === "unavailable" || m.photo === "Error" || m.atlasError
    const selectedImagery = activeSurveys(m.overlays.surveys, m.soloSurvey)
    const noVisibleImagery = !selectedImagery.some(({ opacity }) => opacity > 0)
    const pendingSky = skySurveys.filter(({ id }) => m.imageryStatuses[id] === "loading"
      && selectedImagery.some(layer => layer.id === id && layer.opacity > 0)).map(({ label }) => label)
    if (m.backdropStatus === "loading" && !pendingSky.includes("DSS2 color")) pendingSky.push("DSS2 backdrop")
    if (visibleLayers(m).simbad && m.catalogStatus === "loading") pendingSky.unshift("SIMBAD")
    let skyStatus = ""
    if (noVisibleImagery) skyStatus = "No survey imagery visible. Enable a survey above 0%."
    else if (pendingSky.length) skyStatus = `Loading ${pendingSky[0]}${pendingSky.length > 1 && ` +${pendingSky.length - 1}` || ""}`
    else if (m.detailStatus === "refining") skyStatus = "Refining sky imagery…"
    else if (m.detailStatus === "resolution-limit") skyStatus = "Survey detail limit"
    else if (m.backdropStatus === "unavailable") skyStatus = "DSS2 backdrop unavailable"
    else if (m.backdropStatus === "ready") skyStatus = "Temporary DSS2 backdrop"
    const pipGuide = observation && guessing && m.tour === 1
    const rangeSet = m.range.accepted
    const canLock = canAttemptLock(m)
    const lockInputsDisabled = !!(m.lockDraft || m.result)
    const fieldStatus = (set: boolean, missing: boolean) => {
      if (set) return "provided"
      if (missing) return "missing"
      return "pending"
    }
    const button = (label: string, message: Message, className = "", variant: "primary" | "secondary" = "secondary") =>
      actionButton(h, message, { className, variant }).children(label)
    const sharing = (label: string) => h.div.class("share-link-box").children(
      h.p.attr("role", "status").children(m.shareNotice),
      m.shareLink && h.label.children(label, h.input.attrs({ type: "url", readonly: "" }).value(m.shareLink)),
    )
    const scoreSummary = (summary: typeof journalSummary) => h.div.class("journal-summary").children(
      h.span.children(number.format(summary.totalScore), ` / ${number.format(summary.possibleScore)} total points`),
      h.span.children(number.format(summary.discoveries), summary.discoveries === 1 && " discovery" || " discoveries"),
      h.span.children(number.format(summary.attempts), summary.attempts === 1 && " attempt" || " attempts"),
    )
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
    const visibleSurveys = surveyOrder.filter(layer => surveyMatchesFilters(layer.id, m.surveyFilters))
    const hiddenSelections = surveyOrder.filter(layer => (layer.enabled || layer.id === m.soloSurvey) &&
      !surveyMatchesFilters(layer.id, m.surveyFilters)).length
    const filtered = Object.values(m.surveyFilters).some(value => value !== "all")
    const wavelengthLabel = { all: "All wavelengths", optical: "Optical", infrared: "Infrared",
      ultraviolet: "Ultraviolet", "x-ray": "X-ray", "gamma-ray": "Gamma ray" }
    const coverageLabel = { all: "Any coverage", "all-sky": "All sky", partial: "Partial sky" }
    const detailLabelByValue = { all: "Any detail", fine: "Fine (≤1″/px)", medium: "Medium (>1–5″/px)", coarse: "Coarse (>5″/px)" }
    const surveyIndex = (id: typeof SurveyId.Type) => surveyOrder.findIndex(layer => layer.id === id)
    const hold = (symbol: string, label: string, motion: SkyMotion) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label, "data-sky-motion": motion, disabled: present(!m.atlas) }).children(symbol)
    const identity = () => h.img.class("identity-lockup").attrs({
      src: `${BASE}astroguessr-lockup.svg`, alt: "AstroGuessr", width: "1876", height: "280",
    })
    const galleryCard = (item: GalleryItem) => h.li.key(item.id).children(
      pressedButton(h, M.GallerySelect({ id: item.id }), item.id === m.galleryId, "gallery-card")
        .attrs({ "data-gallery-id": item.id, title: `Open ${item.title} in the sky` }).children(
          thumbnail(h, item.thumbnail),
          h.span.children(h.strong.children(item.title), h.small.children(item.round.source)),
        ),
    )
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
          title = "Lock your sky aim"
          copy = "Select Lock Coordinates when the frame is where you want it."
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
    const rangeState = fieldStatus(rangeSet, m.missingGuess.range)
    let lockCopy = "Locks the center of the sky frame."
    if (distanceRequired && !rangeSet) lockCopy = "Set a distance to lock."
    if (m.missingGuess.range) lockCopy = "Distance is missing."
    if (!m.atlas) lockCopy = "Waiting for the atlas."
    if (m.photo !== "Ready") lockCopy = "Waiting for the observation image."
    if (m.lockDraft && !m.lockRequest) lockCopy = "Your guess is locked. Retry save to reveal the score."
    if (m.journalWriteFailed) lockCopy = "Could not save this guess. Retry save, or return to Launch to start a new flight."
    if (m.lockRequest) lockCopy = "Saving the locked guess…"
    const lockLabel = m.result && "View saved reveal" || m.lockRequest && "Saving…" ||
      (m.journalWriteFailed || m.lockDraft) && "Retry save" || "Lock Coordinates"
    const cameraOpen = (m.cameraOpen || m.tour === 3) && !(exploring && m.inspector)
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
      "data-flight-id": guessing && m.flightId || undefined, "data-round-index": guessing && String(m.index) || undefined,
      "data-atlas-ready": present(m.atlas),
      "data-photo-request": (m.phase === "Guessing" || reveal || reviewing || inGallery) && String(m.photoRequest) || undefined,
      "data-gallery-shelf-open": inGallery && yes(m.galleryShelfOpen) || undefined,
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
          id: "atlas", tabindex: !observation && skyPage && "0" || "-1", role: "region",
          "aria-label": exploring && "Explore sky atlas. Drag or use arrows to pan, scroll or pinch to zoom. Click or tap to mark a location."
            || inGallery && "Gallery sky atlas. Drag or use arrows to pan, scroll or pinch to zoom."
            || reviewing && "Saved sky atlas. Arrow keys steer, plus and minus zoom, Q and E roll, 0 resets north."
            || "Sky atlas. Arrow keys steer, plus and minus zoom, Q and E roll, 0 resets north. Aim with the center of the frame.",
          "aria-hidden": yes(observation),
          "aria-describedby": m.tour === 3 && "guide-3" || undefined,
        }),
        h.div.class("sky-labels").attrs({ id: "sky-labels", "aria-hidden": "true", hidden: present(observation || !(guessing || reviewing || exploring || inGallery)) }),
        skyPage && !m.atlas && h.div.class("atlas-signal").attr("role", "status").children(h.i, h.span.children(surveyLabel)),
      ),
      h.div.class("edge-shade").attr("aria-hidden", "true"),
      inGallery && h.header.class("gallery-head instrument").children(
        h.button.class("eu-btn gallery-home").attrs({ type: "button", "aria-label": "Home" })
          .on("click", M.Home()).children(h.img.attrs({ src: `${BASE}astroguessr-mark.svg`, alt: "", width: "24", height: "24" })),
        h.h1.ref(GalleryFocus).attrs({ tabindex: "-1" }).children("Gallery"),
        h.button.class("eu-btn gallery-shelf-toggle").attrs({
          type: "button", "aria-controls": "gallery-shelf", "aria-expanded": yes(m.galleryShelfOpen),
        }).on("click", M.GalleryShelf()).children("Browse"),
        selectedItem && h.button.ref(ShareViewFocus).class("eu-btn").attr("type", "button").on("click", M.ShareGallery()).children("Share view"),
      ),
      inGallery && h.section.class("gallery-shelf instrument").attrs({ id: "gallery-shelf", "aria-labelledby": "gallery-collection-title" }).children(
        h.div.class("gallery-scroll").attrs({ tabindex: "0", role: "region", "aria-label": "Browse Gallery observations" }).children(
          h.h2.children("Featured observations"),
          h.ul.class("gallery-featured").children(...gallery.featured.map(galleryCard)),
          h.h2.attr("id", "gallery-collection-title").children(`All observations · ${gallery.items.length}`),
          h.ul.children(...gallery.items.map(galleryCard)),
        ),
      ),
      inGallery && h.section.class("gallery-detail instrument").attr("aria-label", "Selected observation").children(
        m.routeNotice && h.p.attr("role", "status").children(m.routeNotice),
        !selectedItem && !m.routeNotice && h.p.children("Choose an observation to open it in the sky."),
        selectedItem && h.div.class("gallery-detail-copy").children(
          h.h2.children(selectedItem.title),
          h.p.class("gallery-source-credit").children(selectedItem.round.observation.credit, " · ",
            h.a.attrs({ href: selectedItem.round.observation.source, target: "_blank", rel: "noreferrer" }).children("Original source")),
          blendAvailable && h.div.class("observation-blend").children(
            h.div.class("observation-blend-head").children(h.label.attr("for", "gallery-observation-blend").children("Sky ↔ Observation"),
              h.output.attr("for", "gallery-observation-blend").children(`${m.blendOpacity}%`)),
            h.input.attrs({ id: "gallery-observation-blend", type: "range", min: "0", max: "100", step: "1",
              value: String(m.blendOpacity), "aria-valuetext": `${m.blendOpacity}% observation` }),
            comparisonCopy && h.p.children(comparisonCopy),
          ),
          !blendAvailable && h.p.attr("role", "status").children(
            blendUnavailable && "Aligned comparison unavailable. You can still browse the original image." || "Preparing aligned comparison…"),
          m.shareLink && sharing("Gallery link"),
        ),
        selectedItem && h.div.key("gallery-actions").class("gallery-actions").children(
          button("Return to target", M.GalleryTarget()).key("gallery-target").attr("disabled", present(!m.atlas)),
          blendAvailable && h.button.key("gallery-peek").class("eu-btn").attrs({ type: "button", "aria-pressed": yes(m.galleryPeek) })
            .on("click", M.GalleryPeek()).children(m.galleryPeek && "Show blend" || "Peek at sky"),
          button("Original", M.GalleryOriginalOpen()).key("gallery-original").attrs({
            "data-gallery-original-trigger": selectedItem.id, "aria-haspopup": "dialog",
          }),
        ),
      ),
      selectedItem && m.galleryOriginalOpen && galleryOriginal(h, { item: selectedItem, close: M.GalleryOriginalClose() }),
      m.phase === "Credits" && h.section.class("credits-page instrument").attr("aria-labelledby", "credits-title").children(
        h.header.children(h.h1.ref(CreditsFocus).attrs({ id: "credits-title", tabindex: "-1" }).children("Credits"),
          h.a.class("eu-btn").attr("href", `${BASE}#/`).children("AstroGuessr home")),
        h.p.children("AstroGuessr builds on telescope imagery, sky surveys, open software and work from the astronomy community."),
        ...creditSections(BASE, { observations: m.catalog, boards }).map(section => {
          const entries = section.entries.map(entry => h.li.key(entry.id).children(
            h.h3.children(entry.title), entry.credit && h.p.children(entry.credit),
            entry.description && h.p.children(entry.description),
            h.ul.class("credit-links").children(...entry.links.map(link => h.li.key(link.href).children(
              h.a.attrs({ href: link.href, target: "_blank", rel: "noreferrer" }).children(link.label),
            ))),
          ))
          const body = h.ul.class("credit-entries").children(...entries)
          if (section.id === "observation-sources") return h.details.key(section.id).children(
            h.summary.children(section.title, " (may reveal game targets)"), h.p.children(section.description), body)
          return h.section.key(section.id).children(h.h2.children(section.title), h.p.children(section.description), body)
        }),
      ),
      flight && h.div.class("sight-frame").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      exploring && h.header.class("explore-head instrument").children(
        h.button.class("identity cockpit-home eu-btn").attrs({ type: "button", "aria-label": "Home" })
          .on("click", M.Home()).children(identity()),
        h.h1.children("Explore"),
        h.button.ref(ShareViewFocus).class("eu-btn").attrs({ type: "button", disabled: present(!m.atlas) })
          .on("click", M.ShareExplore()).children("Share view"),
        m.shareLink && h.div.class("explore-share instrument").children(
          sharing("Explore link"), tool("×", "Close share link", M.DismissExploreShare()),
        ),
      ),
      exploring && h.form.class("explore-location").attrs({ "aria-label": "Go to sky coordinates", novalidate: "" })
        .on("submit", M.ExploreLocate(), { preventDefault: true }).children(
          h.div.class("explore-location-fields instrument").children(
            h.label.children("RA (°)", h.input.attrs({ id: "explore-ra", type: "number", step: "any", inputmode: "decimal", placeholder: "0–360" })),
            h.label.children("Dec (°)", h.input.attrs({ id: "explore-dec", type: "number", step: "any", inputmode: "decimal", placeholder: "−90–90" })),
            h.button.class("eu-btn").attrs({ type: "submit", disabled: present(!m.atlas) }).children("Go"),
            actionButton(h, M.ClearExploreMarker(), { className: "explore-clear", variant: "secondary" })
              .attrs({ "aria-label": "Clear marker", title: "Clear marker", "data-marker-visible": yes(!!m.exploreMarker), disabled: present(!m.exploreMarker) })
              .children(h.span.class("explore-clear-label").children("Clear marker"),
                h.span.class("explore-clear-icon").attr("aria-hidden", "true").children("◇×")),
          ),
          h.p.attr("role", "status").children(m.exploreLocationError),
        ),
      flight && h.header.class("flight-head").children(
        h.button.class("identity instrument cockpit-home").attrs({
          type: "button", "aria-label": "Home", title: "Return to home",
        }).on("click", M.Home()).children(
          identity(),
        ),
        h.div.class("view-select instrument").children(
          controlGroup(h, "View mode").children(
            pressedButton(h, M.Mode({ mode: "Observation" }), observation).attr("disabled", present(!!m.lockRequest)).children("Observation"),
            pressedButton(h, M.Mode({ mode: "Guess" }), !observation).attr("disabled", present(!!m.lockRequest)).children("Guess"),
          ),
          h.kbd.attr("title", "Swap view").children("V"),
        ),
        reviewing && button("← ASTRODEX", M.BackToJournal(), "review-back"),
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
        disabled: present(!!m.lockRequest),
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
        guessing && h.button.ref(GuideFocus).class("eu-btn utility-button").attrs({ type: "button", disabled: present(lockInputsDisabled) })
          .on("click", M.TourStart()).children("Tutorial"),
        guessing && !observation && tip(2),
        m.hintsOpen && guessing && h.aside.class("drawer instrument hint-drawer").attr("aria-label", "Observation hints").children(
          h.div.class("drawer-title").children(h.strong.children("Observation hints"), tool("×", "Close hints", M.ToggleHints())),
          h.p.attr("aria-live", "polite").children(hintText),
          m.hint < 2 && button(nextHint, M.Hint()).attr("disabled", present(lockInputsDisabled)),
        ),
      ),
      skyPage && !observation && m.inspector && h.div.class("inspector-dismiss").attr("aria-hidden", "true")
        .on("click", M.DismissInspector({ outside: true })),
      skyPage && !observation && h.div.class("utility").children(
        !observation && h.div.class("sky-tools").attrs({ role: "group", "aria-label": "Sky map settings" }).children(
          inspectorButton("Projection", "projection", "projection-drawer"),
          inspectorButton("Surveys", "surveys", "survey-drawer"),
          inspectorButton("Overlays", "overlays", "layer-drawer"),
        ),
        m.tour !== 3 && h.button.ref(CameraFocus).class("eu-btn utility-button camera-toggle").attrs({
          type: "button", "aria-label": cameraLabel, "aria-expanded": yes(cameraOpen), "aria-controls": "sky-camera-controls",
        }).on("click", M.ToggleCamera()).children("Camera"),
        guessing && !observation && m.inspector !== "projection" && tip(4, "tour-inspector-anchor"),
        guessing && !observation && m.inspector !== "overlays" && tip(5, "tour-inspector-anchor"),
        guessing && !observation && m.inspector !== "surveys" && tip(6, "tour-inspector-anchor"),
        skyPage && !observation && m.inspector === "surveys" && h.aside.class("drawer instrument layer-drawer survey-drawer").attrs({
          id: "survey-drawer", "aria-label": "Sky surveys",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Surveys"), tool("×", "Close surveys", M.DismissInspector({}))),
          tip(6, "tour-inspector-inline"),
          h.p.class("surveys-intro").children("Blend enabled surveys with their opacity. Solo uses the selected survey’s opacity. Partial surveys can be blank here."),
          h.div.class("inspector-actions").children(
            button("Reset surveys", M.ResetSurveys()),
            m.soloSurvey && button("Show stack", M.CompareSurveys()),
          ),
          !exploring && enabledSurveys.length > lightStackLimit && h.p.class("stack-caution")
            .children("Large stacks use more graphics memory. On reload, only DSS2 will be on; your order and opacity are kept."),
          h.div.class("survey-filters").attrs({ role: "group", "aria-label": "Filter surveys" }).children(
            cockpitDropdown(h, { id: "survey-wavelength", label: "Wavelength", value: m.surveyFilters.wavelength,
              options: SurveyWavelength.literals.map(value => ({ value, label: wavelengthLabel[value],
                message: M.FilterSurveys({ filters: { ...m.surveyFilters, wavelength: value } }) })) }),
            cockpitDropdown(h, { id: "survey-coverage", label: "Coverage", value: m.surveyFilters.coverage,
              options: SurveyCoverage.literals.map(value => ({ value, label: coverageLabel[value],
                message: M.FilterSurveys({ filters: { ...m.surveyFilters, coverage: value } }) })) }),
            cockpitDropdown(h, { id: "survey-detail", label: "Native detail", value: m.surveyFilters.detail,
              options: SurveyDetail.literals.map(value => ({ value, label: detailLabelByValue[value],
                message: M.FilterSurveys({ filters: { ...m.surveyFilters, detail: value } }) })) }),
            filtered && button("Clear filters", M.FilterSurveys({ filters: defaultSurveyFilters })),
          ),
          filtered && h.p.class("survey-filter-status").attr("role", "status").children(
            `${visibleSurveys.length} of ${surveyOrder.length} surveys shown. ${hiddenSelections} selected hidden.`),
          !visibleSurveys.length && h.p.class("survey-filter-status").children("No surveys match these filters. Clear filters to see the full stack."),
          h.div.class("inspector-heading").children(h.span.class("channel").children("IMAGERY LAYERS"), h.small.children("Base first · lower rows on top")),
          h.ol.class("survey-stack").attr("aria-label", "Survey stack").children(
            ...visibleSurveys.map(layer => {
              const meta = skySurveys.find(item => item.id === layer.id)
              if (!meta) return null
              const active = m.soloSurvey === layer.id || !m.soloSurvey && layer.enabled
              const status = active && (layer.opacity === 0 && "transparent" || m.imageryStatuses[layer.id] || "loading") || "off"
              const retryBackdrop = layer.id === "dss2" && m.backdropStatus === "unavailable"
              const hint = status === "ready" && m.surveyHints[layer.id]
              const hintCopy = hint === "outside-coverage" && "No coverage here" || hint === "native-detail-limit" && "Detail limit" || ""
              const statusId = `survey-status-${layer.id}`
              const rank = enabledSurveys.findIndex(item => item.id === layer.id)
              const above = enabledSurveys[rank - 1], below = rank >= 0 && enabledSurveys[rank + 1]
              const expanded = exploring && m.expandedSurveys.includes(layer.id) || m.surveyDetails === layer.id
              const detailsId = `survey-details-${layer.id}`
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
                        || status === "transparent" && "Transparent"
                        || status !== "off" && status !== "transparent" && imageryCopy[status]),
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
        skyPage && !observation && m.inspector === "overlays" && h.aside.class("drawer instrument layer-drawer overlay-drawer").attrs({
          id: "layer-drawer", "aria-label": "Sky map overlays",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Overlays"), tool("×", "Close sky map overlays", M.DismissInspector({}))),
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
        skyPage && !observation && m.inspector === "projection" && h.aside.class("drawer instrument layer-drawer projection-drawer").attrs({
          id: "projection-drawer", "aria-label": "Sky projection",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Projection"), tool("×", "Close projection settings", M.DismissInspector({}))),
          tip(4, "tour-inspector-inline"),
          h.p.children("Change how the sphere is drawn. Wide fields may be limited by the projection."),
          h.div.class("projection-options").attrs({ role: "group", "aria-label": "Sky projections" }).children(
            ...skyProjections.map(({ id, label }) => h.button.class("eu-toggle projection-option").attrs({
              type: "button", "aria-pressed": yes(m.overlays.projection === id),
            }).on("click", M.ChooseProjection({ id })).children(h.strong.children(`${label} · ${id}`), h.span.children(projectionCopy[id]))),
          ),
          button("Restore default (AIT)", M.ChooseProjection({ id: "AIT" })).attr("disabled", present(m.overlays.projection === "AIT")),
        ),
      ),
      skyPage && h.div.class("coordinate-ribbon instrument").attrs({
        hidden: present(observation), role: "group", "aria-label": exploring && "Sky center coordinates" || "Live sky coordinates",
      }).children(
        exploring && h.span.children("ICRS") || button(frameLabel, M.Frame(), "frame-toggle"),
        h.div.children(h.span.children(frameA), h.output.attr("id", !exploring && "coord-a" || undefined).children(exploring && exploreCoordinates[0])),
        h.div.children(h.span.children(frameB), h.output.attr("id", !exploring && "coord-b" || undefined).children(exploring && exploreCoordinates[1])),
        !exploring && h.div.class("coordinate-region").children(h.span.children("IAU"), h.output.attr("id", "coord-region")),
      ),
      skyPage && h.div.class("pilot instrument").attrs({
        id: "sky-camera-controls", hidden: present(observation), role: "group", "aria-label": "Atlas camera controls",
      }).children(
        h.div.class("pilot-head").children(h.span.children("SKY CAMERA"), h.b.attr("aria-hidden", "true"),
          guessing && m.cameraOpen && m.tour !== 3 && h.button.class("eu-btn pilot-close").attrs({
            type: "button", "aria-label": "Close sky camera",
          }).on("click", M.ToggleCamera()).children("Close")),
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
            flight && !reveal && button("Field", M.Camera({ action: "field" }), "field-control")
              .attr("title", "Match the observation field scale"),
            tool("⌂", "Reset entire sky", M.Camera({ action: "reset" }))),
        ),
        !reveal && tip(3),
      ),
      guessing && !observation && h.div.class("aim").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      skyPage && !observation && m.atlasError && h.div.class("retry instrument").children(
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
          m.routeNotice && h.p.class("journal-notice").attr("role", "status").children(m.routeNotice, " ",
            h.a.attr("href", "#/").children("Open home")),
          controlGroup(h, "Search difficulty", "launch-options").children(
            h.span.class("channel").children("DIFFICULTY"),
            ...Difficulty.literals.map(difficulty => pressedButton(h, M.Difficulty({ difficulty }), m.difficulty === difficulty, "launch-option")
              .attr("data-difficulty", difficultyLabels[difficulty]).children(
              h.i.attr("aria-hidden", "true"), h.strong.children(difficultyLabels[difficulty]), h.span.class("launch-tier-copy").children(
                h.b.children(requiresDistance(difficulty) && "Sky aim + distance" || "Sky aim only"),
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
            .attrs({ disabled: present(!m.sources.length), "aria-describedby": "source-status" }),
            button("Explore", M.OpenExplore(), "launch-explore"),
            button("Gallery", M.OpenGallery(), "launch-gallery")),
          h.button.ref(LaunchJournalFocus).class("eu-btn journal-launch").attrs({ type: "button", "aria-label": "ASTRODEX" })
            .on("click", M.OpenJournal()).children(h.strong.children("ASTRODEX"), h.small.children("Observation journal ↗")),
          h.div.class("launch-audio").children(musicControl(h, m.music, false),
            h.a.attrs({ href: `${BASE}music-credits.txt`, target: "_blank", rel: "noopener noreferrer",
              title: "Hymn To The Dawn by Scott Buckley · CC BY 4.0" }).children("Music credits ↗"),
            h.a.attr("href", `${BASE}#/credits`).children("About & credits")),
        ),
      ),
      m.phase === "Loading" && h.div.class("system-message").attr("role", "status").children("Loading observation catalog…"),
      m.phase === "Error" && h.div.class("system-message").attr("role", "alert").children(m.error, button("Home", M.Home())),
      m.phase === "SharedScore" && m.sharedScore && h.section.class("flight-report instrument").children(
        h.span.class("channel").children("SHARED ASTRODEX SCORE"),
        h.h1.ref(SummaryFocus).attr("tabindex", "-1").children("ASTRODEX score"),
        scoreSummary(m.sharedScore),
        h.p.children("A shared, unverified snapshot. It doesn’t add or change any entries in this browser."),
        button("Home", M.Home()),
      ),
      guessing && !observation && h.section.class("lock-console instrument").attr("aria-labelledby", "lock-title").children(
        h.div.class("lock-heading").children(h.h1.attr("id", "lock-title").children("Lock Coordinates")),
        h.div.class("lock-body").attrs({ tabindex: "0", role: "region", "aria-label": "Guess controls" }).children(
        m.tour === 0 && h.div.class("observation-blend guess-frame-blend").children(
          h.button.class("eu-btn guess-blend-toggle").attrs({ type: "button", "aria-controls": "guess-blend-settings",
            disabled: present(!blendAvailable || lockInputsDisabled), "aria-expanded": yes(m.blendAdded),
          }).on("click", M.ToggleGuessBlend()).children(m.blendAdded && "Remove observation" || "Add observation"),
          h.div.attrs({ id: "guess-blend-settings", inert: present(!m.blendAdded) }).children(
            h.p.attr("id", "guess-blend-note").children("Guessed placement", m.blendStatus === "preview" && " · crop preview"),
            h.div.class("observation-blend-head").children(
            h.label.attr("for", "guess-observation-blend").children("Sky ↔ Observation"),
            h.output.attr("for", "guess-observation-blend").children(`${m.blendOpacity}%`)),
            h.input.attrs({ id: "guess-observation-blend", type: "range", min: "0", max: "100", step: "1",
              disabled: present(lockInputsDisabled), "aria-valuetext": `${m.blendOpacity}% observation`,
              "aria-describedby": "guess-blend-note" }).value(String(m.blendOpacity))),
          !blendAvailable && h.p.attr("role", "status").children(blendUnavailable && "Frame preview unavailable." || "Preparing frame preview…"),
        ),
        distanceRequired && h.div.class("lock-stage range-stage").attrs({ "data-guess-field": "range", "data-status": rangeState }).children(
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
                disabled: present(rangeSet || lockInputsDisabled), "data-satisfied": yes(rangeSet), "aria-describedby": "range-preview range-confirm",
              }).children("Use preview")),
            h.p.class("range-confirm").attr("id", "range-confirm").children("Moving the slider sets your estimate."),
            h.div.class("eu-slider").children(h.div.class("eu-slider-ctrl").children(
              h.div.class("eu-slider-track").attr("aria-hidden", "true").children(
                h.i.class("eu-slider-fill").attr("style", `width:${100 * (m.range.log - minLog) / (maxLog - minLog)}%`)),
              h.input.ref(RangeFocus).class("native-range").attrs({
              id: "range", type: "range", min: String(minLog), max: String(maxLog), step: "0.001",
                disabled: present(lockInputsDisabled),
                "aria-valuetext": rangeReading, "aria-describedby": "range-instruction range-confirm range-scale" + (m.tour === 7 && " guide-7" || ""),
              }).value(String(m.range.log)),
            )),
            h.div.class("range-scale").attr("id", "range-scale").children(
              h.span.children("Moon"),
              h.span.attr("style", `left:${100 * -minLog / (maxLog - minLog)}%`).children("1 ly"),
              h.span.children("46.3B ly"),
              h.span.class("visually-hidden").children("Log scale. Equal steps multiply distance.")),
            cockpitDropdown(h, { id: "range-landmark", className: "landmark-picker", label: "Range landmarks",
              placeholder: "Jump to landmark…", disabled: lockInputsDisabled,
              options: landmarks.map(([name, distance]) => ({ value: name, label: `${name} · ${formatDistance(distance)}`,
                message: M.Range({ value: Math.log10(distance) }) })) }),
            h.details.class("range-help").children(h.summary.children("Scale & examples"),
              h.p.class("instrument").children("The slider multiplies distance as you move right. Each equal step is a bigger jump in light-years. ",
                "Proxima Centauri is about 4.25 light-years away; the center of our galaxy is about 26,700, and Andromeda is about 2.54 million.")),
          ),
        )),
        h.div.class("lock-commit").children(h.span.attrs({ id: "lock-status", role: "status" }).children(lockCopy),
          h.button.ref(LockFocus).class("eu-btn commit").attrs({
            type: "button", "data-variant": "primary", disabled: present(!canLock), "aria-describedby": "lock-status",
          }).on("click", M.Submit()).children(lockLabel, h.span.attr("aria-hidden", "true").children("↳")),
        ),
        distanceRequired && tip(7), tip(8),
      ),
      (reveal || reviewing) && round && result && h.section.class("result-console instrument")
        .attr("aria-labelledby", "target-title").children(
        h.span.class("result-layout-reserve").attr("aria-hidden", "true"),
        h.div.class("result-body").children(
          reveal && m.sessionOnly && h.p.class("journal-notice").attr("role", "status")
            .children("Journal storage was unavailable. This attempt was saved for the original browser session only."),
          h.div.class("result-header").attr("id", "comparison-result-header").children(
            h.span.class("channel").children(reviewing && "ASTRODEX / SAVED ATTEMPT" || "TARGET VERIFIED"),
            h.h1.ref(RevealFocus).attrs({ id: "target-title", tabindex: "-1" }).children(round.name),
            h.p.class("result-points").children(reviewing && "Saved score: " || "Points: ",
              comparison && comparison.points || `Sky ${number.format(result.direction)} / 5,000`),
          ),
          !observation && h.div.class("observation-blend").children(
            blendAvailable && h.div.class("observation-blend-head").children(
              h.label.attr("for", "observation-blend").children("Sky ↔ Observation"),
              h.output.attr("for", "observation-blend").children(`${m.blendOpacity}%`)),
            blendAvailable && h.input.attrs({ id: "observation-blend", type: "range", min: "0", max: "100", step: "1",
              value: String(m.blendOpacity), "aria-valuetext": `${m.blendOpacity}% observation`,
              "aria-describedby": comparisonCopy && "observation-blend-note" || undefined }),
            comparisonCopy && h.p.attr("id", "observation-blend-note").children(comparisonCopy),
            !blendAvailable && h.p.attr("role", "status").children(
              blendUnavailable && "Aligned comparison unavailable. The observation remains separate." || "Preparing aligned comparison…"),
          ),
          reviewing && !observation && h.div.class("comparison-controls review-viewpoints").attr("aria-label", "Saved viewpoints").children(
            button("Pair", M.Camera({ action: "reveal" }), "pair-action"),
            button("◇ Your guess", M.Camera({ action: "guess" }), "guess-action"),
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
              result && button("◇ Your guess", M.Camera({ action: "guess" }), "guess-action"),
              button("⊙ Target", M.Camera({ action: "target" }), "target-action"),
            ),
            result && button("Science & credits", M.Science(), "science-action-mobile"),
          ),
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
          h.button.ref(ReportJournalFocus).class("eu-btn").attr("type", "button").on("click", M.OpenJournal()).children("ASTRODEX")),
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
              h.h1.ref(JournalFocus).attrs({ id: "journal-title", tabindex: "-1" }).children("ASTRODEX"),
              h.p.children("A field journal of the sky you’ve explored."),
              h.div.attr("aria-live", "polite").children(!m.journalLoading && scoreSummary(journalSummary)),
              button("Share score", M.ShareScore()).attr("disabled", present(m.journalLoading)),
              sharing("Score link"),
            ),
          ),
          h.div.class("journal-controls instrument").children(
            h.div.class("journal-actions").children(
              cockpitDropdown(h, { id: "journal-sort", label: "Sort by", value: m.journalSort,
                options: JournalSort.literals.map(sort => ({ value: sort, label: sortLabels[sort], message: M.SortJournal({ sort }) })) }),
              pressedButton(h, M.GroupJournal(), m.journalGrouped).children("Group by constellation"),
            ),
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
      skyPage && (!observation || noVisibleImagery) && h.div.class("atlas-refining")
        .attrs({ role: "status", "aria-atomic": "true", "data-detail": m.detailStatus,
          "data-sky-loading": yes(!noVisibleImagery && pendingSky.length > 0), "data-survey-empty": yes(noVisibleImagery),
          title: !noVisibleImagery && pendingSky.join(", ") || undefined }).children(
          !noVisibleImagery && skyStatus && (pendingSky.length > 0 || m.detailStatus === "refining") && h.i.attr("aria-hidden", "true"),
          skyStatus && h.span.children(skyStatus)),
      h.footer.class("survey-credit").attr("aria-label", "Site and map credits").children(
        h.a.attrs({ href: "https://factory.com", target: "_blank", rel: "noopener noreferrer" }).children("Made with Droid"),
        h.span.attr("aria-hidden", "true").children("·"), h.a.attrs({
          href: "https://aladin.cds.unistra.fr/AladinLite/", target: "_blank", rel: "noreferrer",
        }).children("Aladin Lite"), h.span.attr("aria-hidden", "true").children("·"), h.a.attrs({
          href: `${BASE}#/credits`, target: skyPage && "_blank" || undefined, rel: skyPage && "noopener" || undefined,
        }).children("Credits")),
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
  yield* Effect.acquireRelease(Effect.sync(() => bindCockpitDropdowns(app)), stop => Effect.sync(stop))
  yield* Effect.acquireRelease(Effect.sync(() => bindGalleryOriginal(app, BASE, id => gallery.select(id))), stop => Effect.sync(stop))
  yield* Effect.addFinalizer(() => Effect.sync(() => {
    cancelExploreWrite()
    cancelAnimationFrame(labelFrame)
    cancelAnimationFrame(overlayFrame)
    if (preferenceTimer) {
      clearTimeout(preferenceTimer)
      storeOverlays()
    }
  }))
  const pageExit = Effect.callback<void>((resume, signal) => {
    function onHide(event: PageTransitionEvent) {
      flushExplore()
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
  BrowserRouter.live,
)
Effect.gen(function*() {
  if (!app) return yield* Effect.logError("The application root is missing.")
  yield* mountGame(app, yield* CatalogReader, yield* BrowserPreferences, yield* SkySession,
    yield* ClueView, yield* AudioBinding, yield* ObservationJournal, yield* JournalSkyPreviews, yield* BrowserRouter)
}).pipe(Effect.scoped, Effect.provide(dependencies), Effect.runFork)

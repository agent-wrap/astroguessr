import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Fiber, Layer, Option, Result, Schema, Stream } from "effect"
import { type Atlas, type SkyDetailStatus, type SkyMotion, type SkyOcclusion } from "./atlas.js"
import type { SimbadStatus } from "./simbad.js"
import { formatDistance, galactic, landmarks, maxLog, minLog, score, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, decodeCatalog, type Observation, type Point } from "./catalog.js"
import { createFlight, listSources, normalizeSources, TelescopeSource, TelescopeSources } from "./flight.js"
import { skySurveys, type SkyImageryBackdropStatus } from "./imagery-layers.js"
import { initialRange, lockedGuess, reviseRange } from "./lock.js"
import { mountMosaicClue } from "./mosaic-clue.js"
import { loadMosaicBoards, loadMosaicImage, type MosaicBoard } from "./mosaic.js"
import { bindMotionControls } from "./motion-controls.js"
import { bindMusic, musicControl, MusicState } from "./music.js"
import { createOnlineClient, Guess, Leaderboard, leaderboardSampleSize, OnlineError, RoomCredentials, RoomState } from "./online.js"
import { drawOpticBackdrop, imageOpticalSource, mountOptics, opticZoomStep } from "./optics.js"
import { compareReveal, renderRangeDiagram } from "./range-diagram.js"
import { difficulties } from "./sky-difficulty.js"
import { skyProjections } from "./sky-geometry.js"
import { type mountSkyLabels } from "./sky-labels.js"
import { activeSurveys, bindSurveyReorder, decodePreferences, defaults, defaultSurvey, editSurvey, ImageryStatuses, LayerName, lightStackLimit,
  moveSurvey, noCatalogLayers, Opacity, OverlayPreferences, projectionCopy, ProjectionId, SkyLayers, storagePreferences,
  SurveyId, surveySettingsKey } from "./sky-preferences.js"
import { prefetchSurvey } from "./survey.js"
import { mergeSupplementalCatalog } from "./supplemental-catalog.js"
import "../vendor/eva-modern/primitives.css"
import "./style.css"

const Mode = Schema.Literals(["Observation", "Guess"])
const Inspector = Schema.NullOr(Schema.Literals(["surveys", "overlays", "projection"]))
const BackdropStatus = Schema.Literals(["off", "loading", "ready", "unavailable"]) satisfies Schema.Codec<SkyImageryBackdropStatus>
const Difficulty = Schema.Literals(difficulties)
const DetailStatus = Schema.Literals(["idle", "refining", "resolution-limit"]) satisfies Schema.Codec<SkyDetailStatus>
const CatalogStatus = Schema.Literals(["off", "zoom-in", "loading", "ready", "limited", "empty", "unavailable"]) satisfies Schema.Codec<SimbadStatus>
const Tour = Schema.Literals([0, 1, 2, 3, 4, 5, 6, 7, 8])
const Camera = Schema.Literals(["target", "guess", "field", "reset", "reveal", "north", "pinCenter"])
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, error: Schema.Number,
  direction: Schema.Number, distance: Schema.Number, guessLy: Schema.Number,
})
const OnlinePanel = Schema.Literals(["Closed", "Scores", "Rooms"])
const OnlineAction = Schema.Literals(["create", "join", "resume", "start", "lock", "advance", "finish", "scores", "submit"])
const FlightStats = Schema.Struct({ count: Schema.Int, sum: Schema.Int, best: Schema.Int })
const HistoryRound = Schema.Struct({ name: Schema.String, index: Schema.Int, score: Schema.Int })
const noStats = { count: 0, sum: 0, best: 0 }
const Model = Schema.Struct({
  phase: Schema.Literals(["Loading", "Select", "Guessing", "Reveal", "Summary", "Error"]),
  mode: Mode, error: Schema.String, atlas: Schema.Boolean, atlasError: Schema.Boolean,
  catalog: Catalog, round: Schema.NullOr(Round), romanCrop: Schema.Boolean, index: Schema.Number,
  result: Schema.NullOr(RoundResult), stats: FlightStats, history: Schema.Array(HistoryRound), pin: Schema.Option(Coordinate),
  sources: Schema.Array(TelescopeSource), availableSources: Schema.Array(TelescopeSource),
  range: Schema.Struct({ log: Schema.Number, accepted: Schema.Boolean }),
  missingGuess: Schema.Struct({ pin: Schema.Boolean, range: Schema.Boolean }),
  hint: Schema.Number, hintsOpen: Schema.Boolean, galactic: Schema.Boolean,
  started: Schema.Number, now: Schema.Number, tour: Tour,
  science: Schema.Boolean,
  difficulty: Difficulty, preferredDifficulty: Difficulty, seed: Schema.String,
  overlays: OverlayPreferences, inspector: Inspector, expanded: Schema.Boolean,
  soloSurvey: Schema.NullOr(SurveyId), imageryStatuses: ImageryStatuses, backdropStatus: BackdropStatus,
  photo: Schema.Literals(["Loading", "Ready", "Error"]), photoRequest: Schema.Number, photoAttempt: Schema.Number,
  online: OnlinePanel, scoreMode: Difficulty, scores: Leaderboard, nickname: Schema.String, roomCode: Schema.String,
  credentials: Schema.NullOr(RoomCredentials), room: Schema.NullOr(RoomState), netEpoch: Schema.Number,
  pending: Schema.NullOr(OnlineAction), onlineError: Schema.String, pollError: Schema.String, savedScore: Schema.Boolean,
  guesses: Schema.Array(Guess),
  music: MusicState,
  cameraOpen: Schema.Boolean, resultOpen: Schema.Boolean,
  detailStatus: DetailStatus, catalogStatus: CatalogStatus,
})
type Model = typeof Model.Type
type Step = Exclude<typeof Tour.Type, 0>
const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Catalog, seed: Schema.String }, Failed: { error: Schema.String }, AtlasReady: {}, AtlasFailed: {}, Retry: {}, Done: {},
  Next: {}, Finish: {}, Source: { source: TelescopeSource }, AllSources: {}, Hint: {}, ToggleHints: {}, Submit: {}, Tick: {}, TourStart: {}, TourNext: {}, TourEnd: {},
  Difficulty: { difficulty: Difficulty }, Start: {}, Reselect: {}, Expand: {},
  Layer: { layer: LayerName }, Photo: { request: Schema.Number, ready: Schema.Boolean }, RetryPhoto: {},
  ToggleInspector: { inspector: Schema.Literals(["surveys", "overlays", "projection"]) }, DismissInspector: {}, ChooseProjection: { id: ProjectionId },
  ToggleSurvey: { id: SurveyId }, RetrySurvey: { id: SurveyId }, SoloSurvey: { id: SurveyId },
  CompareSurveys: {}, MoveSurvey: { id: SurveyId, index: Schema.Int }, ResetOverlays: {}, ResetSurveys: {},
  SurveyOpacity: { id: SurveyId, value: Opacity }, GridOpacity: { value: Opacity },
  ImageryChanged: { statuses: ImageryStatuses }, BackdropChanged: { status: BackdropStatus }, Escape: {},
  Mode: { mode: Mode }, Swap: {}, Frame: {}, Pin: { point: Coordinate },
  Range: { value: Schema.Number }, SetRange: {},
  Zoom: { scale: Schema.Number }, Camera: { action: Camera },
  Fit: { fill: Schema.Boolean }, Science: {},
  MusicChanged: { state: MusicState },
  ToggleCamera: {}, ResultDetails: {}, DetailChanged: { status: DetailStatus }, CatalogChanged: { status: CatalogStatus },
  Online: { panel: OnlinePanel }, ScoreMode: { difficulty: Difficulty },
  Nickname: { value: Schema.String }, RoomCode: { value: Schema.String }, Net: { action: OnlineAction }, LeaveRoom: {},
  RoomReceived: { epoch: Schema.Number, poll: Schema.Boolean, credentials: RoomCredentials, room: RoomState },
  ScoresReceived: { epoch: Schema.Number, scores: Leaderboard, submitted: Schema.Boolean },
  OnlineFailed: { epoch: Schema.Number, message: Schema.String, code: Schema.String, poll: Schema.Boolean },
})
type Message = typeof M.Type
const BASE = import.meta.env.BASE_URL
const tourKey = "astra-tour-pip"
const roomKey = "astra-room"
const sourcesKey = "astra-sources-v1"
const difficultyKey = "astra-difficulty-v1"
const defaultDifficulty = "Easy"
const client = createOnlineClient(import.meta.env["VITE_ASTRAGUESSR_API_ORIGIN"] ?? "")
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
const total = (m: Model) => number.format(m.room?.standings.find(player => player.id === m.room?.selfId)?.score
  ?? m.stats.sum)
const noHistory = { result: null, stats: noStats, history: [], guesses: [] }
function recordResult(m: Model, round: Observation, index: number, result: typeof RoundResult.Type) {
  const points = result.direction + result.distance
  return {
    result,
    stats: { count: m.stats.count + 1, sum: m.stats.sum + points, best: Math.max(m.stats.best, points) },
    history: [...m.history.slice(-19), { name: round.name, index, score: points }],
  }
}
let boards: readonly MosaicBoard[] = []
let flightCache: { catalog: Model["catalog"]; key: string; flight: ReturnType<typeof createFlight> } | undefined
function observationAt(catalog: Model["catalog"], seed: string, sources: typeof TelescopeSources.Type, index: number) {
  const key = `${seed}/${sources.join(",")}`
  if (!flightCache || flightCache.catalog !== catalog || flightCache.key !== key) {
    flightCache = { catalog, key, flight: createFlight(catalog, boards, seed, sources) }
  }
  return flightCache.flight.round(index)
}
const resetRound = { pin: Option.none<Point>(), range: initialRange, result: null, hint: 0, hintsOpen: false, science: false,
  missingGuess: { pin: false, range: false }, cameraOpen: false, resultOpen: false, inspector: null, started: 0, now: 0 }
const noLayers = noCatalogLayers
const events = new EventTarget()
const decodePoint = Schema.decodeUnknownOption(Coordinate)
const decodeMusic = Schema.decodeUnknownOption(MusicState)
const decodeDetailStatus = Schema.decodeUnknownOption(DetailStatus)
const decodeCatalogStatus = Schema.decodeUnknownOption(CatalogStatus)
const decodeImageryStatuses = Schema.decodeUnknownOption(ImageryStatuses)
const decodeBackdropStatus = Schema.decodeUnknownOption(BackdropStatus)
const SurveyMove = Schema.Struct({ id: SurveyId, index: Schema.Int })
const decodeSurveyMove = Schema.decodeUnknownOption(SurveyMove)
const SkyFocus = Html.ref("sky", "div")
const OpticFocus = Html.ref("optic", "div")
const HintFocus = Html.ref("hint", "button")
const RangeFocus = Html.ref("range", "input")
const PinCenterFocus = Html.ref("pin-center", "button")
const SetRangeFocus = Html.ref("set-range", "button")
const LockFocus = Html.ref("lock", "button")
const GuideFocus = Html.ref("guide", "button")
const PipFocus = Html.ref("pip", "button")
const GuideNext = Html.ref("guide-next", "button")
const InspectorFocus = {
  surveys: Html.ref("surveys-toggle", "button"), overlays: Html.ref("overlays-toggle", "button"),
  projection: Html.ref("projection-toggle", "button"),
}
const RevealFocus = Html.ref("reveal", "h1")
const SummaryFocus = Html.ref("summary", "h1")
const SelectFocus = Html.ref("select", "h1")
const OnlineFocus = Html.ref("online-title", "h2")
let atlas: Atlas | undefined
let stopDetailStatus: (() => void) | undefined
let stopCatalogStatus: (() => void) | undefined
let stopImageryStatus: (() => void) | undefined
let stopBackdropStatus: (() => void) | undefined
let labels: ReturnType<typeof mountSkyLabels> | undefined
let labelLayout: ResizeObserver | undefined
let wantedLayers = noLayers
let wantedOverlays = defaults
let soloSurvey: typeof SurveyId.Type | null = null
let overlayFrame = 0, preferenceTimer = 0
let controls: ReturnType<typeof bindMotionControls> | undefined
let optics: ReturnType<typeof mountOptics> | undefined
let clue: ReturnType<typeof mountMosaicClue> | undefined
let activeOptic: HTMLImageElement | HTMLCanvasElement | undefined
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
function savedOverlays() {
  try {
    return decodePreferences(localStorage.getItem(surveySettingsKey))
  } catch {
    return defaults
  }
}
function savedSources(available: typeof TelescopeSources.Type) {
  try {
    const saved = Schema.decodeUnknownSync(TelescopeSources)(JSON.parse(localStorage.getItem(sourcesKey) ?? "null"))
    const matching = available.filter(source => saved.includes(source))
    if (matching.length) return matching
  } catch {
    // Missing or invalid selection follows the available catalog.
  }
  return available
}
function savedDifficulty() {
  try {
    return Schema.decodeUnknownSync(Difficulty)(localStorage.getItem(difficultyKey))
  } catch {
    return defaultDifficulty
  }
}
const saveDifficulty = Command.make("SaveDifficulty", { args: { difficulty: Difficulty } },
  ({ difficulty }) => Effect.sync(() => {
    try {
      localStorage.setItem(difficultyKey, difficulty)
    } catch {
      // An explicit selection still works without storage.
    }
    return M.Done()
  }))
const saveSources = Command.make("SaveSources", { args: { sources: Schema.Array(TelescopeSource), all: Schema.Boolean } },
  ({ sources, all }) => Effect.sync(() => {
    try {
      if (all) localStorage.removeItem(sourcesKey)
      else if (sources.length) localStorage.setItem(sourcesKey, JSON.stringify(sources))
    } catch {
      // Play does not depend on remembering the selection.
    }
    return M.Done()
  }))
function savedRoom() {
  try {
    return Schema.decodeUnknownSync(RoomCredentials)(JSON.parse(localStorage.getItem(roomKey) ?? "null"))
  } catch {
    return null
  }
}
const saveRoom = Command.make("SaveRoom", { args: { credentials: Schema.NullOr(RoomCredentials) } }, ({ credentials }) => Effect.sync(() => {
  try {
    if (credentials) localStorage.setItem(roomKey, JSON.stringify(credentials))
    else localStorage.removeItem(roomKey)
  } catch {
    // A live room works even if the browser cannot remember it.
  }
  return M.Done()
}))
function onlineFailure(error: unknown, epoch: number, poll = false) {
  if (error instanceof OnlineError) return M.OnlineFailed({ epoch, message: error.message, code: error.code, poll })
  return M.OnlineFailed({ epoch, message: "Online play is unavailable. Try again or continue solo.", code: "unreachable", poll })
}
const net = Command.make("OnlineRequest", { args: {
  action: OnlineAction, epoch: Schema.Number, nickname: Schema.String, code: Schema.String, difficulty: Difficulty,
  credentials: Schema.NullOr(RoomCredentials), index: Schema.Number, guess: Schema.optionalKey(Guess), guesses: Schema.Array(Guess),
  sources: TelescopeSources, seed: Schema.String,
} }, args => Effect.promise(async () => {
  const { action, epoch, nickname, code, difficulty, credentials, index, guess, guesses, sources, seed } = args
  try {
    if (action === "scores") return M.ScoresReceived({ epoch, scores: await client.leaderboard(difficulty, sources), submitted: false })
    if (action === "submit") return M.ScoresReceived({ epoch, scores: await client.submitSolo({ nickname, difficulty, sources, seed, guesses }), submitted: true })
    if (action === "create" || action === "join") {
      let session
      if (action === "create") session = await client.createRoom({ nickname, difficulty, sources })
      else session = await client.joinRoom({ nickname, code })
      return M.RoomReceived({ epoch, poll: false, credentials: session.credentials, room: session.state })
    }
    if (!credentials) return M.OnlineFailed({ epoch, message: "Join or create a room first.", code: "invalid_session", poll: false })
    let room
    if (action === "start") room = await client.startRoom(credentials)
    else if (action === "advance") room = await client.advanceRoom(credentials, index)
    else if (action === "finish") room = await client.finishRoom(credentials, index)
    else if (action === "lock" && guess) room = await client.lockRound(credentials, index, guess)
    else room = await client.getRoom(credentials)
    return M.RoomReceived({ epoch, poll: false, credentials, room })
  } catch (error) {
    return onlineFailure(error, epoch)
  }
}))
const requestArgs = (m: Model, action: typeof OnlineAction.Type, sources: typeof TelescopeSources.Type, difficulty = m.difficulty) => ({
  action, difficulty, epoch: m.netEpoch, nickname: m.nickname, code: m.roomCode,
  credentials: m.credentials, index: m.index, guesses: m.guesses, sources, seed: m.seed,
})
const roomSubmitted = (m: Model) => !!m.room?.submittedPlayerIds.includes(m.room.selfId)
const roomReady = (m: Model) => !!m.room?.readyPlayerIds.includes(m.room.selfId)
const guessWaiting = (m: Model) => roomSubmitted(m) || m.pending === "lock"
const canAttemptLock = (m: Model) => m.phase === "Guessing" && m.mode === "Guess" &&
  m.atlas && m.photo === "Ready" && !guessWaiting(m) && !(m.room && m.pending)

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
    const [response, supplemental, mosaics] = await Promise.all([
      fetch(`${BASE}rounds.json`), fetch(`${BASE}supplemental-rounds.json`), loadMosaicBoards(),
    ])
    if (!response.ok) throw new Error(`Catalog request returned ${response.status}`)
    if (!supplemental.ok) throw new Error(`Supplemental catalog request returned ${supplemental.status}`)
    const rounds = mergeSupplementalCatalog(await supplemental.json(), decodeCatalog(await response.json()))
    boards = mosaics
    const seed = newSeed()
    return M.Loaded({ rounds, seed })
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
  atlas?.setSimbadVisible(layers.simbad)
  requestAnimationFrame(watchLabelLayout)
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
      if (atlas) applyOverlays(atlas)
    })
    return M.Done()
  }))
const retrySurvey = Command.make("RetrySurvey", { args: { id: SurveyId } }, ({ id }) => Effect.sync(() => {
  atlas?.retryImageryLayer(id)
  return M.Done()
}))
function storeOverlays() {
  preferenceTimer = 0
  try {
    localStorage.setItem(surveySettingsKey, JSON.stringify(storagePreferences(wantedOverlays)))
  } catch {
    // Preferences are optional when storage is blocked.
  }
}
const boot = Command.make("Boot", { args: { round: Round, difficulty: Difficulty, seed: Schema.String } }, ({ round, difficulty, seed }) => Effect.promise(async () => {
  try {
    const host = document.getElementById("atlas")
    if (!host) return M.AtlasFailed()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const { startAtlas, boundary, mountLabels } = await warmSky()
    atlas = startAtlas(host, boundary, readout, point => events.dispatchEvent(new CustomEvent("pin", { detail: point })),
      degrees => writeReading("roll-reading", `${degrees.toFixed(0)}°`),
      ([width]) => writeReading("fov-reading", `${Number(width.toPrecision(3))}°`))
    stopDetailStatus = atlas.subscribeDetailStatus(status => events.dispatchEvent(new CustomEvent("sky-detail", { detail: status })))
    stopCatalogStatus = atlas.subscribeSimbadStatus(status => events.dispatchEvent(new CustomEvent("simbad-status", { detail: status })))
    stopImageryStatus = atlas.subscribeImageryLayersStatus(status => events.dispatchEvent(new CustomEvent("imagery-status", { detail: status })))
    stopBackdropStatus = atlas.subscribeImageryBackdropStatus(status => events.dispatchEvent(new CustomEvent("imagery-backdrop", { detail: status })))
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
    return M.AtlasReady()
  } catch {
    stopDetailStatus?.()
    stopDetailStatus = undefined
    stopCatalogStatus?.()
    stopCatalogStatus = undefined
    stopImageryStatus?.()
    stopImageryStatus = undefined
    stopBackdropStatus?.()
    stopBackdropStatus = undefined
    labelLayout?.disconnect()
    labels?.destroy()
    labels = undefined
    atlas?.dispose()
    atlas = undefined
    return M.AtlasFailed()
  }
}))
function unmountOptics() {
  activeOptic = undefined
  clue?.destroy()
  clue = undefined
  optics?.destroy()
  optics = undefined
}
let latestPhoto = 0
const decodePhoto = Command.make("DecodePhoto", { args: {
  request: Schema.Number, catalog: Catalog, seed: Schema.String, sources: TelescopeSources, index: Schema.Number,
} }, ({ request, catalog, seed, sources, index }) => Effect.promise(async () => {
  latestPhoto = request
  await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  try {
    if (request !== latestPhoto) return M.Done()
    const port = document.getElementById("optics"), surface = document.getElementById("observation-image")
    const backdrop = document.getElementById("observation-backdrop")
    if (!port) return M.Photo({ request, ready: false })
    if (surface instanceof HTMLCanvasElement) {
      unmountOptics()
      const round = observationAt(catalog, seed, sources, index)
      if (round.kind !== "mosaic") return M.Photo({ request, ready: false })
      const image = await loadMosaicImage(round.board)
      if (request !== latestPhoto || !surface.isConnected) return M.Done()
      if (backdrop instanceof HTMLCanvasElement) drawOpticBackdrop(backdrop, image, round.crop.bounds)
      clue = mountMosaicClue(surface, round.board, round.crop, image)
      optics = mountOptics(port, clue)
      activeOptic = surface
    } else if (surface instanceof HTMLImageElement) {
      if (activeOptic !== surface) unmountOptics()
      await surface.decode()
      if (request !== latestPhoto || !surface.isConnected) return M.Done()
      if (backdrop instanceof HTMLCanvasElement) drawOpticBackdrop(backdrop, surface)
      if (activeOptic !== surface) {
        optics = mountOptics(port, imageOpticalSource(surface))
        activeOptic = surface
      } else optics?.fit()
    } else return M.Photo({ request, ready: false })
    return M.Photo({ request, ready: true })
  } catch {
    return M.Photo({ request, ready: false })
  }
}))
const discardPhoto = Command.make("DiscardPhoto", {}, () => Effect.sync(() => {
  latestPhoto++
  unmountOptics()
  return M.Done()
}))
const photoArgs = (m: Model, sources: typeof TelescopeSources.Type, request: number, index = m.index, seed = m.seed) =>
  ({ request, catalog: m.catalog, seed, sources, index })
const fitOptics = Command.make("FitOptics", { args: { fill: Schema.Boolean } }, ({ fill }) => Effect.sync(() => {
  optics?.fit(fill)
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
  round: Schema.optionalKey(Round), point: Schema.optionalKey(Coordinate), difficulty: Schema.optionalKey(Difficulty), seed: Schema.optionalKey(Schema.String),
} }, ({ round, point, difficulty, seed }) => Effect.sync(() => {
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

const tourCopy = {
  1: ["Tap Guess to place your pin", "Open the sky map using this preview."],
  2: ["Read the clues", "Open Hints for up to two clues, including the constellation."],
  3: ["Place a sky pin", "Drag to steer, pinch or scroll to zoom, and roll to align the field. Tap the sky or use Pin center to mark a position."],
  4: ["Explore projection", "Try another projection to see the sky drawn differently. Your pin stays put."],
  5: ["Explore overlays", "Try the Coordinate grid switch. Markings sit above the imagery."],
  6: ["Explore surveys", "Try a survey switch or its Opacity slider. Fainter layers let imagery underneath show through."],
  7: ["Estimate distance from Earth", "Choose a distance, then select Set range to confirm it. You can also set the starting estimate without moving the slider."],
  8: ["Lock both inputs", "Lock Coordinates needs your sky pin and a confirmed distance. If either is missing, it will point you to the control."],
}
const tourLast = 8
const opposite = (mode: Model["mode"]) => {
  if (mode === "Guess") return "Observation"
  return "Guess"
}
const isFlight = (m: Model) => m.phase === "Guessing" || m.phase === "Reveal"
const visibleLayers = (m: Model) => {
  if (m.phase === "Guessing" && m.mode === "Guess") return m.overlays.layers
  return noLayers
}
const difficultyCopy = {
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
const backdropCopy = {
  loading: "Connecting to the temporary DSS2 background. There’s no active full-sky survey yet.",
  ready: "DSS2 is the temporary background until an active full-sky survey is configured. Your selections are unchanged.",
  unavailable: "The temporary DSS2 background is unavailable. Retry it or try another full-sky survey.",
}
const overlayNames = { stars: "Stars", constellations: "Constellations", galaxies: "Galaxies", simbad: "SIMBAD", grid: "Coordinate grid" }
function opacityValue(value: string) {
  if (value.trim()) return Math.max(0, Math.min(1, Number(value) / 100 || 0))
  return 0
}

const Game = Html.component({ name: "AstraGuessr", model: Model, message: M }).make({
  init: $ => {
    wantedOverlays = savedOverlays()
    const difficulty = savedDifficulty()
    return $.set({
    ...resetRound, phase: "Loading", mode: "Observation", error: "", atlas: false, atlasError: false,
    ...noHistory, catalog: [], round: null, romanCrop: false, index: 0, galactic: false, tour: 0, difficulty, preferredDifficulty: difficulty, seed: "",
    sources: [], availableSources: [],
    overlays: wantedOverlays,
    soloSurvey: null, imageryStatuses: {}, backdropStatus: "off", expanded: false, photo: "Loading", photoRequest: 0, photoAttempt: 0,
    detailStatus: "idle", catalogStatus: "off",
    online: "Closed", scoreMode: difficulty, scores: [], nickname: "", roomCode: "", credentials: savedRoom(), room: null,
    netEpoch: 0, pending: null, onlineError: "", pollError: "", savedScore: false, music: "Off",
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
      return $.evolve({ difficulty, preferredDifficulty: difficulty }).run(saveDifficulty.make({ difficulty }))
    },
    Source: ($, { source }) => {
      const m = $.model
      if (m.phase !== "Select" || m.room || !m.availableSources.includes(source)) return m
      const included = m.sources.includes(source)
      const sources = m.availableSources.filter(entry => (entry !== source && m.sources.includes(entry)) || entry === source && !included)
      return $.evolve({ sources }).run(saveSources.make({ sources, all: sources.length === m.availableSources.length }))
    },
    AllSources: $ => {
      const m = $.model
      if (m.phase !== "Select" || m.room) return m
      return $.evolve({ sources: m.availableSources }).run(saveSources.make({ sources: m.availableSources, all: true }))
    },
    Start: $ => {
      const m = $.model, sources = selectedSources(m)
      if (m.phase !== "Select" || m.room || Option.isNone(sources)) return m
      const entry = observationAt(m.catalog, m.seed, sources.value, 0)
      const round = entry.observation, request = m.photoRequest + 1
      let tour: typeof Tour.Type = 0
      if (!hasSeenTour()) tour = 1
      const update = $.evolve({ phase: "Guessing", round, romanCrop: entry.kind === "mosaic", tour,
        photo: "Loading", photoRequest: request, photoAttempt: 0 })
      const roundArgs = { round, difficulty: m.difficulty, seed: m.seed }
      const commands = [m.atlas && syncAtlas.make(roundArgs) || boot.make(roundArgs), decodePhoto.make(photoArgs(m, sources.value, request, 0))]
      if (tour === 1) return update.run(...commands, HtmlCommand.focus(PipFocus, done))
      return update.run(...commands, HtmlCommand.focus(OpticFocus, done))
    },
    Reselect: $ => {
      const m = $.model
      if (m.phase !== "Summary") return m
      return $.evolve({
        ...resetRound, ...noHistory, phase: "Select", mode: "Observation", index: 0, expanded: false, round: null, romanCrop: false, seed: newSeed(),
        difficulty: m.preferredDifficulty,
        online: "Closed", room: null, pending: null, onlineError: "", pollError: "", netEpoch: m.netEpoch + 1, savedScore: false,
        photo: "Loading", photoAttempt: 0,
      }).run(discardPhoto.make(), HtmlCommand.focus(SelectFocus, done))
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
      const sources = selectedSources(m)
      if (m.photo !== "Error" || Option.isNone(sources)) return m
      const request = m.photoRequest + 1
      return $.evolve({ photo: "Loading", photoRequest: request, photoAttempt: m.photoAttempt + 1 })
        .run(decodePhoto.make(photoArgs(m, sources.value, request)))
    },
    Failed: ($, { error }) => $.evolve({ phase: "Error", error }),
    AtlasReady: $ => {
      const m = $.model
      const update = $.evolve({ atlas: true, atlasError: false })
      if (m.phase !== "Reveal") return update
      if (Option.isSome(m.pin)) return update.run(syncAtlas.make({ point: m.pin.value }), steer.make({ action: "reveal" }))
      return update.run(steer.make({ action: "reveal" }))
    },
    AtlasFailed: $ => $.evolve({ atlasError: true, detailStatus: "idle", catalogStatus: "off" }),
    Retry: $ => {
      const round = current($.model)
      if ($.model.atlas || !$.model.atlasError || !round) return $.model
      return $.evolve({ atlasError: false }).run(boot.make({ round, difficulty: $.model.difficulty, seed: $.model.seed }))
    },
    Done: $ => $.model,
    MusicChanged: ($, { state }) => $.evolve({ music: state }),
    DetailChanged: ($, { status }) => $.evolve({ detailStatus: status }),
    CatalogChanged: ($, { status }) => $.evolve({ catalogStatus: status }),
    ToggleCamera: $ => $.evolve({ cameraOpen: !$.model.cameraOpen, hintsOpen: false, inspector: null })
      .run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    ResultDetails: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      const update = $.evolve({ resultOpen: !m.resultOpen, cameraOpen: false, science: false })
      if (m.resultOpen && m.mode === "Guess") return update.run(steer.make({ action: "reveal" }))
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
      inspector: $.model.inspector !== inspector && inspector || null, cameraOpen: false, hintsOpen: false,
    })
      .run(stopMotion.make(), setLabels.make({ layers: visibleLayers($.model) })),
    DismissInspector: $ => {
      const m = $.model
      if (!m.inspector) return m
      return $.evolve({ inspector: null }).run(HtmlCommand.focus(InspectorFocus[m.inspector], done))
    },
    ChooseProjection: ($, { id }) => {
      const m = $.model
      const overlays = { ...m.overlays, projection: id }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }))
    },
    ToggleSurvey: ($, { id }) => {
      const m = $.model
      const surveys = editSurvey(m.overlays.surveys, id, layer => ({ ...layer, enabled: !layer.enabled }))
      const overlays = { ...m.overlays, surveys }
      return $.evolve({ overlays, soloSurvey: null }).run(setOverlays.make({ preferences: overlays, solo: null }))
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
      const surveys = moveSurvey(m.overlays.surveys, id, index)
      if (surveys === m.overlays.surveys) return m
      const overlays = { ...m.overlays, surveys }
      return $.evolve({ overlays }).run(setOverlays.make({ preferences: overlays, solo: m.soloSurvey }))
    },
    SurveyOpacity: ($, { id, value }) => {
      const m = $.model
      const surveys = editSurvey(m.overlays.surveys, id, layer => ({ ...layer, opacity: value }))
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
    BackdropChanged: ($, { status }) => $.evolve({ backdropStatus: status }),
    Escape: $ => {
      const m = $.model
      if (m.tour !== 0) return $.evolve({ tour: 0, inspector: null })
        .run(saveTour.make(), setLabels.make({ layers: visibleLayers(m) }), HtmlCommand.focus(GuideFocus, done))
      if (m.inspector) return $.evolve({ inspector: null }).run(HtmlCommand.focus(InspectorFocus[m.inspector], done))
      return m
    },
    Pin: ($, { point }) => {
      const m = $.model
      if (m.phase !== "Guessing" || m.mode !== "Guess" || roomSubmitted(m) || m.pending === "lock") return m
      const command = syncAtlas.make({ point })
      const placed = { pin: Option.some(point), missingGuess: { ...m.missingGuess, pin: false } }
      if (m.tour === 2 || m.tour === 3) return $.evolve({ ...placed, tour: 4, inspector: "projection" })
        .run(command, HtmlCommand.focus(GuideNext, done))
      return $.evolve(placed).run(command)
    },
    Range: ($, { value }) => {
      if ($.model.phase !== "Guessing" || roomSubmitted($.model) || $.model.pending === "lock") return $.model
      return $.evolve({ range: reviseRange($.model.range, value) })
    },
    SetRange: $ => {
      const m = $.model
      if (m.phase !== "Guessing" || roomSubmitted(m) || m.pending === "lock") return m
      const range = { ...m.range, accepted: true }
      const confirmed = { range, missingGuess: { ...m.missingGuess, range: false } }
      if (m.tour === 7) return $.evolve({ ...confirmed, tour: 8 }).run(HtmlCommand.focus(LockFocus, done))
      return $.evolve(confirmed)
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
      return $.run(steer.make({ action }))
    },
    Fit: ($, { fill }) => $.run(fitOptics.make({ fill })),
    Science: $ => $.evolve({ science: !$.model.science }),
    TourStart: $ => {
      if ($.model.phase !== "Guessing") return $.model
      return $.evolve({ mode: "Observation", tour: 1, hintsOpen: false, inspector: null })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(PipFocus, done))
    },
    TourNext: $ => {
      switch ($.model.tour) {
        case 2: return $.evolve({ mode: "Guess", tour: 3, hintsOpen: false })
          .run(stopMotion.make(), setLabels.make({ layers: $.model.overlays.layers }), refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
        case 3: return $.evolve({ tour: 4, inspector: "projection", cameraOpen: false }).run(HtmlCommand.focus(GuideNext, done))
        case 4: return $.evolve({ tour: 5, inspector: "overlays", hintsOpen: false }).run(HtmlCommand.focus(GuideNext, done))
        case 5: return $.evolve({ tour: 6, inspector: "surveys", hintsOpen: false }).run(HtmlCommand.focus(GuideNext, done))
        case 6: return $.evolve({ tour: 7, inspector: null, hintsOpen: false }).run(HtmlCommand.focus(RangeFocus, done))
        case 7: return $.evolve({ tour: 8 }).run(HtmlCommand.focus(LockFocus, done))
        default: return $.evolve({ tour: 0, inspector: null }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
      }
    },
    TourEnd: $ => {
      if ($.model.tour === 0) return $.model
      return $.evolve({ tour: 0, inspector: null }).run(saveTour.make(), HtmlCommand.focus(GuideFocus, done))
    },
    Submit: $ => {
      const m = $.model, round = current(m), sources = selectedSources(m)
      if (!canAttemptLock(m) || !round || Option.isNone(sources)) return m
      const guess = lockedGuess(m.pin, m.range)
      if (!guess) {
        const missingGuess = { pin: Option.isNone(m.pin), range: !m.range.accepted }
        const update = $.evolve({ missingGuess, inspector: null, cameraOpen: false, hintsOpen: false })
        if (missingGuess.pin) return update.run(HtmlCommand.focus(PinCenterFocus, done))
        return update.run(HtmlCommand.focus(SetRangeFocus, done))
      }
      const knownGuess = { roundId: round.id, ...guess }
      if (m.room) {
        return $.evolve({ pending: "lock", onlineError: "" }).run(net.make({ ...requestArgs(m, "lock", sources.value), guess: knownGuess }))
      }
      const result = { ...score(round, guess.pin, guess.lightYears), guessLy: guess.lightYears }
      let guesses = m.guesses
      if (guesses.length < leaderboardSampleSize) guesses = [...guesses, knownGuess]
      return $.evolve({ ...recordResult(m, round, m.index, result), phase: "Reveal", mode: "Guess", tour: 0,
        hintsOpen: false, inspector: null, cameraOpen: false, resultOpen: false, guesses })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), steer.make({ action: "reveal" }), saveTour.make(), HtmlCommand.focus(RevealFocus, done))
    },
    Next: $ => {
      const m = $.model
      const sources = selectedSources(m)
      if (m.phase !== "Reveal" || Option.isNone(sources)) return m
      if (m.room) {
        if (m.pending || roomReady(m)) return m
        return $.evolve({ pending: "advance", onlineError: "" }).run(net.make(requestArgs(m, "advance", sources.value)))
      }
      const index = m.index + 1, entry = observationAt(m.catalog, m.seed, sources.value, index), round = entry.observation
      const request = m.photoRequest + 1
      return $.evolve({ ...resetRound, phase: "Guessing", mode: "Observation", index, round, romanCrop: entry.kind === "mosaic",
        tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0 })
        .run(stopMotion.make(), syncAtlas.make({ round, difficulty: m.difficulty, seed: m.seed }),
          decodePhoto.make(photoArgs(m, sources.value, request, index)), HtmlCommand.focus(OpticFocus, done))
    },
    Finish: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      if (m.room) {
        if (m.pending || m.room.selfId !== m.room.hostId) return m
        return $.evolve({ pending: "finish", onlineError: "" }).run(net.make(requestArgs(m, "finish", m.room.sources)))
      }
      return $.evolve({ phase: "Summary", mode: "Observation", tour: 0, science: false, round: null, inspector: null })
        .run(stopMotion.make(), discardPhoto.make(), HtmlCommand.focus(SummaryFocus, done))
    },
    Online: ($, { panel }) => {
      const m = $.model
      if (m.room || (m.phase !== "Select" && m.phase !== "Summary")) return m
      const epoch = m.netEpoch + 1
      const sources = selectedSources(m)
      if (panel === "Scores" && Option.isSome(sources)) {
        return $.evolve({ online: panel, scoreMode: m.difficulty, scores: [], netEpoch: epoch, pending: "scores", onlineError: "" })
          .run(net.make({ ...requestArgs(m, "scores", sources.value), epoch }), HtmlCommand.focus(OnlineFocus, done))
      }
      if (panel === "Scores") return m
      const update = $.evolve({ online: panel, netEpoch: epoch, pending: null, onlineError: "" })
      if (panel === "Rooms") return update.run(HtmlCommand.focus(OnlineFocus, done))
      if (m.phase === "Summary") return update.run(HtmlCommand.focus(SummaryFocus, done))
      return update.run(HtmlCommand.focus(SelectFocus, done))
    },
    ScoreMode: ($, { difficulty }) => {
      const m = $.model
      const sources = selectedSources(m)
      if (m.online !== "Scores" || m.pending === "submit" || Option.isNone(sources)) return m
      const epoch = m.netEpoch + 1
      return $.evolve({ scoreMode: difficulty, scores: [], onlineError: "", pending: "scores", netEpoch: epoch })
        .run(net.make({ ...requestArgs(m, "scores", sources.value, difficulty), epoch }))
    },
    Nickname: ($, { value }) => $.evolve({ nickname: value }),
    RoomCode: ($, { value }) => $.evolve({ roomCode: value.toUpperCase() }),
    Net: ($, { action }) => {
      const m = $.model
      if (m.pending) return m
      if ((action === "create" || action === "join" || action === "submit") && !m.nickname.trim()) {
        return $.evolve({ onlineError: "Enter a guest name first." })
      }
      if (action === "join" && !/^[A-Z2-9]{8}$/.test(m.roomCode.trim())) {
        return $.evolve({ onlineError: "Enter the eight-character room code shared by your host." })
      }
      if (action === "submit" && (m.phase !== "Summary" || m.room || m.savedScore || m.guesses.length !== leaderboardSampleSize)) return m
      const sources = selectedSources(m)
      if (Option.isNone(sources) && action !== "join" && action !== "resume") return $.evolve({ onlineError: "Select at least one telescope." })
      const args = requestArgs(m, action, Option.getOrElse(sources, () => m.availableSources))
      if (action === "scores") return $.evolve({ pending: action, onlineError: "" })
        .run(net.make({ ...args, difficulty: m.scoreMode }))
      return $.evolve({ pending: action, onlineError: "" }).run(net.make(args))
    },
    LeaveRoom: $ => {
      const m = $.model
      return $.evolve({
        ...resetRound, ...noHistory, phase: "Select", mode: "Observation", online: "Closed", room: null, credentials: null,
        difficulty: m.preferredDifficulty,
        pending: null, onlineError: "", pollError: "", netEpoch: m.netEpoch + 1, index: 0, round: null, romanCrop: false, seed: newSeed(),
        savedScore: false, expanded: false, tour: 0, photo: "Loading", photoAttempt: 0,
      }).run(saveRoom.make({ credentials: null }), stopMotion.make(), setLabels.make({ layers: noLayers }),
        discardPhoto.make(), HtmlCommand.focus(SelectFocus, done))
    },
    ScoresReceived: ($, { epoch, scores, submitted }) => {
      const m = $.model
      if (m.netEpoch !== epoch) return m
      if (submitted) return $.evolve({ pending: null, onlineError: "", savedScore: true, scoreMode: m.difficulty, scores })
      return $.evolve({ pending: null, onlineError: "", scores })
    },
    OnlineFailed: ($, { epoch, message, code, poll }) => {
      const m = $.model
      if (m.netEpoch !== epoch) return m
      if ((code === "invalid_room" || code === "invalid_session") && (m.room || m.pending === "resume")) {
        return $.evolve({ credentials: null, pending: null, onlineError: message, pollError: "" })
          .run(saveRoom.make({ credentials: null }))
      }
      if (poll) return $.evolve({ pollError: "Room connection interrupted. Reconnecting…" })
      return $.evolve({ pending: null, onlineError: message })
    },
    RoomReceived: ($, { epoch, poll, credentials, room }) => {
      const m = $.model
      if (m.netEpoch !== epoch || (poll && !m.credentials)) return m
      const sameRound = m.room?.phase === room.phase && m.room.roundIndex === room.roundIndex
      const base = { pending: poll && m.pending || null, pollError: "", onlineError: poll && sameRound && m.onlineError || "" }
      if (m.room && room.revision <= m.room.revision) return $.evolve(base)
      const updateState = { ...base, credentials, room }
      if (room.phase === "lobby") {
        const update = $.evolve({ ...updateState, online: "Rooms", difficulty: room.difficulty, sources: room.sources })
        if (!m.room) return update.run(saveRoom.make({ credentials }))
        return update
      }
      if (!room.sources.every(source => m.availableSources.includes(source))) {
        return $.evolve({ ...base, onlineError: "This room uses a telescope not available in this version. Reload to update the game." })
      }
      const entry = observationAt(m.catalog, room.seed, room.sources, room.roundIndex), round = entry.observation
      if (round.id !== room.roundId) {
        return $.evolve({ ...base, onlineError: "Room and image catalog versions differ. Reload to update the game." })
      }
      const incoming = { ...updateState, round, romanCrop: entry.kind === "mosaic", sources: room.sources,
        difficulty: room.difficulty, seed: room.seed, index: room.roundIndex }
      if (room.phase === "finished") return $.evolve({ ...incoming, credentials: null, online: "Closed",
        phase: "Summary", mode: "Observation", tour: 0, science: false, round: null, inspector: null })
        .run(saveRoom.make({ credentials: null }), stopMotion.make(), discardPhoto.make(), setLabels.make({ layers: noLayers }),
          HtmlCommand.focus(SummaryFocus, done))
      const newRound = !m.room || m.room.phase === "lobby" || m.index !== room.roundIndex
      const args = { round, difficulty: room.difficulty, seed: room.seed }
      if (room.phase === "reveal") {
        if (!newRound && m.phase === "Reveal") return $.evolve(incoming)
        const own = room.ownResult
        const revealPin = Option.fromNullishOr(own?.guess.pin)
        const record = own && recordResult(m, round, room.roundIndex, { ...own, guessLy: own.guess.lightYears })
        const request = m.photoRequest + Number(newRound)
        const update = $.evolve({ ...incoming, ...record, pin: revealPin, phase: "Reveal", mode: "Guess", online: "Closed",
          tour: 0, hintsOpen: false, inspector: null, cameraOpen: false, resultOpen: false,
          photo: newRound && "Loading" || m.photo, photoRequest: request, photoAttempt: 0 })
        const commands = [stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(RevealFocus, done), saveRoom.make({ credentials })]
        if (newRound) {
          const photoCommand = decodePhoto.make(photoArgs(m, room.sources, request, room.roundIndex, room.seed))
          if (!m.atlas) return update.run(...commands, photoCommand, boot.make(args))
          if (own) commands.push(syncAtlas.make({ ...args, point: own.guess.pin }))
          else commands.push(syncAtlas.make(args))
          return update.run(...commands, photoCommand, steer.make({ action: "reveal" }), saveTour.make())
        }
        if (own) commands.push(syncAtlas.make({ point: own.guess.pin }))
        return update.run(...commands, steer.make({ action: "reveal" }), saveTour.make())
      }
      if (!newRound) return $.evolve(incoming)
      const request = m.photoRequest + 1
      let tour: typeof Tour.Type = 0
      if (room.roundIndex === 0 && !hasSeenTour()) tour = 1
      const update = $.evolve({ ...resetRound, ...incoming, mode: "Observation", phase: "Guessing", online: "Closed",
        tour, photo: "Loading", photoRequest: request, photoAttempt: 0 })
      return update.run(saveRoom.make({ credentials }), stopMotion.make(), setLabels.make({ layers: noLayers }),
        m.atlas && syncAtlas.make(args) || boot.make(args),
        decodePhoto.make(photoArgs(m, room.sources, request, room.roundIndex, room.seed)), HtmlCommand.focus(OpticFocus, done))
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
    Subscription.make("shortcuts", Stream.fromEventListener<KeyboardEvent>(window, "keydown").pipe(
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
    model.room && model.credentials && model.room.phase !== "finished" && Subscription.make("room", Stream.tick("1500 millis").pipe(
      Stream.mapEffect(() => Effect.promise(async () => {
        const { credentials, netEpoch: epoch } = model
        if (!credentials) return M.Done()
        try {
          return M.RoomReceived({ epoch, poll: true, credentials, room: await client.getRoom(credentials) })
        } catch (error) {
          return onlineFailure(error, epoch, true)
        }
      })),
    )),
  ],
  view: (h, m) => {
    const round = current(m), result = m.result
    const comparison = m.phase === "Reveal" && round && result && Option.isSome(m.pin) && compareReveal({
      guess: { point: m.pin.value, rangeLy: result.guessLy },
      target: { point: round.center, rangeLy: round.distanceLy },
      angleDeg: result.angle, skyPoints: result.direction, rangePoints: result.distance,
    })
    const flight = isFlight(m), reveal = m.phase === "Reveal", guessing = m.phase === "Guessing"
    const allSources = m.sources.length === m.availableSources.length
    const canFinish = !m.room || m.room.selfId === m.room.hostId
    const canRank = !m.room && m.guesses.length === leaderboardSampleSize
    const sourceNames = m.sources.join(" · ")
    let roomCount = 0
    if (m.room) roomCount = m.room.roundIndex + 1
    const observation = m.mode === "Observation", preview = opposite(m.mode)
    const pipGuide = observation && guessing && m.tour === 1
    const pinSet = Option.isSome(m.pin), rangeSet = m.range.accepted
    const waiting = guessWaiting(m)
    const canLock = canAttemptLock(m)
    const fieldStatus = (set: boolean, missing: boolean) => {
      if (set) return "provided"
      if (missing) return "missing"
      return "pending"
    }
    const button = (label: string, message: Message, cls = "", variant = "secondary") => h.button
      .class(`eu-btn ${cls}`).attrs({ type: "button", "data-variant": variant }).on("click", message).children(label)
    const toggle = (label: string, selected: boolean, message: Message) => h.button.class("eu-toggle").attrs({
      type: "button", "aria-pressed": yes(selected),
    }).on("click", message).children(label)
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
    const enabledSurveys = m.overlays.surveys.filter(layer => layer.enabled).reverse()
    const surveyRows = [...enabledSurveys, ...skySurveys.flatMap(({ id }) => {
      const layer = m.overlays.surveys.find(candidate => candidate.id === id) ?? defaultSurvey(id)
      if (layer.enabled) return []
      return [layer]
    })]
    const surveyIndex = (id: typeof SurveyId.Type) => m.overlays.surveys.findIndex(layer => layer.id === id)
    const hold = (symbol: string, label: string, motion: SkyMotion) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label, "data-sky-motion": motion, disabled: present(!m.atlas) }).children(symbol)
    const identity = () => h.img.class("identity-lockup").attrs({
      src: `${BASE}astraguessr-lockup.svg`, alt: "AstraGuessr", width: "1876", height: "280",
    })
    const netButton = (label: string, action: typeof OnlineAction.Type, disabled = false, variant = "secondary") => h.button
      .class("eu-btn").attrs({ type: "button", disabled: present(disabled || m.pending !== null), "data-variant": variant })
      .on("click", M.Net({ action })).children(label)
    const guest = () => h.label.class("online-field").children("Guest name",
      h.input.attrs({ type: "text", maxlength: "24", autocomplete: "nickname", placeholder: "Your nickname" })
        .value(m.nickname).on("input", ({ value }) => M.Nickname({ value })))
    const standings = (room: RoomState) => h.ol.class("standings").attr("aria-label", "Room standings").children(
      ...room.standings.map(player => h.li.children(h.strong.children(player.nickname),
        player.id === room.selfId && h.span.children("You"), h.output.children(number.format(player.score)))),
    )
    const badge = (label: string, status: ReturnType<typeof fieldStatus>) => {
      let variant = "amber"
      if (status === "provided") variant = "mint"
      return h.span.class("eu-badge status-badge").attr("data-variant", variant).children(label)
    }
    const sighting = (label: string, entry: { ra: string; dec: string; rangeLy: number }) => h.div.class("sighting").children(
      h.h2.children(label),
      h.div.children(h.span.children("RA"), h.strong.children(entry.ra)),
      h.div.children(h.span.children("Dec"), h.strong.children(entry.dec)),
      h.div.class("sighting-range").children(h.span.children("From Earth"), h.strong.children(lightYears(entry.rangeLy))),
    )
    const tip = (step: Step, placement = "") => {
      if (m.tour !== step || !guessing) return null
      const [title, copy] = tourCopy[step]
      let next = "Next"
      if (step === tourLast) next = "Got it"
      return h.aside.class(`eu-tooltip tour-tip tour-${step} ${placement}`).attrs({
        id: `guide-${step}`, "aria-label": `Flight guide, step ${step} of ${tourLast}`, role: "region", "aria-live": "polite",
      }).children(
        h.span.class("tip-index").children(`FLIGHT GUIDE / ${step} OF ${tourLast}`), h.strong.children(title), h.p.children(copy),
        h.div.class("tip-actions").children(
          h.button.class("tip-skip").attr("type", "button").on("click", M.TourEnd()).children("Skip tour"),
          step !== 1 && h.button.ref(GuideNext).class("eu-btn").attrs({ type: "button", "data-variant": "primary" }).on("click", M.TourNext()).children(next),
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
    const pinned = Option.map(m.pin, sexagesimal)
    const pinState = fieldStatus(pinSet, m.missingGuess.pin), rangeState = fieldStatus(rangeSet, m.missingGuess.range)
    let lockCopy = "Set a sky pin and distance to lock."
    if (pinSet) lockCopy = "Confirm a distance to lock."
    if (rangeSet) lockCopy = "Place a sky pin to lock."
    if (pinSet && rangeSet) lockCopy = "Sky pin and distance ready."
    if (m.missingGuess.pin && m.missingGuess.range) lockCopy = "Sky pin and distance are missing."
    else if (m.missingGuess.pin) lockCopy = "Sky pin is missing."
    else if (m.missingGuess.range) lockCopy = "Distance is missing."
    if (!m.atlas) lockCopy = "Waiting for the atlas."
    if (m.photo !== "Ready") lockCopy = "Waiting for the observation image."
    if (m.pending === "lock") lockCopy = "Sending your guess…"
    if (roomSubmitted(m)) lockCopy = "Guess locked. Waiting for other players."
    let next = "Next observation"
    if (m.room) next = "Ready for next round"
    if (roomReady(m)) next = "Waiting for other players"
    const cameraOpen = m.cameraOpen || m.tour === 3
    const cameraLabel = cameraOpen && "Hide sky camera" || "Show sky camera"
    const detailLabel = m.resultOpen && "Hide details" || "Details"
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
    const rangeReading = lightYears(10 ** m.range.log)
    let nextHint = "Read first hint"
    if (m.hint > 0) nextHint = "Read second hint"

    const skyGame = h.main.class("eu-shell flight").attrs({
      "data-theme": "modern", "data-fui": "", "data-mode": m.mode, "data-phase": m.phase,
      "data-expanded": yes(m.expanded), "data-photo": m.photo,
      "data-pip-guide": yes(pipGuide), "data-camera-open": yes(cameraOpen),
      "data-result-open": yes(m.resultOpen),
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
        h.button.class("identity instrument cockpit-home").attrs({
          type: "button", "aria-label": "Home", title: "Return to home", disabled: present(!!m.room && m.pending !== null),
        }).on("click", M.LeaveRoom()).children(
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
          h.span.class("flight-stat difficulty-stat").children(h.span.children("DIFF"), h.strong.children(m.difficulty)),
          h.span.class("flight-stat").children(h.span.children("SCORE"), h.strong.children(total(m))),
          round && h.span.class("flight-stat compact-observation").children(
            h.span.attr("aria-label", "Observation").children("OBS"), h.strong.children(zero(m.index + 1)),
          ),
          h.span.class("flight-stat elapsed").children(h.span.children("TIME"), h.strong.children(clock(Math.max(0, Math.floor((m.now - m.started) / 1000))))),
        ),
      ),
      flight && round && h.div.class("field-label").children(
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
          !reveal && h.span.class("source-warning").children("May reveal target"),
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
          m.backdropStatus !== "off" && h.div.class("survey-backdrop").children(
            h.p.attr("role", "status").children(backdropCopy[m.backdropStatus]),
            m.backdropStatus === "unavailable" && button("Retry DSS2 background", M.RetrySurvey({ id: "dss2" })),
          ),
          enabledSurveys.length > lightStackLimit && h.p.class("stack-caution")
            .children("Large stacks use more graphics memory. On reload, only DSS2 will be on; your order and opacity are kept."),
          h.div.class("inspector-heading").children(h.span.class("channel").children("IMAGERY LAYERS"), h.small.children("Enabled layers first · top is drawn last")),
          h.ol.class("survey-stack").attr("aria-label", "Surveys, enabled layers first").children(
            ...surveyRows.map((layer, rank) => {
              const meta = skySurveys.find(item => item.id === layer.id)
              if (!meta) return null
              const active = m.soloSurvey === layer.id || !m.soloSurvey && layer.enabled
              const status = active && (m.imageryStatuses[layer.id] ?? "loading") || "off"
              const above = enabledSurveys[rank - 1], below = enabledSurveys[rank + 1]
              return h.li.class("survey-row").key(layer.id).attrs({
                "data-survey-row": layer.id, "data-survey-index": layer.enabled && String(surveyIndex(layer.id)) || undefined,
                "data-status": status, "data-enabled": yes(layer.enabled),
              }).children(
                h.div.class("survey-row-main").children(
                  h.label.class("survey-name").children(
                    h.input.attrs({ type: "checkbox", "aria-label": `Show ${meta.label}` })
                      .checked(layer.enabled).on("change", M.ToggleSurvey({ id: layer.id })),
                    h.strong.children(meta.label),
                  ),
                  h.small.class("survey-status").attr("role", "status").children(
                    status === "off" && (layer.enabled && "Hidden by Solo" || "Off") || status !== "off" && imageryCopy[status]),
                ),
                h.p.class("survey-meta").children(meta.band, " · ", meta.coverage, " · ",
                  h.a.attrs({ href: meta.creditUrl, target: "_blank", rel: "noreferrer", "aria-label": `${meta.label} credit: ${meta.credit}` }).children("Credit ↗")),
                opacitySlider(`${meta.label} opacity`, layer.opacity, value => M.SurveyOpacity({ id: layer.id, value })),
                layer.enabled && h.div.class("survey-row-controls").children(
                  h.span.class("survey-grip").attrs({ "aria-hidden": "true", "data-survey-grip": layer.id, title: "Drag to reorder" }).children("⠿"),
                  tool("↑", `Move ${meta.label} up`, M.MoveSurvey({ id: layer.id, index: above && surveyIndex(above.id) || 0 }))
                    .attr("disabled", present(!above)),
                  tool("↓", `Move ${meta.label} down`, M.MoveSurvey({ id: layer.id, index: below && surveyIndex(below.id) || 0 }))
                    .attr("disabled", present(!below)),
                  h.button.class("eu-btn survey-solo").attrs({ type: "button", "aria-pressed": yes(m.soloSurvey === layer.id), "aria-label": `Solo ${meta.label}` })
                    .on("click", M.SoloSurvey({ id: layer.id })).children("Solo"),
                  status === "unavailable" && button("Retry", M.RetrySurvey({ id: layer.id })).attr("aria-label", `Retry ${meta.label}`),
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
          h.p.children("Catalog markings appear while guessing and change with zoom."),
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
      flight && !observation && !reveal && h.div.class("aim").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && !observation && m.atlasError && h.div.class("retry instrument").children(
        h.p.children("Sky navigation could not start. WebGL 2 is required."), button("Retry atlas", M.Retry()),
      ),
      (guessing || reveal && observation) && m.photo !== "Ready" && h.div.class("photo-status instrument").children(
        h.span.attr("role", "status").children(photoLabel),
        m.photo === "Loading" && h.progress.attr("aria-label", "Exposure download and decode"),
        m.photo === "Error" && button("Retry exposure", M.RetryPhoto()),
      ),
      m.phase === "Select" && m.online === "Closed" && h.section.class("launch").attr("aria-labelledby", "launch-title").children(
        h.div.class("launch-art").attr("aria-hidden", "true"),
        h.div.class("launch-inner").children(
          h.div.class("launch-kicker").children("DEEP SKY NAVIGATION"),
          h.h1.ref(SelectFocus).attrs({ id: "launch-title", tabindex: "-1" }).children(identity()),
          h.p.class("launch-intro").children("Identify telescope observations, pin them in the sky and estimate their distance."),
          h.div.class("launch-options").attrs({ role: "group", "aria-label": "Search difficulty" }).children(
            h.span.class("channel").children("DIFFICULTY"),
            ...Difficulty.literals.map(difficulty => h.button.class("eu-toggle launch-option").attrs({
              type: "button", "aria-pressed": yes(m.difficulty === difficulty), "data-difficulty": difficulty,
            }).on("click", M.Difficulty({ difficulty })).children(
              h.i.attr("aria-hidden", "true"), h.strong.children(difficulty), h.span.children(difficultyCopy[difficulty]),
            )),
          ),
          h.div.class("launch-sources").attrs({ role: "group", "aria-labelledby": "sources-title" }).children(
            h.div.class("source-heading").children(h.span.class("channel").attr("id", "sources-title").children("SOURCES"),
              button("All sources", M.AllSources(), "source-all").attr("aria-pressed", yes(allSources))),
            h.div.class("source-options").children(...m.availableSources.map(source =>
              h.label.class("eu-toggle source-option").attrs({ "data-selected": yes(m.sources.includes(source)) }).children(
                h.input.attr("type", "checkbox").checked(m.sources.includes(source)).on("change", M.Source({ source })), source,
              ))),
            h.p.class("source-status").attrs({ id: "source-status", role: "status" }).children(
              allSources && "All telescopes selected" || !m.sources.length && "Select at least one telescope" ||
              `${m.sources.length} of ${m.availableSources.length} telescopes selected`),
          ),
          h.div.class("launch-play").children(button("Start", M.Start(), "launch-start", "primary")
            .attrs({ disabled: present(!m.sources.length), "aria-describedby": "source-status" })),
          h.div.class("launch-secondary").children(button("High scores", M.Online({ panel: "Scores" })).attr("disabled", present(!m.sources.length)),
            button("Multiplayer", M.Online({ panel: "Rooms" }))),
          h.div.class("launch-audio").children(musicControl(h, m.music, false),
            h.a.attrs({ href: `${BASE}music-credits.txt`, target: "_blank", rel: "noopener noreferrer",
              title: "Hymn To The Dawn by Scott Buckley · CC BY 4.0" }).children("Music credits ↗")),
        ),
      ),
      m.phase === "Loading" && h.div.class("system-message").attr("role", "status").children("Loading observation catalog…"),
      m.phase === "Error" && h.div.class("system-message").attr("role", "alert").children(m.error),
      m.online !== "Closed" && h.section.class("online-console instrument").attr("aria-labelledby", "online-title").children(
        h.div.class("drawer-title").children(
          h.h2.ref(OnlineFocus).attrs({ id: "online-title", tabindex: "-1" }).children(m.online === "Scores" && "High scores" || "Multiplayer"),
          !m.room && tool("×", "Close online panel", M.Online({ panel: "Closed" })),
        ),
        m.online === "Scores" && h.div.class("online-content").children(
          h.p.children(sourceNames, ` · Average points per observation across the first ${leaderboardSampleSize} ranked observations.`),
          h.div.class("eu-toggle-group").attrs({ role: "group", "aria-label": "Leaderboard difficulty" }).children(
            ...Difficulty.literals.map(difficulty => toggle(difficulty, m.scoreMode === difficulty, M.ScoreMode({ difficulty }))),
          ),
          m.pending === "scores" && h.p.attr("role", "status").children("Loading scores…"),
          m.pending === null && !m.onlineError && m.scores.length === 0 && h.p.children("No scores for this difficulty and source selection yet."),
          m.scores.length > 0 && h.ol.class("leaderboard").children(...m.scores.map(entry =>
            h.li.children(h.strong.children(entry.nickname), h.output.children(number.format(entry.score))))),
          m.phase === "Summary" && canRank && !m.savedScore && h.div.class("online-form").children(
            h.p.children(`Saving posts your average for the first ${leaderboardSampleSize} observations, not your flight total.`),
            guest(), netButton(`Save ${m.difficulty} score`, "submit", false, "primary")),
          m.savedScore && h.p.attr("role", "status").children("Score saved."),
          !!m.onlineError && netButton("Retry leaderboard", "scores"),
        ),
        m.online === "Rooms" && !m.room && h.div.class("online-content").children(
          h.p.children("Share a room code to find the same observations together. No account is required."),
          h.p.children("New room sources: ", sourceNames || "Select at least one telescope on the start screen."),
          h.div.class("online-form").children(guest(),
            netButton(`Create ${m.difficulty} room`, "create", !m.sources.length, "primary"),
            h.label.class("online-field").children("Room code",
              h.input.attrs({ type: "text", maxlength: "8", autocomplete: "off", autocapitalize: "characters", placeholder: "8-character code" })
                .value(m.roomCode).on("input", ({ value }) => M.RoomCode({ value }))),
            netButton("Join room", "join"),
          ),
          m.credentials && netButton(`Resume room ${m.credentials.code}`, "resume"),
        ),
        m.online === "Rooms" && m.room && h.div.class("online-content").children(
          h.p.class("channel").children(`${m.room.difficulty.toUpperCase()} / ROOM CODE`),
          h.p.class("room-code").children(m.room.code),
          h.p.children("Room sources: ", sourceNames),
          h.p.children("Share this code. Start when at least two guests have joined."),
          h.ul.class("room-guests").attr("aria-label", "Room guests").children(...m.room.players.map(player =>
            h.li.children(player.nickname, player.id === m.room?.hostId && h.span.children(" Host")))),
          h.div.class("online-actions").children(
            m.room.selfId === m.room.hostId && netButton("Start room flight", "start", m.room.players.length < 2 || !m.credentials, "primary"),
            m.room.selfId !== m.room.hostId && h.span.attr("role", "status").children("Waiting for the host to start"),
            button("Leave room", M.LeaveRoom()),
          ),
        ),
        (m.onlineError || m.pollError) && h.p.class("online-alert").attr("role", "status").children(m.onlineError || m.pollError),
      ),
      flight && m.room && (m.pollError || m.onlineError || observation && waiting) && h.div.class("room-signal instrument").attr("role", "status").children(
        m.onlineError || m.pollError || "Guess locked. Waiting for other players.",
        (!m.credentials || !!m.pollError) && button("Return to solo", M.LeaveRoom()),
      ),
      guessing && !observation && h.section.class("lock-console instrument").attr("aria-labelledby", "lock-title").children(
        h.div.class("lock-heading").children(h.h1.attr("id", "lock-title").children("Lock Coordinates"), h.span.children(`0${Number(pinSet) + Number(rangeSet)} / 02`)),
        h.div.class("lock-body").attrs({ tabindex: "0", role: "region", "aria-label": "Pin and range controls" }).children(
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
                type: "button", "data-variant": "secondary", "aria-describedby": "pin-status", disabled: present(!m.atlas || waiting),
              }).on("click", M.Camera({ action: "pinCenter" })).children("Pin center"),
            ),
          ),
        ),
        h.div.class("lock-stage range-stage").attrs({ "data-guess-field": "range", "data-status": rangeState }).children(
          h.span.class("stage-id").children("02"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.label.attr("for", "range").children("Range estimate"),
              badge(rangeSet && "Set" || m.missingGuess.range && "Missing" || "Not set", rangeState)),
            h.p.class("range-instruction").attr("id", "range-instruction").children(m.romanCrop
              && "Distance from Earth to the parent system, not the crop itself."
              || "Distance from Earth to the target."),
            h.div.class("range-entry").children(
              h.output.attrs({ id: "range-preview", for: "range", "aria-live": "off" }).children(
                h.small.children(rangeSet && "Confirmed" || "Preview"), h.strong.children(rangeReading)),
              h.button.ref(SetRangeFocus).class("eu-btn range-set").attrs({
                type: "button", "aria-pressed": yes(rangeSet), "data-variant": rangeSet && "nominal" || "secondary",
                "aria-describedby": "range-preview range-confirm", disabled: present(waiting),
              })
                .on("click", M.SetRange()).children("Set range")),
            h.p.class("range-confirm").attr("id", "range-confirm").children(
              rangeSet && "Moving the slider unsets this estimate." ||
                m.missingGuess.range && "Distance missing. Select Set range." || "Select Set range to use this value."),
            h.div.class("eu-slider").children(h.div.class("eu-slider-ctrl").children(
              h.div.class("eu-slider-track").attr("aria-hidden", "true").children(
                h.i.class("eu-slider-fill").attr("style", `width:${100 * (m.range.log - minLog) / (maxLog - minLog)}%`)),
              h.input.ref(RangeFocus).class("native-range").attrs({
              id: "range", type: "range", min: String(minLog), max: String(maxLog), step: "0.001", disabled: present(waiting),
                "aria-valuetext": rangeReading, "aria-describedby": "range-instruction range-confirm range-scale" + (m.tour === 7 && " guide-7" || ""),
              }).value(String(m.range.log)).on("input", ({ value }) => M.Range({ value: Number(value) })),
            )),
            h.div.class("range-scale").attr("id", "range-scale").children(
              h.span.children("Moon"), h.span.attr("style", `left:${100 * -minLog / (maxLog - minLog)}%`).children("1 ly"),
              h.span.children("46.3B ly"), h.span.class("visually-hidden").children("Log scale. Equal steps multiply distance.")),
            h.label.class("landmark-picker").children(h.span.children("Range landmarks"),
              h.select.attrs({ "aria-label": "Range landmarks", disabled: present(waiting) }).on("change", ({ value }) => M.Range({ value: Number.parseFloat(value) })).children(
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
          }).on("click", M.Submit()).children(waiting && "Guess locked" || "Lock Coordinates", h.span.attr("aria-hidden", "true").children("↳")),
        ),
        tip(7), tip(8),
      ),
      reveal && round && (result || m.room) && h.section.class("result-console instrument").attr("aria-labelledby", "target-title").children(
        h.div.class("result-header").children(
          h.span.class("channel").children("TARGET VERIFIED"),
          h.h1.ref(RevealFocus).attrs({ id: "target-title", tabindex: "-1" }).children(round.name),
          comparison && h.p.class("result-points").children(`Points: ${comparison.points}`),
          !result && h.p.class("result-breakdown").children("No guess was recorded for you this round."),
        ),
        h.div.class("result-copy").attrs({ id: "round-result-details", tabindex: "0", role: "region", "aria-label": "Result details" }).children(
          comparison && h.div.class("result-comparison").children(
            h.div.class("sighting-grid").children(sighting("Your guess", comparison.guess), sighting(m.romanCrop && "Crop center · parent distance" || "Target", comparison.target)),
            h.p.class("result-misses").children(h.strong.children("Angular miss: "), comparison.angularMiss),
            h.p.class("result-misses").children(h.strong.children("Distance miss: "),
              comparison.rangeDeltaLy && `${lightYears(Math.abs(comparison.rangeDeltaLy))} ` || "",
              comparison.rangeDeltaLy > 0 && "farther than target" || comparison.rangeDeltaLy < 0 && "nearer than target" || "Exact match"),
            h.details.class("result-diagram").children(h.summary.children("Compare sightlines"),
              renderRangeDiagram(h, comparison), h.p.children(comparison.rangeFactor, ". ", comparison.rangeExplanation)),
          ),
          result?.within && h.span.class("within").children("Inside the footprint"),
          m.room && standings(m.room),
          !observation && h.div.class("comparison-controls").attr("aria-label", "Comparison viewpoints").children(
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
          canFinish && button("Finish flight", M.Finish(), "finish-action").attr("disabled", present(m.pending !== null)),
          h.button.class("eu-btn next-action").attrs({ type: "button", "data-variant": "primary", disabled: present(roomReady(m) || m.pending !== null) })
            .on("click", M.Next()).children(next)),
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
      m.phase === "Summary" && m.online === "Closed" && h.section.class("flight-report instrument").children(
        h.span.class("channel").children(`FLIGHT REPORT / ${m.difficulty.toUpperCase()}`),
        h.h1.ref(SummaryFocus).attr("tabindex", "-1").children("Flight complete"),
        h.p.children(sourceNames),
        h.div.class("report-score").children(total(m), h.span.children(" total pts")),
        m.room && standings(m.room),
        m.room && h.p.children(`${number.format(roomCount)} observations completed by the room`),
        !m.room && h.p.class("report-statistics").children(
          `${number.format(m.stats.count)} played`, " · ",
          `${number.format(Math.round(m.stats.sum / Math.max(1, m.stats.count)))} avg`, " · ",
          `${number.format(m.stats.best)} best round`),
        !!m.history.length && h.ol.class("report-rounds").attrs({ tabindex: "0", "aria-label": "Recent observation results" }).children(
          ...m.history.map(entry => h.li.children(h.span.children(zero(entry.index + 1)), h.strong.children(entry.name),
            h.output.children(number.format(entry.score))))),
        h.div.class("report-actions").children(button("New flight", M.Reselect(), "reselect"),
          !m.room && button(canRank && !m.savedScore && "Save score / High scores" || "High scores", M.Online({ panel: "Scores" }))),
      ),
      flight && !observation && m.atlas && m.detailStatus !== "idle" && h.div.class("atlas-refining")
        .attrs({ role: "status", "data-detail": m.detailStatus }).children(
          m.detailStatus === "refining" && h.i.attr("aria-hidden", "true"),
          h.span.children(m.detailStatus === "refining" && "Refining sky imagery…" || "Survey detail limit")),
      flight && h.a.class("survey-credit").attrs({
        href: "https://aladin.cds.unistra.fr/AladinLite/", target: "_blank", rel: "noreferrer",
      }).children("ALADIN LITE · MAP CREDITS"),
    )
    return skyGame
  },
})

const app = document.getElementById("app")
if (!app) throw new Error("The application root is missing.")
controls = bindMotionControls(app, () => atlas)
const stopMusic = bindMusic(app, `${BASE}audio/hymn-to-the-dawn-loop.mp3`, state => events.dispatchEvent(new CustomEvent("music", { detail: state })))
const stopSurveyReorder = bindSurveyReorder(app, (id, index) => events.dispatchEvent(new CustomEvent("survey-move", { detail: { id, index } })))
const game = Layer.launch(BrowserHost.mount(Game, {}, app)).pipe(Effect.runFork)
window.addEventListener("pagehide", event => {
  controls?.stop()
  optics?.stop()
  if (event.persisted) return
  stopMusic()
  stopSurveyReorder()
  controls?.destroy()
  unmountOptics()
  labelLayout?.disconnect()
  labels?.destroy()
  stopDetailStatus?.()
  stopCatalogStatus?.()
  stopImageryStatus?.()
  stopBackdropStatus?.()
  cancelAnimationFrame(overlayFrame)
  clearTimeout(preferenceTimer)
  if (preferenceTimer) storeOverlays()
  atlas?.dispose()
  Effect.runFork(Fiber.interrupt(game))
})

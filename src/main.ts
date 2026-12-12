import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Fiber, Layer, Option, Result, Schema, Stream } from "effect"
import { type Atlas, type SkyDetailStatus, type SkyMotion, type SkyOcclusion } from "./atlas.js"
import type { SimbadStatus } from "./simbad.js"
import { flightRounds, formatDistance, galactic, landmarks, maxLog, minLog, score, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, decodeCatalog, type Observation, type Point } from "./catalog.js"
import { initialRange, lockedGuess, reviseRange } from "./lock.js"
import { MosaicGame } from "./mosaic-game.js"
import { bindMotionControls } from "./motion-controls.js"
import { bindMusic, musicControl, MusicState } from "./music.js"
import { createOnlineClient, Guess, Leaderboard, OnlineError, RoomCredentials, RoomState } from "./online.js"
import { mountOptics, opticZoomStep } from "./optics.js"
import { compareReveal, renderRangeDiagram } from "./range-diagram.js"
import { difficulties } from "./sky-difficulty.js"
import { type mountSkyLabels } from "./sky-labels.js"
import { prefetchSurvey } from "./survey.js"
import "../vendor/eva-modern/primitives.css"
import "./style.css"
import "./mosaic.css"

const Mode = Schema.Literals(["Observation", "Guess"])
const Difficulty = Schema.Literals(difficulties)
const LayerName = Schema.Literals(["stars", "constellations", "galaxies", "simbad"])
const SkyLayers = Schema.Struct({ stars: Schema.Boolean, constellations: Schema.Boolean, galaxies: Schema.Boolean, simbad: Schema.Boolean })
const DetailStatus = Schema.Literals(["idle", "refining", "resolution-limit"]) satisfies Schema.Codec<SkyDetailStatus>
const CatalogStatus = Schema.Literals(["off", "zoom-in", "loading", "ready", "limited", "empty", "unavailable"]) satisfies Schema.Codec<SimbadStatus>
const Tour = Schema.Literals([0, 1, 2, 3, 4, 5])
const Camera = Schema.Literals(["target", "guess", "field", "reset", "reveal", "north", "pinCenter"])
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, error: Schema.Number,
  direction: Schema.Number, distance: Schema.Number, guessLy: Schema.Number,
})
const OnlinePanel = Schema.Literals(["Closed", "Scores", "Rooms"])
const OnlineAction = Schema.Literals(["create", "join", "resume", "start", "lock", "advance", "scores", "submit"])
const Model = Schema.Struct({
  phase: Schema.Literals(["Loading", "Select", "Guessing", "Reveal", "Summary", "Error"]),
  mode: Mode, error: Schema.String, atlas: Schema.Boolean, atlasError: Schema.Boolean,
  rounds: Catalog, index: Schema.Number, results: Schema.Record(Schema.String, RoundResult), pin: Schema.Option(Coordinate),
  range: Schema.Struct({ log: Schema.Number, accepted: Schema.Boolean }),
  hint: Schema.Number, hintsOpen: Schema.Boolean, galactic: Schema.Boolean,
  started: Schema.Number, now: Schema.Number, tour: Tour,
  science: Schema.Boolean,
  difficulty: Difficulty, seed: Schema.String, layers: SkyLayers, layersOpen: Schema.Boolean, expanded: Schema.Boolean,
  photo: Schema.Literals(["Loading", "Ready", "Error"]), photoRequest: Schema.Number, photoAttempt: Schema.Number,
  online: OnlinePanel, scoreMode: Difficulty, scores: Leaderboard, nickname: Schema.String, roomCode: Schema.String,
  credentials: Schema.NullOr(RoomCredentials), room: Schema.NullOr(RoomState), netEpoch: Schema.Number,
  pending: Schema.NullOr(OnlineAction), onlineError: Schema.String, pollError: Schema.String, savedScore: Schema.Boolean,
  guesses: Schema.Array(Guess),
  music: MusicState,
  mosaic: Schema.Boolean,
  cameraOpen: Schema.Boolean, resultOpen: Schema.Boolean,
  detailStatus: DetailStatus, catalogStatus: CatalogStatus,
})
type Model = typeof Model.Type
type Step = Exclude<typeof Tour.Type, 0>
const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Catalog, seed: Schema.String }, Failed: { error: Schema.String }, AtlasReady: {}, AtlasFailed: {}, Retry: {}, Done: {},
  Next: {}, Hint: {}, ToggleHints: {}, Submit: {}, Tick: {}, TourStart: {}, TourNext: {}, TourEnd: {},
  Difficulty: { difficulty: Difficulty }, Start: {}, Reselect: {}, Expand: {}, ToggleLayers: {},
  Layer: { layer: LayerName }, Photo: { request: Schema.Number, ready: Schema.Boolean }, RetryPhoto: {},
  Mode: { mode: Mode }, Swap: {}, Frame: {}, Pin: { point: Coordinate },
  Range: { value: Schema.Number }, SetRange: {},
  Zoom: { scale: Schema.Number }, Camera: { action: Camera },
  Fit: { fill: Schema.Boolean }, Science: {},
  MusicChanged: { state: MusicState },
  OpenMosaic: {}, CloseMosaic: {},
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
const current = (m: Model) => m.rounds[m.index]
const total = (m: Model) => number.format(m.room?.standings.find(player => player.id === m.room?.selfId)?.score
  ?? Object.values(m.results).reduce((n, r) => n + r.direction + r.distance, 0))
const resetRound = { pin: Option.none<Point>(), range: initialRange, hint: 0, hintsOpen: false, science: false,
  cameraOpen: false, resultOpen: false, started: 0, now: 0 }
const initialLayers = { stars: true, constellations: true, galaxies: false, simbad: false }
const noLayers = { stars: false, constellations: false, galaxies: false, simbad: false }
const events = new EventTarget()
const decodePoint = Schema.decodeUnknownOption(Coordinate)
const decodeMusic = Schema.decodeUnknownOption(MusicState)
const decodeDetailStatus = Schema.decodeUnknownOption(DetailStatus)
const decodeCatalogStatus = Schema.decodeUnknownOption(CatalogStatus)
const SkyFocus = Html.ref("sky", "div")
const OpticFocus = Html.ref("optic", "div")
const HintFocus = Html.ref("hint", "button")
const RangeFocus = Html.ref("range", "input")
const LockFocus = Html.ref("lock", "button")
const GuideFocus = Html.ref("guide", "button")
const PipFocus = Html.ref("pip", "button")
const GuideNext = Html.ref("guide-next", "button")
const RevealFocus = Html.ref("reveal", "h1")
const SummaryFocus = Html.ref("summary", "h1")
const SelectFocus = Html.ref("select", "h1")
const OnlineFocus = Html.ref("online-title", "h2")
let atlas: Atlas | undefined
let stopDetailStatus: (() => void) | undefined
let stopCatalogStatus: (() => void) | undefined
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
} }, args => Effect.promise(async () => {
  const { action, epoch, nickname, code, difficulty, credentials, index, guess, guesses } = args
  try {
    if (action === "scores") return M.ScoresReceived({ epoch, scores: await client.leaderboard(difficulty), submitted: false })
    if (action === "submit") return M.ScoresReceived({ epoch, scores: await client.submitSolo({ nickname, difficulty, guesses }), submitted: true })
    if (action === "create" || action === "join") {
      let session
      if (action === "create") session = await client.createRoom({ nickname, difficulty })
      else session = await client.joinRoom({ nickname, code })
      return M.RoomReceived({ epoch, poll: false, credentials: session.credentials, room: session.state })
    }
    if (!credentials) return M.OnlineFailed({ epoch, message: "Join or create a room first.", code: "invalid_session", poll: false })
    let room
    if (action === "start") room = await client.startRoom(credentials)
    else if (action === "advance") room = await client.advanceRoom(credentials, index)
    else if (action === "lock" && guess) room = await client.lockRound(credentials, index, guess)
    else room = await client.getRoom(credentials)
    return M.RoomReceived({ epoch, poll: false, credentials, room })
  } catch (error) {
    return onlineFailure(error, epoch)
  }
}))
const requestArgs = (m: Model, action: typeof OnlineAction.Type, difficulty = m.difficulty) => ({
  action, difficulty, epoch: m.netEpoch, nickname: m.nickname, code: m.roomCode,
  credentials: m.credentials, index: m.index, guesses: m.guesses,
})
const roomSubmitted = (m: Model) => !!m.room?.submittedPlayerIds.includes(m.room.selfId)
const roomReady = (m: Model) => !!m.room?.readyPlayerIds.includes(m.room.selfId)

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
    const seed = newSeed()
    return M.Loaded({ rounds: flightRounds(decodeCatalog(await response.json()), seed), seed })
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
const fitOptics = Command.make("FitOptics", { args: { fill: Schema.Boolean } }, ({ fill }) => Effect.promise(async () => {
  if (!optics) {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const port = document.getElementById("optics"), image = document.getElementById("observation-image")
    if (!optics && port && image instanceof HTMLImageElement) optics = mountOptics(port, image)
  }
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
const preload = Command.make("PreloadFrame", { args: { round: Round } }, ({ round }) => Effect.sync(() => {
  const image = new Image()
  image.fetchPriority = "low"
  image.sizes = "100vw"
  image.srcset = frameSet(round)
  return M.Done()
}))

const tourCopy = {
  1: ["Tap Guess to place your pin", "Open the sky map using this preview."],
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

const Game = Html.component({ name: "AstraGuessr", model: Model, message: M }).make({
  init: $ => $.set({
    ...resetRound, phase: "Loading", mode: "Observation", error: "", atlas: false, atlasError: false,
    rounds: [], index: 0, results: {}, galactic: false, tour: 0, difficulty: "Medium", seed: "",
    layers: initialLayers, layersOpen: false, expanded: false, photo: "Loading", photoRequest: 0, photoAttempt: 0,
    detailStatus: "idle", catalogStatus: "off",
    online: "Closed", scoreMode: "Medium", scores: [], nickname: "", roomCode: "", credentials: savedRoom(), room: null,
    netEpoch: 0, pending: null, onlineError: "", pollError: "", savedScore: false, guesses: [], music: "Off", mosaic: false,
  }).run(load.make()),
  update: {
    Loaded: ($, { rounds, seed }) => {
      const round = rounds[0]
      if (!round) return $.evolve({ phase: "Error", error: "No telescope observations were available." })
      return $.evolve({ phase: "Select", rounds, seed }).run(fitOptics.make({ fill: false }),
        decodePhoto.make({ request: $.model.photoRequest }), HtmlCommand.focus(SelectFocus, done))
    },
    Difficulty: ($, { difficulty }) => {
      if ($.model.phase !== "Select") return $.model
      return $.evolve({ difficulty })
    },
    Start: $ => {
      const m = $.model, round = current(m), upcoming = m.rounds[1]
      if (m.phase !== "Select" || !round || m.room) return m
      let tour: typeof Tour.Type = 0
      if (!hasSeenTour()) tour = 1
      let started = 0
      if (m.photo === "Ready") started = Date.now()
      const update = $.evolve({ phase: "Guessing", started, now: started, tour })
      const roundArgs = { round, difficulty: m.difficulty, seed: m.seed }
      const commands = [m.atlas && syncAtlas.make(roundArgs) || boot.make(roundArgs), fitOptics.make({ fill: false })]
      if (upcoming && started) commands.push(preload.make({ round: upcoming }))
      if (tour === 1) return update.run(...commands, HtmlCommand.focus(PipFocus, done))
      return update.run(...commands, HtmlCommand.focus(OpticFocus, done))
    },
    Reselect: $ => {
      const m = $.model
      const seed = newSeed(), rounds = flightRounds(m.rounds, seed)
      const round = rounds[0]
      if (m.phase !== "Summary" || !round) return m
      const request = m.photoRequest + 1
      return $.evolve({
        ...resetRound, phase: "Select", mode: "Observation", results: {}, guesses: [], index: 0, expanded: false, rounds, seed,
        online: "Closed", room: null, pending: null, onlineError: "", pollError: "", netEpoch: m.netEpoch + 1, savedScore: false,
        photo: "Loading", photoRequest: request, photoAttempt: 0,
      }).run(fitOptics.make({ fill: false }), decodePhoto.make({ request }), HtmlCommand.focus(SelectFocus, done))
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
    OpenMosaic: $ => {
      if ($.model.phase !== "Select" || $.model.online !== "Closed") return $.model
      return $.evolve({ mosaic: true }).run(stopMotion.make())
    },
    CloseMosaic: $ => $.evolve({ mosaic: false }).run(HtmlCommand.focus(SelectFocus, done)),
    DetailChanged: ($, { status }) => $.evolve({ detailStatus: status }),
    CatalogChanged: ($, { status }) => $.evolve({ catalogStatus: status }),
    ToggleCamera: $ => $.evolve({ cameraOpen: !$.model.cameraOpen, hintsOpen: false, layersOpen: false })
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
      const update = $.evolve({ mode, layersOpen: false })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess" && $.model.tour === 1) return $.evolve({ mode, layersOpen: false, tour: 2 })
        .run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(HintFocus, done))
      if (mode === "Guess") return update.run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(stopMotion.make(), layerCommand, HtmlCommand.focus(OpticFocus, done))
    },
    Swap: $ => {
      if (!isFlight($.model)) return $.model
      const mode = opposite($.model.mode)
      const update = $.evolve({ mode, layersOpen: false })
      const layerCommand = setLabels.make({ layers: visibleLayers({ ...$.model, mode }) })
      if (mode === "Guess" && $.model.tour === 1) return $.evolve({ mode, layersOpen: false, tour: 2 })
        .run(stopMotion.make(), layerCommand, refreshReadings.make(), HtmlCommand.focus(HintFocus, done))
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
      if (m.phase !== "Guessing" || m.mode !== "Guess" || roomSubmitted(m) || m.pending === "lock") return m
      const command = syncAtlas.make({ point })
      if (m.tour === 2 || m.tour === 3) return $.evolve({ pin: Option.some(point), tour: 4 }).run(command, HtmlCommand.focus(RangeFocus, done))
      return $.evolve({ pin: Option.some(point) }).run(command)
    },
    Range: ($, { value }) => {
      if ($.model.phase !== "Guessing" || roomSubmitted($.model) || $.model.pending === "lock") return $.model
      return $.evolve({ range: reviseRange($.model.range, value) })
    },
    SetRange: $ => {
      const m = $.model
      if (m.phase !== "Guessing" || roomSubmitted(m) || m.pending === "lock") return m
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
    Fit: ($, { fill }) => $.run(fitOptics.make({ fill })),
    Science: $ => $.evolve({ science: !$.model.science }),
    TourStart: $ => {
      if ($.model.phase !== "Guessing") return $.model
      return $.evolve({ mode: "Observation", tour: 1, hintsOpen: false, layersOpen: false })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(PipFocus, done))
    },
    TourNext: $ => {
      switch ($.model.tour) {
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
      const knownGuess = { roundId: round.id, ...guess }
      if (m.room) {
        if (m.pending || roomSubmitted(m)) return m
        return $.evolve({ pending: "lock", onlineError: "" }).run(net.make({ ...requestArgs(m, "lock"), guess: knownGuess }))
      }
      const result = { ...score(round, guess.pin, guess.lightYears), guessLy: guess.lightYears }
      return $.evolve({ phase: "Reveal", mode: "Guess", tour: 0, hintsOpen: false, layersOpen: false, cameraOpen: false, resultOpen: false,
        results: { ...m.results, [round.id]: result }, guesses: [...m.guesses, knownGuess] })
        .run(stopMotion.make(), setLabels.make({ layers: noLayers }), steer.make({ action: "reveal" }), saveTour.make(), HtmlCommand.focus(RevealFocus, done))
    },
    Next: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      if (m.room) {
        if (m.pending || roomReady(m)) return m
        return $.evolve({ pending: "advance", onlineError: "" }).run(net.make(requestArgs(m, "advance")))
      }
      const index = m.index + 1, round = m.rounds[index]
      if (!round) return $.evolve({ phase: "Summary", mode: "Observation", tour: 0, science: false })
        .run(stopMotion.make(), HtmlCommand.focus(SummaryFocus, done))
      const request = m.photoRequest + 1
      return $.evolve({ ...resetRound, phase: "Guessing", mode: "Observation", index, tour: 0, photo: "Loading", photoRequest: request, photoAttempt: 0 })
        .run(stopMotion.make(), syncAtlas.make({ round, difficulty: m.difficulty, seed: m.seed }), fitOptics.make({ fill: false }),
          decodePhoto.make({ request }), HtmlCommand.focus(OpticFocus, done))
    },
    Online: ($, { panel }) => {
      const m = $.model
      if (m.room || (m.phase !== "Select" && m.phase !== "Summary")) return m
      const epoch = m.netEpoch + 1
      if (panel === "Scores") return $.evolve({ online: panel, scoreMode: m.difficulty, scores: [], netEpoch: epoch, pending: "scores", onlineError: "" })
        .run(net.make({ ...requestArgs(m, "scores"), epoch }), HtmlCommand.focus(OnlineFocus, done))
      const update = $.evolve({ online: panel, netEpoch: epoch, pending: null, onlineError: "" })
      if (panel === "Rooms") return update.run(HtmlCommand.focus(OnlineFocus, done))
      if (m.phase === "Summary") return update.run(HtmlCommand.focus(SummaryFocus, done))
      return update.run(HtmlCommand.focus(SelectFocus, done))
    },
    ScoreMode: ($, { difficulty }) => {
      const m = $.model
      if (m.online !== "Scores" || m.pending === "submit") return m
      const epoch = m.netEpoch + 1
      return $.evolve({ scoreMode: difficulty, scores: [], onlineError: "", pending: "scores", netEpoch: epoch })
        .run(net.make({ ...requestArgs(m, "scores", difficulty), epoch }))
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
      if (action === "submit" && (m.phase !== "Summary" || m.room || m.savedScore || m.guesses.length !== m.rounds.length)) return m
      const args = requestArgs(m, action)
      if (action === "scores") return $.evolve({ pending: action, onlineError: "" })
        .run(net.make({ ...args, difficulty: m.scoreMode }))
      return $.evolve({ pending: action, onlineError: "" }).run(net.make(args))
    },
    LeaveRoom: $ => {
      const m = $.model
      const seed = newSeed(), rounds = flightRounds(m.rounds, seed), round = rounds[0]
      if (!round) return m
      const request = m.photoRequest + 1
      return $.evolve({
        ...resetRound, phase: "Select", mode: "Observation", online: "Closed", room: null, credentials: null,
        pending: null, onlineError: "", pollError: "", netEpoch: m.netEpoch + 1, index: 0, rounds, seed,
        results: {}, guesses: [], savedScore: false, expanded: false, layersOpen: false, tour: 0,
        photo: "Loading", photoRequest: request, photoAttempt: 0,
      }).run(saveRoom.make({ credentials: null }), stopMotion.make(), setLabels.make({ layers: noLayers }),
        fitOptics.make({ fill: false }), decodePhoto.make({ request }), HtmlCommand.focus(SelectFocus, done))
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
        const update = $.evolve({ ...updateState, online: "Rooms", difficulty: room.difficulty })
        if (!m.room) return update.run(saveRoom.make({ credentials }))
        return update
      }
      const known = new Map(m.rounds.map(round => [round.id, round]))
      const rounds = room.roundIds.flatMap(id => {
        const entry = known.get(id)
        if (entry) return [entry]
        return []
      })
      const round = rounds[room.roundIndex]
      if (!round || rounds.length !== m.rounds.length || new Set(room.roundIds).size !== rounds.length) {
        return $.evolve({ ...base, onlineError: "Room and image catalog versions differ. Reload to update the game." })
      }
      const incoming = { ...updateState, rounds, difficulty: room.difficulty, seed: room.seed, index: room.roundIndex }
      if (room.phase === "finished") return $.evolve({ ...incoming, credentials: null, online: "Closed",
        phase: "Summary", mode: "Observation", tour: 0, science: false })
        .run(saveRoom.make({ credentials: null }), stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(SummaryFocus, done))
      const newRound = !m.room || m.room.phase === "lobby" || m.index !== room.roundIndex
      const args = { round, difficulty: room.difficulty, seed: room.seed }
      if (room.phase === "reveal") {
        if (!newRound && m.phase === "Reveal") return $.evolve(incoming)
        const own = room.ownResult
        const results = { ...m.results }, revealPin = Option.fromNullishOr(own?.guess.pin)
        if (own) results[round.id] = { ...own, guessLy: own.guess.lightYears }
        const request = m.photoRequest + Number(newRound)
        const update = $.evolve({ ...incoming, results, pin: revealPin, phase: "Reveal", mode: "Guess", online: "Closed",
          tour: 0, hintsOpen: false, layersOpen: false, cameraOpen: false, resultOpen: false,
          photo: newRound && "Loading" || m.photo, photoRequest: request, photoAttempt: 0 })
        const commands = [stopMotion.make(), setLabels.make({ layers: noLayers }), HtmlCommand.focus(RevealFocus, done), saveRoom.make({ credentials })]
        if (newRound) {
          commands.push(fitOptics.make({ fill: false }))
          const photoCommand = decodePhoto.make({ request })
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
        m.atlas && syncAtlas.make(args) || boot.make(args), fitOptics.make({ fill: false }),
        decodePhoto.make({ request }), HtmlCommand.focus(OpticFocus, done))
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
    !model.mosaic && Subscription.make("shortcuts", Stream.fromEventListener<KeyboardEvent>(window, "keydown").pipe(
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
    const round = current(m), result = round && m.results[round.id]
    const comparison = m.phase === "Reveal" && round && result && Option.isSome(m.pin) && compareReveal({
      guess: { point: m.pin.value, rangeLy: result.guessLy },
      target: { point: round.center, rangeLy: round.distanceLy },
      angleDeg: result.angle, skyPoints: result.direction, rangePoints: result.distance,
    })
    const flight = isFlight(m), reveal = m.phase === "Reveal", guessing = m.phase === "Guessing"
    const observation = m.mode === "Observation", preview = opposite(m.mode)
    const pipGuide = observation && guessing && m.tour === 1
    const pinSet = Option.isSome(m.pin), rangeSet = m.range.accepted
    const waiting = roomSubmitted(m) || m.pending === "lock"
    const canLock = pinSet && rangeSet && m.atlas && m.photo === "Ready" && !waiting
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
    const badge = (label: string, set: boolean) => {
      let variant = "amber"
      if (set) variant = "mint"
      return h.span.class("eu-badge status-badge").attr("data-variant", variant).children(label)
    }
    const sighting = (label: string, entry: { ra: string; dec: string; rangeLy: number }) => h.div.class("sighting").children(
      h.h2.children(label),
      h.div.children(h.span.children("RA"), h.strong.children(entry.ra)),
      h.div.children(h.span.children("Dec"), h.strong.children(entry.dec)),
      h.div.class("sighting-range").children(h.span.children("From Earth"), h.strong.children(lightYears(entry.rangeLy))),
    )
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
    let lockCopy = "Set a sky pin and range to lock"
    if (pinSet) lockCopy = "Confirm a range to lock"
    if (rangeSet) lockCopy = "Place a sky pin to lock"
    if (pinSet && rangeSet) lockCopy = "Waiting for the atlas"
    if (pinSet && rangeSet && m.photo !== "Ready") lockCopy = "Waiting for the observation image"
    if (canLock) lockCopy = "Both measurements ready"
    if (m.pending === "lock") lockCopy = "Sending your guess…"
    if (roomSubmitted(m)) lockCopy = "Guess locked. Waiting for other players."
    let next = "Next observation"
    if (m.index + 1 === m.rounds.length) next = "Flight report"
    if (m.room) next = "Ready for next round"
    if (m.room && m.index + 1 === m.rounds.length) next = "Ready for final report"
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
      "data-result-open": yes(m.resultOpen), hidden: present(m.mosaic),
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
          h.span.class("flight-stat difficulty-stat").children(h.span.children("DIFF"), h.strong.children(m.difficulty)),
          h.span.class("flight-stat").children(h.span.children("SCORE"), h.strong.children(total(m))),
          h.span.class("flight-stat elapsed").children(h.span.children("TIME"), h.strong.children(clock(Math.max(0, Math.floor((m.now - m.started) / 1000))))),
        ),
      ),
      flight && round && h.div.class("field-label").children(
        h.div.class("field-index").children(h.span.children("EXPOSURE"), h.strong.children(zero(m.index + 1)), h.small.children(`/${zero(m.rounds.length)}`)),
        h.div.class("exposure-steps").attr("aria-hidden", "true").children(...m.rounds.map((entry, i) =>
          h.i.attrs({ "data-exposure": entry.id, "data-current": yes(i === m.index), "data-complete": yes(i < m.index || reveal && i === m.index) }))),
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
      flight && h.div.class("utility").children(
        musicControl(h, m.music, true),
        !observation && m.tour !== 3 && h.button.class("eu-btn utility-button camera-toggle").attrs({
          type: "button", "aria-label": cameraLabel, "aria-expanded": yes(cameraOpen), "aria-controls": "sky-camera-controls",
        }).on("click", M.ToggleCamera()).children("Camera"),
        guessing && !observation && h.button.class("eu-btn utility-button").attrs({
          type: "button", "aria-expanded": yes(m.layersOpen), "aria-controls": "layer-drawer",
        }).on("click", M.ToggleLayers()).children("Overlays"),
        guessing && h.button.ref(HintFocus).class("eu-btn utility-button").attrs({
          type: "button", "aria-expanded": yes(m.hintsOpen), "aria-describedby": m.tour === 2 && "guide-2" || undefined,
        }).on("click", M.ToggleHints()).children("Hints", h.span.children(`${m.hint}/2`)),
        guessing && h.button.ref(GuideFocus).class("eu-btn utility-button").attr("type", "button").on("click", M.TourStart()).children("Guide"),
        guessing && !observation && tip(2),
        guessing && !observation && m.layersOpen && h.aside.class("drawer instrument layer-drawer").attrs({
          id: "layer-drawer", "aria-label": "Sky map overlays",
        }).children(
          h.div.class("drawer-title").children(h.strong.children("Sky map overlays"), tool("×", "Close sky map overlays", M.ToggleLayers())),
          h.div.class("layer-switches").attrs({ role: "group", "aria-label": "Map legend and overlays" }).children(
            ...LayerName.literals.map(layer => {
              const name = layer === "simbad" && "SIMBAD" || `${layer.charAt(0).toUpperCase()}${layer.slice(1)}`
              return h.button.class("eu-toggle layer-toggle").attrs({
                type: "button", "aria-pressed": yes(m.layers[layer]), "data-layer": layer,
                "aria-describedby": layer === "simbad" && "simbad-status" || undefined,
              }).on("click", M.Layer({ layer })).children(h.i.attr("aria-hidden", "true"), name,
                h.span.attr("aria-hidden", "true").children(m.layers[layer] && "On" || "Off"))
            }),
          ),
          h.p.attr("id", "simbad-status").attr("role", "status").children(m.layers.simbad && catalogCopy[m.catalogStatus]),
          h.p.children("Labels change with zoom."),
          h.p.children("DSS is an optical survey. Colors and fine detail can differ from the observation."),
          h.a.attrs({ href: `${BASE}sky-credits.txt`, target: "_blank", rel: "noopener noreferrer" }).children("Map data credits ↗"),
          " · ", h.a.attrs({ href: "https://simbad.cds.unistra.fr/simbad/", target: "_blank", rel: "noopener noreferrer" }).children("SIMBAD · CDS ↗"),
        ),
        m.hintsOpen && guessing && h.aside.class("drawer instrument hint-drawer").attr("aria-label", "Observation hints").children(
          h.div.class("drawer-title").children(h.strong.children("Observation hints"), tool("×", "Close hints", M.ToggleHints())),
          h.p.attr("aria-live", "polite").children(hintText),
          m.hint < 2 && button(nextHint, M.Hint()),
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
      (m.phase === "Select" || guessing || reveal && observation) && m.photo !== "Ready" && h.div.class("photo-status instrument").children(
        h.span.attr("role", "status").children(photoLabel),
        m.photo === "Loading" && h.progress.attr("aria-label", "Exposure download and decode"),
        m.photo === "Error" && button("Retry exposure", M.RetryPhoto()),
      ),
      m.phase === "Select" && m.online === "Closed" && h.section.class("launch").attr("aria-labelledby", "launch-title").children(
        h.div.class("launch-inner").children(
          h.div.class("launch-kicker").children("DEEP SKY NAVIGATION"),
          h.h1.ref(SelectFocus).attrs({ id: "launch-title", tabindex: "-1" }).children(identity()),
          h.p.class("launch-intro").children("Choose what to search and how much guidance to start with."),
          h.div.class("launch-options").attrs({ role: "group", "aria-label": "Search difficulty" }).children(
            h.span.class("channel").children("DIFFICULTY · BOTH SEARCHES"),
            ...Difficulty.literals.map(difficulty => h.button.class("eu-toggle launch-option").attrs({
              type: "button", "aria-pressed": yes(m.difficulty === difficulty), "data-difficulty": difficulty,
            }).on("click", M.Difficulty({ difficulty })).children(
              h.i.attr("aria-hidden", "true"), h.strong.children(difficulty), h.span.children(difficultyCopy[difficulty]),
            )),
          ),
          h.div.class("launch-play").attrs({ role: "group", "aria-label": "Search activity" }).children(
            h.div.class("launch-activity instrument").children(
              h.p.attr("id", "sky-search-description").children(`Find ${m.rounds.length} telescope exposures in the sky and estimate each distance.`),
              button("Start Sky Search", M.Start(), "launch-start", "primary").attr("aria-describedby", "sky-search-description")),
            h.div.class("launch-activity instrument").children(
              h.p.attr("id", "mosaic-search-description").children("Match close-up crops to their locations on a Roman Space Telescope mosaic."),
              button("Start Mosaic Search", M.OpenMosaic(), "launch-start mosaic-launch").attr("aria-describedby", "mosaic-search-description")),
          ),
          h.div.class("launch-secondary").children(button("High scores", M.Online({ panel: "Scores" })),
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
          h.div.class("eu-toggle-group").attrs({ role: "group", "aria-label": "Leaderboard difficulty" }).children(
            ...Difficulty.literals.map(difficulty => toggle(difficulty, m.scoreMode === difficulty, M.ScoreMode({ difficulty }))),
          ),
          m.pending === "scores" && h.p.attr("role", "status").children("Loading scores…"),
          m.pending === null && !m.onlineError && m.scores.length === 0 && h.p.children("No scores in this mode yet."),
          m.scores.length > 0 && h.ol.class("leaderboard").children(...m.scores.map(entry =>
            h.li.children(h.strong.children(entry.nickname), h.output.children(number.format(entry.score))))),
          m.phase === "Summary" && !m.savedScore && h.div.class("online-form").children(guest(),
            netButton(`Save ${m.difficulty} score`, "submit", false, "primary")),
          m.savedScore && h.p.attr("role", "status").children("Score saved."),
          !!m.onlineError && netButton("Retry leaderboard", "scores"),
        ),
        m.online === "Rooms" && !m.room && h.div.class("online-content").children(
          h.p.children("Share a room code to fly the same exposures together. No account is required."),
          h.div.class("online-form").children(guest(),
            netButton(`Create ${m.difficulty} room`, "create", false, "primary"),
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
        h.div.class("lock-body").attrs({ tabindex: "0", role: "region", "aria-label": "Pin and range controls" }).children(h.div.class("lock-stage").children(
          h.span.class("stage-id").children("01"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.strong.children("Sky pin"), badge(pinSet && "Pinned" || "Not pinned", pinSet)),
            h.div.class("pin-entry").children(
              h.div.attrs({ id: "pin-status", role: "status" }).children(
                Option.isSome(pinned) && h.div.class("pinned-coords").attr("aria-label", "Pinned coordinates").children(
                  h.span.children(h.b.children("RA"), pinned.value[0]),
                  h.span.children(h.b.children("Dec"), pinned.value[1]),
                ),
                !pinSet && h.span.children("Click or tap the sky to pin."),
              ),
              button("Pin center", M.Camera({ action: "pinCenter" }), "pin-command").attrs({
                "aria-describedby": "pin-status", disabled: present(!m.atlas || waiting),
              }),
            ),
          ),
        ),
        h.div.class("lock-stage range-stage").children(
          h.span.class("stage-id").children("02"),
          h.div.class("stage-content").children(
            h.div.class("stage-head").children(h.label.attr("for", "range").children("Range estimate"), badge(rangeSet && "SET" || "REQUIRED", rangeSet)),
            h.p.class("range-instruction").children("Estimate how far away this target is from Earth."),
            h.div.class("range-entry").children(h.output.attr("for", "range").children(rangeReading),
              h.button.class("eu-btn range-set").attrs({ type: "button", "aria-pressed": yes(rangeSet), "data-variant": rangeSet && "nominal" || "secondary" })
                .on("click", M.SetRange()).children("Set range")),
            h.div.class("eu-slider").children(h.div.class("eu-slider-ctrl").children(
              h.div.class("eu-slider-track").attr("aria-hidden", "true").children(
                h.i.class("eu-slider-fill").attr("style", `width:${100 * (m.range.log - minLog) / (maxLog - minLog)}%`)),
              h.input.ref(RangeFocus).class("native-range").attrs({
              id: "range", type: "range", min: String(minLog), max: String(maxLog), step: "0.001", disabled: present(waiting),
                "aria-valuetext": rangeReading, "aria-describedby": m.tour === 4 && "guide-4" || undefined,
              }).value(String(m.range.log)).on("input", ({ value }) => M.Range({ value: Number(value) })),
            )),
            h.label.class("landmark-picker").children(h.span.children("Range landmarks"),
              h.select.attrs({ "aria-label": "Range landmarks" }).on("change", ({ value }) => M.Range({ value: Number.parseFloat(value) })).children(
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
            type: "button", "data-variant": "primary", "aria-disabled": yes(!canLock), "aria-describedby": "lock-status",
          }).on("click", M.Submit()).children(waiting && "Guess locked" || "Lock Coordinates", h.span.attr("aria-hidden", "true").children("↳")),
        ),
        tip(4), tip(5),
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
            h.div.class("sighting-grid").children(sighting("Your pin", comparison.guess), sighting("Target", comparison.target)),
            h.p.class("result-misses").children(h.strong.children("Angular miss: "), comparison.angularMiss),
            h.p.class("result-misses").children(h.strong.children("Range miss: "),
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
          h.button.class("eu-btn next-action").attrs({ type: "button", "data-variant": "primary", disabled: present(roomReady(m) || m.pending === "advance") })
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
        h.div.class("report-score").children(total(m), h.span.children(` / ${number.format(m.rounds.length * 10_000)} pts`)),
        m.room && standings(m.room),
        h.ol.class("report-rounds").attrs({ tabindex: "0", "aria-label": "All observation results" }).children(...m.rounds.map((entry, i) => {
          const r = m.results[entry.id]
          return h.li.children(h.span.children(zero(i + 1)), h.strong.children(entry.name),
            h.output.children(r && number.format(r.direction + r.distance) || "—"))
        })),
        h.div.class("report-actions").children(button("New flight", M.Reselect(), "reselect"),
          !m.room && button(m.savedScore && "High scores" || "Save score / High scores", M.Online({ panel: "Scores" }))),
      ),
      flight && !observation && m.atlas && m.detailStatus !== "idle" && h.div.class("atlas-refining")
        .attrs({ role: "status", "data-detail": m.detailStatus }).children(
          m.detailStatus === "refining" && h.i.attr("aria-hidden", "true"),
          h.span.children(m.detailStatus === "refining" && "Refining sky imagery…" || "DSS detail limit")),
      flight && h.a.class("survey-credit").attrs({
        href: "https://aladin.cds.unistra.fr/AladinLite/", target: "_blank", rel: "noreferrer",
      }).children("DSS2 · ALADIN LITE"),
    )
    return h.div.children(skyGame, m.mosaic && MosaicGame(h, { props: { music: m.music, difficulty: m.difficulty }, onEmit: () => M.CloseMosaic() }))
  },
})

const app = document.getElementById("app")
if (!app) throw new Error("The application root is missing.")
controls = bindMotionControls(app, () => atlas)
const stopMusic = bindMusic(app, `${BASE}audio/hymn-to-the-dawn-loop.mp3`, state => events.dispatchEvent(new CustomEvent("music", { detail: state })))
const game = Layer.launch(BrowserHost.mount(Game, {}, app)).pipe(Effect.runFork)
window.addEventListener("pagehide", event => {
  controls?.stop()
  optics?.stop()
  if (event.persisted) return
  stopMusic()
  controls?.destroy()
  optics?.destroy()
  labelLayout?.disconnect()
  labels?.destroy()
  stopDetailStatus?.()
  stopCatalogStatus?.()
  atlas?.dispose()
  Effect.runFork(Fiber.interrupt(game))
})

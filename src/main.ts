import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Option, Result, Schema, Stream } from "effect"
import { type Atlas, type SkyOcclusion } from "./atlas.js"
import { dailyRounds, formatDistance, galactic, landmarks, maxLog, minLog, score, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, decodeCatalog, type Observation, type Point } from "./catalog.js"
import { initialRange, lockedGuess, reviseRange } from "./lock.js"
import { mountOptics } from "./optics.js"
import { prefetchSurvey } from "./survey.js"
import "../vendor/eva-modern/primitives.css"
import "./style.css"

const Mode = Schema.Literals(["Observation", "Guess"])
const Tour = Schema.Literals([0, 1, 2, 3, 4, 5])
const Camera = Schema.Literals(["target", "guess", "field", "reset", "reveal", "north", "pinCenter"])
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, error: Schema.Number,
  direction: Schema.Number, distance: Schema.Number, guessLy: Schema.Number,
})
const Model = Schema.Struct({
  phase: Schema.Literals(["Loading", "Guessing", "Reveal", "Summary", "Error"]),
  mode: Mode, error: Schema.String, atlas: Schema.Boolean, atlasError: Schema.Boolean,
  rounds: Catalog, index: Schema.Number, results: Schema.Array(RoundResult), pin: Schema.Option(Coordinate),
  range: Schema.Struct({ log: Schema.Number, accepted: Schema.Boolean }),
  hint: Schema.Number, hintsOpen: Schema.Boolean, galactic: Schema.Boolean,
  started: Schema.Number, now: Schema.Number, tour: Tour,
  fitted: Schema.Boolean, science: Schema.Boolean,
})
type Model = typeof Model.Type
type Step = Exclude<typeof Tour.Type, 0>
const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Catalog }, Failed: { error: Schema.String }, AtlasReady: {}, AtlasFailed: {}, Retry: {}, Done: {},
  Next: {}, Hint: {}, ToggleHints: {}, Submit: {}, Tick: {}, TourStart: {}, TourNext: {}, TourEnd: {},
  Mode: { mode: Mode }, Swap: {}, Frame: {}, Pin: { point: Coordinate },
  Range: { value: Schema.Number }, SetRange: {}, Pan: { x: Schema.Number, y: Schema.Number },
  Zoom: { scale: Schema.Number }, Roll: { degrees: Schema.Number }, Camera: { action: Camera },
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
const resetRound = { pin: Option.none<Point>(), range: initialRange, hint: 0, hintsOpen: false, fitted: false, science: false }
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
let atlas: Atlas | undefined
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

function frameSource(round: Observation) {
  return `${BASE}${round.image}`
}
function frameSet(round: Observation) {
  const source = frameSource(round)
  return `${source.replace(/\.webp$/, "-960.webp")} ${round.compactWidth}w, ${source} ${round.imageWidth}w`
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
  const { startAtlas, prepareAtlas } = await import("./atlas.js")
  return { startAtlas, boundary: await prepareAtlas() }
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
const boot = Command.make("Boot", { args: { round: Round } }, ({ round }) => Effect.promise(async () => {
  try {
    const host = document.getElementById("atlas")
    if (!host) return M.AtlasFailed()
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    const { startAtlas, boundary } = await warmSky()
    atlas = startAtlas(host, boundary, readout, point => events.dispatchEvent(new CustomEvent("pin", { detail: point })),
      degrees => writeReading("roll-reading", `${degrees.toFixed(0)}°`),
      ([width]) => writeReading("fov-reading", `${Number(width.toPrecision(3))}°`))
    atlas.round(round)
    return M.AtlasReady()
  } catch {
    return M.AtlasFailed()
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
    for (const panel of document.querySelectorAll(".result-console, .pip-hit, .pilot, .coordinate-ribbon, .flight-head > *")) {
      const r = panel.getBoundingClientRect()
      if (r.width && r.height) blocks.push([r.left - 16, r.top - 16, r.right + 16, r.bottom + 16])
    }
    atlas?.reveal(blocks)
  }
  else atlas?.[action]()
  return M.Done()
}))
const changeCamera = Command.make("ChangeCamera", { args: {
  mode: Mode, scale: Schema.optionalKey(Schema.Number), x: Schema.optionalKey(Schema.Number),
  y: Schema.optionalKey(Schema.Number), degrees: Schema.optionalKey(Schema.Number),
} }, ({ mode, scale, x, y, degrees }) => Effect.sync(() => {
  if (mode === "Observation" && scale !== undefined) optics?.magnify(1 / scale)
  if (mode === "Guess") {
    if (scale !== undefined) atlas?.zoom(scale)
    if (degrees !== undefined) atlas?.roll(degrees)
    if (x !== undefined && y !== undefined) atlas?.pan(x, y)
  }
  return M.Done()
}))
const syncAtlas = Command.make("SyncAtlas", { args: {
  round: Schema.optionalKey(Round), point: Schema.optionalKey(Coordinate),
} }, ({ round, point }) => Effect.sync(() => {
  if (round) atlas?.round(round)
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

const Game = Html.component({ name: "AstraGuessr", model: Model, message: M }).make({
  init: $ => $.set({
    ...resetRound, phase: "Loading", mode: "Observation", error: "", atlas: false, atlasError: false,
    rounds: [], index: 0, results: [], galactic: false, started: 0, now: 0, tour: 0,
  }).run(load.make()),
  update: {
    Loaded: ($, { rounds }) => {
      const round = rounds[0], upcoming = rounds[1]
      if (!round) return $.evolve({ phase: "Error", error: "No telescope observations were available." })
      const start = Date.now()
      let tour: typeof Tour.Type = 0
      if (!hasSeenTour()) tour = 1
      const update = $.evolve({ phase: "Guessing", rounds, started: start, now: start, tour })
      const commands = [fitOptics.make({ fit: false, frame: round.id }), boot.make({ round })]
      if (upcoming) commands.push(preload.make({ round: upcoming }))
      return update.run(...commands)
    },
    Failed: ($, { error }) => $.evolve({ phase: "Error", error }),
    AtlasReady: $ => $.evolve({ atlas: true, atlasError: false }),
    AtlasFailed: $ => $.evolve({ atlasError: true }),
    Retry: $ => {
      const round = current($.model)
      if ($.model.atlas || !$.model.atlasError || !round) return $.model
      return $.evolve({ atlasError: false }).run(boot.make({ round }))
    },
    Done: $ => $.model,
    Mode: ($, { mode }) => {
      if (!isFlight($.model) || mode === $.model.mode) return $.model
      const update = $.evolve({ mode })
      if (mode === "Guess") return update.run(refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(HtmlCommand.focus(OpticFocus, done))
    },
    Swap: $ => {
      if (!isFlight($.model)) return $.model
      const mode = opposite($.model.mode)
      const update = $.evolve({ mode })
      if (mode === "Guess") return update.run(refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
      return update.run(HtmlCommand.focus(OpticFocus, done))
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
    Hint: $ => $.evolve({ hintsOpen: true, hint: Math.min($.model.hint + 1, 2) }),
    ToggleHints: $ => $.evolve({ hintsOpen: !$.model.hintsOpen }),
    Tick: $ => $.evolve({ now: Date.now() }),
    Zoom: ($, { scale }) => $.run(changeCamera.make({ mode: $.model.mode, scale })),
    Roll: ($, { degrees }) => $.run(changeCamera.make({ mode: $.model.mode, degrees })),
    Pan: ($, { x, y }) => $.run(changeCamera.make({ mode: $.model.mode, x, y })),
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
      return $.evolve({ mode: "Observation", tour: 1, hintsOpen: false }).run(HtmlCommand.focus(GuideNext, done))
    },
    TourNext: $ => {
      switch ($.model.tour) {
        case 1: return $.evolve({ tour: 2 }).run(HtmlCommand.focus(HintFocus, done))
        case 2: return $.evolve({ mode: "Guess", tour: 3, hintsOpen: false }).run(refreshReadings.make(), HtmlCommand.focus(SkyFocus, done))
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
      if (m.phase !== "Guessing" || !round || !m.atlas || !guess) return m
      const result = { ...score(round, guess.pin, guess.lightYears), guessLy: guess.lightYears }
      return $.evolve({ phase: "Reveal", mode: "Guess", tour: 0, hintsOpen: false, results: [...m.results, result] })
        .run(steer.make({ action: "reveal" }), saveTour.make(), HtmlCommand.focus(RevealFocus, done))
    },
    Next: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      const index = m.index + 1, round = m.rounds[index], upcoming = m.rounds[index + 1]
      if (!round) return $.evolve({ phase: "Summary", mode: "Observation", tour: 0, science: false })
        .run(HtmlCommand.focus(SummaryFocus, done))
      const start = Date.now()
      const update = $.evolve({ ...resetRound, phase: "Guessing", mode: "Observation", index, started: start, now: start, tour: 0 })
      const commands = [syncAtlas.make({ round }), fitOptics.make({ fit: false, frame: round.id }), HtmlCommand.focus(OpticFocus, done)]
      if (upcoming) commands.push(preload.make({ round: upcoming }))
      return update.run(...commands)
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
    model.phase === "Guessing" && Subscription.make("clock", Stream.tick("1 second").pipe(Stream.map(() => M.Tick()))),
  ],
  view: (h, m) => {
    const round = current(m), result = m.results[m.index]
    const flight = isFlight(m), reveal = m.phase === "Reveal", guessing = m.phase === "Guessing"
    const observation = m.mode === "Observation", preview = opposite(m.mode)
    const pinSet = Option.isSome(m.pin), rangeSet = m.range.accepted
    const canLock = pinSet && rangeSet && m.atlas
    const button = (label: string, message: Message, cls = "", variant = "secondary") => h.button
      .class(`eu-btn ${cls}`).attrs({ type: "button", "data-variant": variant }).on("click", message).children(label)
    const toggle = (label: string, selected: boolean, message: Message) => h.button.class("eu-toggle").attrs({
      type: "button", "aria-pressed": yes(selected),
    }).on("click", message).children(label)
    const tool = (symbol: string, label: string, message: Message) => h.button.class("eu-btn tool")
      .attrs({ type: "button", title: label, "aria-label": label }).on("click", message).children(symbol)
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
    if (canLock) lockCopy = "Both measurements ready"
    let next = "Next observation"
    if (m.index + 1 === m.rounds.length) next = "Flight report"
    let fitLabel = "Fit image"
    if (m.fitted) fitLabel = "Fill screen"
    let surveyLabel = "Acquiring survey"
    if (m.atlasError) surveyLabel = "Survey unavailable"
    let fieldScale = ""
    if (round) fieldScale = `${(round.fovDeg[0] * 60).toPrecision(3)}′ × ${(round.fovDeg[1] * 60).toPrecision(3)}′`
    let angle = ""
    if (result) angle = `${Number(result.angle.toPrecision(4))}°`
    let nextHint = "Read first hint"
    if (m.hint > 0) nextHint = "Read second hint"

    return h.main.class("eu-shell flight").attrs({ "data-theme": "modern", "data-fui": "", "data-mode": m.mode, "data-phase": m.phase }).children(
      h.div.class("view optical").attr("data-primary", yes(observation)).children(
        h.div.ref(OpticFocus).class("optic-port").attrs({
          id: "optics", tabindex: observation && flight && "0" || "-1", role: "region",
          "aria-label": "Telescope image. Drag or use arrow keys to pan. Pinch, scroll or use plus and minus to zoom.",
          "aria-hidden": yes(!observation),
        }).children(round && h.img.class("optic-image").attrs({
          id: "observation-image", src: frameSource(round), srcset: frameSet(round), sizes: "100vw", alt, draggable: "false", fetchpriority: "high",
        })),
      ),
      h.div.class("view survey").attr("data-primary", yes(!observation)).children(
        h.div.ref(SkyFocus).class("atlas").attrs({
          id: "atlas", tabindex: !observation && flight && "0" || "-1", role: "region",
          "aria-label": "Sky atlas. Arrow keys steer, plus and minus zoom, Q and E roll, 0 resets north, Enter pins the center.",
          "aria-hidden": yes(observation),
          "aria-describedby": m.tour === 3 && "guide-3" || undefined,
        }),
        !m.atlas && h.div.class("atlas-signal").attr("role", "status").children(h.i, h.span.children(surveyLabel)),
      ),
      h.div.class("edge-shade").attr("aria-hidden", "true"),
      flight && h.div.class("sight-frame").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && h.header.class("flight-head").children(
        h.div.class("identity instrument").children(
          h.span.class("astra-mark").attr("aria-hidden", "true").children(h.i),
          h.div.children(h.strong.children("AstraGuessr"), h.span.children("DAILY SKY SURVEY")),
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
      flight && observation && round && h.div.class("optics-caption").children(
        h.span.class("caption-rule").attr("aria-hidden", "true"),
        h.div.children(h.span.class("channel").children("OPTICAL FEED"), h.strong.children(round.telescope),
          h.span.class("optic-spec").children(`${round.instrument}  /  ${fieldScale}`)),
      ),
      flight && observation && h.div.class("optic-tools instrument").children(
        tool("−", "Zoom observation out", M.Zoom({ scale: 1.6 })),
        tool("+", "Zoom observation in", M.Zoom({ scale: 0.625 })),
        button(fitLabel, M.Fit(), "fit-control"),
        tip(1),
      ),
      flight && h.div.class("utility").children(
        guessing && h.button.ref(HintFocus).class("eu-btn utility-button").attrs({
          type: "button", "aria-expanded": yes(m.hintsOpen), "aria-describedby": m.tour === 2 && "guide-2" || undefined,
        }).on("click", M.ToggleHints()).children("Hints", h.span.children(`${m.hint}/2`)),
        guessing && h.button.ref(GuideFocus).class("eu-btn utility-button").attr("type", "button").on("click", M.TourStart()).children("Guide"),
        guessing && tip(2),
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
          h.div.class("pilot-label").children(h.span.children("ROLL"), h.output.attrs({ id: "roll-reading", "aria-label": "Camera roll" })),
          h.div.class("pilot-row").attrs({ role: "group", "aria-label": "Roll orientation" }).children(
            tool("↶", "Roll left (Q)", M.Roll({ degrees: -15 })), tool("N", "Reset north (0)", M.Camera({ action: "north" })),
            tool("↷", "Roll right (E)", M.Roll({ degrees: 15 }))),
        ),
        !reveal && h.div.class("pilot-group pilot-pan").children(h.span.class("pilot-label").children("STEER"),
          h.div.class("pilot-row").attrs({ role: "group", "aria-label": "Pan and tilt" }).children(
            tool("←", "Pan left", M.Pan({ x: -0.2, y: 0 })), tool("↑", "Tilt up", M.Pan({ x: 0, y: -0.2 })),
            tool("↓", "Tilt down", M.Pan({ x: 0, y: 0.2 })), tool("→", "Pan right", M.Pan({ x: 0.2, y: 0 }))),
        ),
        h.div.class("pilot-group").children(
          h.div.class("pilot-label").children(h.span.children("FOV WIDTH"), h.output.attrs({ id: "fov-reading", "aria-label": "Horizontal field of view" })),
          h.div.class("pilot-row").attrs({ role: "group", "aria-label": "Zoom and reset sky" }).children(
            tool("−", "Zoom atlas out", M.Zoom({ scale: 1.6 })), tool("+", "Zoom atlas in", M.Zoom({ scale: 0.625 })),
            !reveal && button("Field", M.Camera({ action: "field" }), "field-control").attr("title", "Match the observation field scale"),
            tool("⌂", "Reset entire sky", M.Camera({ action: "reset" }))),
        ),
        !reveal && tip(3),
      ),
      flight && !observation && !reveal && h.div.class("aim").attr("aria-hidden", "true").children(h.i, h.i, h.i, h.i),
      flight && !observation && m.atlasError && h.div.class("retry instrument").children(
        h.p.children("Sky navigation could not start. WebGL 2 is required."), button("Retry atlas", M.Retry()),
      ),
      m.phase === "Loading" && h.div.class("system-message").attr("role", "status").children("Acquiring observation…"),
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
        h.span.class("channel").children(`DAILY SURVEY / ${displayDate} UTC`),
        h.h1.ref(SummaryFocus).attr("tabindex", "-1").children("Flight complete"),
        h.div.class("report-score").children(total(m), h.span.children(" / 50,000 pts")),
        h.ol.children(...m.results.map((r, i) => h.li.children(h.span.children(zero(i + 1)),
          h.strong.children(m.rounds[i]?.name), h.output.children(number.format(r.direction + r.distance))))),
        h.p.children("The next survey opens at 00:00 UTC."),
      ),
      flight && h.a.class("survey-credit").attrs({
        href: "https://aladin.cds.unistra.fr/AladinLite/", target: "_blank", rel: "noreferrer",
      }).children("DSS2 · CDS ALADIN LITE"),
    )
  },
})

const app = document.getElementById("app")
if (!app) throw new Error("The application root is missing.")
Layer.launch(BrowserHost.mount(Game, {}, app)).pipe(Effect.runFork)

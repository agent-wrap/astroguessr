import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Match, Option, Result, Schema, Stream } from "effect"
import { type Atlas } from "./atlas.js"
import { dailyRounds, formatDistance, galactic, landmarks, maxLog, minLog, score, sexagesimal } from "./astro.js"
import { Catalog, Coordinate, Round, decodeCatalog, type Observation, type Point } from "./catalog.js"
import { prefetchSurvey } from "./survey.js"
import "./style.css"

const Phase = Schema.Literals(["Loading", "Briefing", "Guessing", "Reveal", "Summary", "Error"])
const TourStep = Schema.Literals([0, 1, 2, 3, 4, 5])
const RoundResult = Schema.Struct({
  angle: Schema.Number, within: Schema.Boolean, error: Schema.Number, direction: Schema.Number,
  distance: Schema.Number, guessLy: Schema.Number,
})
const Model = Schema.Struct({
  phase: Phase, error: Schema.String, atlas: Schema.Boolean, rounds: Catalog, index: Schema.Number,
  results: Schema.Array(RoundResult), pin: Schema.Option(Coordinate), log: Schema.Number,
  hint: Schema.Number, galactic: Schema.Boolean, started: Schema.Number, now: Schema.Number,
  tour: TourStep, seen: Schema.Boolean,
})
type Model = typeof Model.Type
type Step = typeof TourStep.Type
const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Catalog }, Failed: { error: Schema.String }, AtlasReady: {}, Done: {},
  Begin: {}, Next: {}, Hint: {}, Submit: {}, Tick: {}, TourStart: {}, TourNext: {}, TourEnd: {}, WarmAtlas: {},
  Frame: { galactic: Schema.Boolean }, Pin: { point: Coordinate }, Distance: { value: Schema.Number },
  Zoom: { scale: Schema.Number },
  Nav: { action: Schema.Literals(["target", "guess", "field", "reset"]) },
})
type Message = typeof M.Type

const BASE = import.meta.env.BASE_URL
const day = new Date().toISOString().slice(0, 10)
const tourKey = "astra-tour-seen"
const now = () => Date.now()
const number = new Intl.NumberFormat("en-US")
const zero = (n: number) => String(n).padStart(2, "0")
const present = (condition: boolean) => {
  if (condition) return ""
  return undefined
}
const aria = (value: boolean) => {
  if (value) return "true"
  return "false"
}
const done = () => M.Done()
const clock = (n: number) => `${zero(Math.floor(n / 60))}:${zero(n % 60)}`
const displayDate = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
  .format(new Date(`${day}T00:00:00Z`)).toUpperCase()
const current = (m: Model) => m.rounds[m.index]
const total = (m: Model) => number.format(m.results.reduce((n, r) => n + r.direction + r.distance, 0))
const frameStart = { pin: Option.none<Point>(), log: 3, hint: 0 }
const atlasEvents = new EventTarget()
const decodePoint = Schema.decodeUnknownOption(Coordinate)
const ArrowHint = Html.ref("arrow-hint", "button")
const TourControl = Html.ref("tour-control", "button")
const RevealTitle = Html.ref("reveal-title", "h2")
const SummaryTitle = Html.ref("summary-title", "h1")
const RoundTitle = Html.ref("round-title", "h2")
const SkyFocus = Html.ref("sky-focus", "div")
const WarpFocus = Html.ref("warp-focus", "input")
const LockFocus = Html.ref("lock-focus", "button")
const RevealDone = Html.ref("reveal-done", "button")

let atlas: Atlas | undefined
let useGalactic = false
let lastPoint: Point = [0, 0]
let lastRegion = "—"
function readout(point: Point, region: string) {
  lastPoint = point
  lastRegion = region
  let values = sexagesimal(point)
  if (useGalactic) {
    const [l, b] = galactic(point)
    values = [`${l.toFixed(3)}°`, `${b.toFixed(3)}°`]
  }
  // Keep high-frequency cursor updates out of the mission component's render path.
  const readouts: ReadonlyArray<readonly [string, string]> = [["coord-a", values[0]], ["coord-b", values[1]], ["coord-region", region]]
  for (const [id, value] of readouts) {
    const output = document.getElementById(id)
    if (output && output.textContent !== value) output.textContent = value
  }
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
function frameSmall(round: Observation) {
  return frameSource(round).replace(/\.webp$/, "-960.webp")
}
function frameSet(round: Observation) {
  return `${frameSmall(round)} ${round.compactWidth}w, ${frameSource(round)} ${round.imageWidth}w`
}
const frameSizes = "(max-width: 860px) 100vw, 50vw"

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
const warmInBackground = () => { void warmSky().catch(() => {}) }
const warmAfterPaint = Command.make("WarmAfterPaint", {}, () => Effect.sync(() => {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (typeof window.requestIdleCallback === "function") requestIdleCallback(warmInBackground, { timeout: 1000 })
    else setTimeout(warmInBackground, 0)
  }))
  return M.Done()
}))
const warmOnIntent = Command.make("WarmOnIntent", {}, () => Effect.sync(() => {
  warmInBackground()
  return M.Done()
}))
const boot = Command.make("Boot", { args: { round: Round } }, ({ round }) => Effect.promise(async () => {
  try {
    const host = document.getElementById("atlas")
    if (!host) throw new Error("No atlas host")
    const { startAtlas, boundary } = await warmSky()
    atlas = startAtlas(host, boundary, readout, point => atlasEvents.dispatchEvent(new CustomEvent("pin", { detail: point })))
    atlas.round(round)
    return M.AtlasReady()
  } catch {
    return M.Failed({ error: "Sky navigation could not start. Check WebGL 2 support and reload." })
  }
}))
const steer = Command.make("Steer", { args: {
  action: Schema.Literals(["round", "reveal", "pin", "zoom", "target", "guess", "field", "reset"]),
  round: Schema.optionalKey(Round), point: Schema.optionalKey(Coordinate), scale: Schema.optionalKey(Schema.Number),
} }, ({ action, round, point, scale }) => Effect.sync(() => {
  switch (action) {
    case "round": if (round) atlas?.round(round); break
    case "pin": if (point) atlas?.place(point); break
    case "zoom": if (scale !== undefined) atlas?.zoom(scale); break
    default: atlas?.[action]()
  }
  return M.Done()
}))
const updateFrame = Command.make("UpdateFrame", { args: { galactic: Schema.Boolean } }, ({ galactic }) => Effect.sync(() => {
  useGalactic = galactic
  readout(lastPoint, lastRegion)
  return M.Done()
}))
const saveTour = Command.make("SaveTour", {}, () => Effect.sync(() => {
  try {
    localStorage.setItem(tourKey, "1")
  } catch {
    // The tour remains dismissed for this flight if storage is unavailable.
  }
  return M.Done()
}))
const preload = Command.make("PreloadFrame", { args: { round: Round } }, ({ round }) => Effect.sync(() => {
  const image = new Image()
  image.fetchPriority = "low"
  image.sizes = frameSizes
  image.srcset = frameSet(round)
  return M.Done()
}))
const nextStep = Match.type<Step>().pipe(
  Match.when(0, (): Step => 0), Match.when(1, (): Step => 2), Match.when(2, (): Step => 3),
  Match.when(3, (): Step => 4), Match.when(4, (): Step => 5), Match.when(5, (): Step => 5), Match.exhaustive,
)
const tourCopy = {
  1: "Look for patterns and foreground stars in the observation.",
  2: "Read a hint for a clue about the object or its constellation.",
  3: "Click the sky or press Enter on the chart to place your pin.",
  4: "Set your distance estimate with the dial or its landmark buttons.",
  5: "Lock your guess to compare it with the true footprint and distance.",
}

const Game = Html.component({ name: "AstraGuessr", model: Model, message: M }).make({
  init: $ => $.set({
    ...frameStart, phase: "Loading", error: "", atlas: false, rounds: [], index: 0,
    results: [], galactic: false, started: 0, now: 0, tour: 0, seen: hasSeenTour(),
  }).run(load.make()),
  update: {
    Loaded: ($, { rounds }) => $.evolve({ phase: "Briefing", rounds }).run(warmAfterPaint.make()),
    WarmAtlas: $ => $.run(warmOnIntent.make()),
    Failed: ($, { error }) => $.evolve({ phase: "Error", error, tour: 0 }),
    AtlasReady: $ => $.evolve({ atlas: true }),
    Done: $ => $.model,
    Begin: $ => {
      const round = current($.model)
      if ($.model.phase !== "Briefing" || !round) return $.model
      const start = now()
      const next = $.model.rounds[1]
      const update = $.evolve({ phase: "Guessing", started: start, now: start, seen: true })
      const commands = []
      commands.push(boot.make({ round }), HtmlCommand.focus(RoundTitle, done))
      if (!$.model.seen) commands.push(saveTour.make())
      if (next) commands.push(preload.make({ round: next }))
      return update.run(...commands)
    },
    Pin: ($, { point }) => {
      if ($.model.phase !== "Guessing") return $.model
      const command = steer.make({ action: "pin", point })
      if ($.model.tour === 3) return $.evolve({ pin: Option.some(point), tour: 4 }).run(command, HtmlCommand.focus(WarpFocus, done))
      return $.evolve({ pin: Option.some(point) }).run(command)
    },
    Distance: ($, { value }) => {
      if ($.model.phase !== "Guessing" || !Number.isFinite(value)) return $.model
      return $.evolve({ log: Math.min(maxLog, Math.max(minLog, value)) })
    },
    Frame: ($, { galactic }) => $.evolve({ galactic }).run(updateFrame.make({ galactic })),
    Hint: $ => $.evolve({ hint: Math.min($.model.hint + 1, 2) }),
    Tick: $ => $.evolve({ now: now() }),
    Zoom: ($, { scale }) => $.run(steer.make({ action: "zoom", scale })),
    Nav: ($, { action }) => $.run(steer.make({ action })),
    TourStart: $ => {
      if ($.model.phase === "Briefing") {
        const round = current($.model)
        if (!round) return $.model
        const start = now()
        const next = $.model.rounds[1]
        const update = $.evolve({ phase: "Guessing", started: start, now: start, tour: 1 })
        if (next) return update.run(boot.make({ round }), preload.make({ round: next }), HtmlCommand.focus(TourControl, done))
        return update.run(boot.make({ round }), HtmlCommand.focus(TourControl, done))
      }
      if ($.model.phase !== "Guessing") return $.model
      return $.evolve({ tour: 1 }).run(HtmlCommand.focus(TourControl, done))
    },
    TourNext: $ => {
      if ($.model.tour === 0 || $.model.tour === 3 || $.model.tour === 5) return $.model
      const step = nextStep($.model.tour)
      const update = $.evolve({ tour: step })
      return Match.value(step).pipe(
        Match.when(2, () => update.run(HtmlCommand.focus(ArrowHint, done))),
        Match.when(3, () => update.run(HtmlCommand.focus(SkyFocus, done))),
        Match.when(4, () => update.run(HtmlCommand.focus(WarpFocus, done))),
        Match.when(5, () => update.run(HtmlCommand.focus(LockFocus, done))),
        Match.orElse(() => update.run(HtmlCommand.focus(TourControl, done))),
      )
    },
    TourEnd: $ => {
      const update = $.evolve({ tour: 0, seen: true })
      if ($.model.phase === "Reveal") return update.run(saveTour.make(), HtmlCommand.focus(RevealTitle, done))
      return update.run(saveTour.make(), HtmlCommand.focus(RoundTitle, done))
    },
    Submit: $ => {
      const m = $.model
      const round = current(m)
      if (m.phase !== "Guessing" || !round || Option.isNone(m.pin) || !m.atlas) return m
      const guessLy = 10 ** m.log
      const result = { ...score(round, m.pin.value, guessLy), guessLy }
      if (m.tour !== 0) return $.evolve({ phase: "Reveal", tour: 5, results: [...m.results, result] })
        .run(steer.make({ action: "reveal" }), HtmlCommand.focus(RevealDone, done))
      return $.evolve({ phase: "Reveal", results: [...m.results, result] })
        .run(steer.make({ action: "reveal" }), HtmlCommand.focus(RevealTitle, done))
    },
    Next: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      const index = m.index + 1
      const round = m.rounds[index]
      if (!round) {
        const update = $.evolve({ phase: "Summary", tour: 0, seen: m.seen || m.tour !== 0 })
        if (m.tour !== 0) return update.run(saveTour.make(), HtmlCommand.focus(SummaryTitle, done))
        return update.run(HtmlCommand.focus(SummaryTitle, done))
      }
      const start = now(), next = m.rounds[index + 1]
      const update = $.evolve({ ...frameStart, phase: "Guessing", index, started: start, now: start, tour: 0, seen: m.seen || m.tour !== 0 })
      const commands = [steer.make({ action: "round", round }), HtmlCommand.focus(RoundTitle, done)]
      if (m.tour !== 0) commands.push(saveTour.make())
      if (next) commands.push(preload.make({ round: next }))
      return update.run(...commands)
    },
  },
  subscriptions: ({ model }) => [
    Subscription.make("pin", Stream.fromEventListener(atlasEvents, "pin").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodePoint(event.detail), () => "Invalid pin position")
        return Result.fail("Expected a pin position")
      }),
      Stream.map(point => M.Pin({ point })),
    )),
    model.phase === "Guessing" && Subscription.make("clock", Stream.tick("1 second").pipe(Stream.map(() => M.Tick()))),
  ],
  view: (h, m) => {
    const round = current(m)
    const result = m.results[m.index]
    const inFlight = m.phase === "Guessing" || m.phase === "Reveal"
    const reveal = m.phase === "Reveal"
    const button = (label: string, msg: Message, cls = "") => h.button.class(cls).attr("type", "button").on("click", msg).children(label)
    const startButton = (label: string, msg: Message, cls = "") => h.button.class(cls).attr("type", "button")
      .on("pointerenter", M.WarmAtlas()).on("focus", M.WarmAtlas()).on("click", msg).children(label)
    const metric = (label: string, value: string) => h.div.class("metric").children(h.span.children(label), h.strong.children(value))
    const heading = (id: string, label: string, units: string) => h.div.class("panel-heading").children(
      h.span.class("index").children(id), h.h2.children(label), h.span.class("panel-end").children(units))
    const hintText = () => {
      if (round && m.hint === 1) return round.hint
      if (round && m.hint === 2) return `${round.hint} Constellation: ${round.constellation}.`
      return "Two optional cues are available."
    }
    const tip = (step: Exclude<Step, 0>) => {
      if (m.tour !== step || reveal) return null
      return h.aside.class(`tour-tip tour-${step}`).attrs({ id: `tour-${step}`, "aria-label": `Flight guide step ${step} of 5` }).children(
        h.div.class("tip-copy").children(h.strong.children(`${zero(step)} / 05`), h.p.children(tourCopy[step])),
        h.div.class("tip-actions").children(
          step !== 3 && step !== 5 && h.button.ref(TourControl).attr("type", "button").attr("aria-describedby", `tour-${step}`).on("click", M.TourNext()).children("Continue"),
          button("Skip tour", M.TourEnd(), "subtle"),
        ),
      )
    }
    let state = "STANDBY", roundIndex = "– / 05", timer = "–:–", mode = "ready"
    if (m.phase === "Loading") state = "LOADING CATALOG"
    if (m.phase === "Error") state = "SYSTEM UNAVAILABLE"
    if (m.phase === "Summary") state = "FLIGHT COMPLETE"
    if (inFlight) {
      mode = "active"
      state = "ACQUIRING SKY SURVEY"
      if (m.atlas) state = "NAVIGATION ONLINE"
      if (reveal) state = "TARGET VERIFIED"
      roundIndex = `${zero(m.index + 1)} / 05`
      timer = clock(Math.max(0, Math.floor((m.now - m.started) / 1000)))
    }
    let aLabel = "Right ascension · h m s", bLabel = "Declination · ° ′ ″"
    if (m.galactic) { aLabel = "Galactic longitude · °"; bLabel = "Galactic latitude · °" }
    let imageAlt = "Unidentified telescope observation"
    if (round && reveal) imageAlt = round.name
    let nextLabel = "Next observation"
    if (m.index + 1 === m.rounds.length) nextLabel = "Flight report"
    let scanLabel = "Read hint 1 / 2"
    if (m.hint === 1) scanLabel = "Read hint 2 / 2"
    if (m.hint === 2) scanLabel = "Hints read"
    let pinText = "No pin · Click the chart or press Enter"
    if (Option.isSome(m.pin)) pinText = `PIN  ${sexagesimal(m.pin.value).join("  /  ")}`
    let offset = ""
    if (result) {
      offset = `${result.angle.toFixed(3)}° from center`
      if (result.within) offset = "Inside the footprint"
    }
    let briefTitle = "Briefing", briefCopy = "Use the sky chart and distance dial to identify five telescope fields."
    if (m.phase === "Loading") briefCopy = "Retrieving the observation catalog."
    if (m.phase === "Error") { briefTitle = "Flight unavailable"; briefCopy = m.error }
    return h.div.class("ship").children(
      h.header.class("masthead").children(
        h.div.class("brand").children(h.span.class("insignia").attr("aria-hidden", "true"), h.div.children(
          h.div.class("wordmark").children("ASTRA / GUESSR"), h.div.class("subbrand").children("CELESTIAL NAVIGATION"))),
        h.div.class("mission-code").children("DAILY FLIGHT", h.strong.children(`${displayDate} UTC`)),
        h.div.class("telemetry").children(metric("Observation", roundIndex), metric("Score · pts", total(m)), metric("Elapsed · m:s", timer)),
      ),
      h.main.class(`mission ${mode}`).children(
        h.div.class("mission-strip").children(h.span.children(h.i.class("light"), state),
          inFlight && !reveal && button("Flight guide", M.TourStart(), "subtle")),
        !inFlight && h.section.class("briefing").children(
          m.phase === "Summary" && h.div.children(
            h.p.class("eyebrow").children("05 / 05  •  FLIGHT REPORT"),
            h.h1.ref(SummaryTitle).attr("tabindex", "-1").children("Flight complete."),
            h.div.class("flight-score").children(total(m), h.span.children(" / 50,000 pts")),
            h.ol.class("flight-results").children(...m.results.map((r, i) => h.li.children(
              h.span.children(zero(i + 1)), h.strong.children(m.rounds[i]?.name), h.span.children(number.format(r.direction + r.distance))))),
            h.p.children("The next set opens at 00:00 UTC."),
          ),
          m.phase !== "Summary" && h.div.class("brief-content").children(
            h.p.class("eyebrow").children("FLIGHT OPERATIONS / 01"),
            h.h1.children(briefTitle), h.p.children(briefCopy),
            m.phase === "Briefing" && h.div.class("brief-actions").children(
              !m.seen && startButton("Start guided flight", M.TourStart(), "primary"),
              !m.seen && startButton("Skip tour and begin", M.Begin()),
              m.seen && startButton("Begin daily flight", M.Begin(), "primary"),
              m.seen && startButton("Replay flight guide", M.TourStart(), "subtle"),
            ),
            h.dl.class("brief-meta").children(h.dt.children("Observations"), h.dd.children("05"),
              h.dt.children("Maximum score"), h.dd.children("50,000 pts"), h.dt.children("Next rotation"), h.dd.children("00:00 UTC")),
          ),
        ),
        h.div.class("deck").attrs({ hidden: present(!inFlight) }).children(
          h.section.class("panel viewport").children(
            heading("01", "Observation", "OPTICAL / IR"),
            h.h2.ref(RoundTitle).class("sr-only").attr("tabindex", "-1").children(`Observation ${m.index + 1}`),
            h.div.class("frame").children(
              inFlight && round && h.img.attrs({ src: frameSource(round), srcset: frameSet(round), sizes: frameSizes, alt: imageAlt }),
              tip(1),
            ),
            round && h.div.class("instrument").children(
              h.span.children(round.telescope), h.strong.children(round.instrument),
              h.span.class("field-dimensions").children(`${(round.fovDeg[0] * 60).toPrecision(3)}′ × ${(round.fovDeg[1] * 60).toPrecision(3)}′`),
            ),
            reveal && round && result && h.div.class("reveal").children(
              h.p.class("eyebrow").children("VERIFIED TARGET"),
              h.h2.ref(RevealTitle).attr("tabindex", "-1").children(round.name), h.p.children(round.explanation),
              h.div.class("result-grid").children(metric("Direction · /5,000", number.format(result.direction)),
                metric("Distance · /5,000", number.format(result.distance)), metric("Actual range", formatDistance(round.distanceLy))),
              h.p.class("fine").children(`${offset} · Estimate ${formatDistance(result.guessLy)} · Uncertainty ±${formatDistance(round.uncertaintyLy)}`),
              h.details.class("credits").children(h.summary.children("Science, filters & image credits"),
                h.p.children(`Filters: ${round.filters.join(" · ")}`),
                h.p.children(`Color: ${round.colors.join(" · ")}`),
                h.p.children(`Pointing: ${round.astrometry}`),
                h.p.children(h.a.attrs({ href: round.distanceSource, target: "_blank", rel: "noreferrer" }).children("Distance citation"), ` · ${round.distanceCitation}`),
                h.p.children(h.a.attrs({ href: round.source, target: "_blank", rel: "noreferrer" }).children("Image source"), ` · ${round.credit} · ${round.license}`)),
              m.tour === 5 && h.aside.class("tour-tip inline-tip").children(
                h.div.class("tip-copy").children(h.strong.children("05 / 05"), h.p.children("Compare your score and pin with the confirmed target.")),
                h.button.ref(RevealDone).attr("type", "button").on("click", M.TourEnd()).children("Finish tour")),
            ),
            !reveal && h.div.class("scanner tour-anchor").children(
              h.div.children(h.p.class("eyebrow").children("FIELD NOTES"), h.p.attr("aria-live", "polite").children(hintText())),
              h.button.ref(ArrowHint).attrs({ type: "button", disabled: present(m.hint === 2) }).on("click", M.Hint()).children(scanLabel),
              tip(2),
            ),
          ),
          h.section.class("panel navigation").children(
            heading("02", "Sky chart", "DSS2 / HiPS"),
            h.div.class("nav-toolbar").children(
              h.div.class("segmented").children(
                h.button.attrs({ type: "button", "aria-pressed": aria(!m.galactic) }).on("click", M.Frame({ galactic: false })).children("ICRS"),
                h.button.attrs({ type: "button", "aria-pressed": aria(m.galactic) }).on("click", M.Frame({ galactic: true })).children("Galactic")),
              h.div.class("coordinates").children(
                h.div.class("metric").children(h.span.children(aLabel), h.strong.attr("id", "coord-a")),
                h.div.class("metric").children(h.span.children(bLabel), h.strong.attr("id", "coord-b")),
                h.div.class("metric").children(h.span.children("Constellation · IAU"), h.strong.attr("id", "coord-region")))),
            h.div.class("atlas-shell").children(
              h.div.ref(SkyFocus).class("atlas").attrs({ id: "atlas", tabindex: "0", role: "region", "aria-label": "Sky chart. Arrow keys pan, plus and minus zoom, Enter drops a pin.", "aria-describedby": m.tour === 3 && "tour-3" || undefined }),
              h.div.class("reticle").attr("aria-hidden", "true").children(h.i, h.b),
              !m.atlas && h.span.class("sky-loading").children("Acquiring sky survey"),
              h.div.class("atlas-controls").children(
                h.button.attrs({ type: "button", "aria-label": "Zoom in" }).on("click", M.Zoom({ scale: 0.625 })).children("+"),
                h.button.attrs({ type: "button", "aria-label": "Zoom out" }).on("click", M.Zoom({ scale: 1.6 })).children("−"),
                h.button.attrs({ type: "button", "aria-label": "Reset entire sky" }).on("click", M.Nav({ action: "reset" })).children("Reset")),
              tip(3)),
            h.div.class("nav-footer").children(h.span.class("pin-status").children(pinText),
              reveal && h.div.class("map-links").children(button("Target", M.Nav({ action: "target" })), button("Your pin", M.Nav({ action: "guess" }))),
              !reveal && button("Field scale", M.Nav({ action: "field" }))),
          ),
          h.section.class("panel throttle").children(
            heading("03", "Range estimate", "LOG DISTANCE / LY"),
            h.div.class("warp-body").children(
              h.div.class("range-value").children(h.label.attr("for", "warp").children("Estimated range"),
                h.output.attr("for", "warp").children(formatDistance(10 ** m.log))),
              h.div.class("slider-shell tour-anchor").children(
                h.input.ref(WarpFocus).class("warp-input").attrs({
                  id: "warp", type: "range", min: String(minLog), max: String(maxLog), step: "any", disabled: present(reveal),
                  "aria-valuetext": formatDistance(10 ** m.log),
                  "aria-describedby": m.tour === 4 && "tour-4" || undefined,
                }).value(String(m.log)).on("input", ({ value }) => M.Distance({ value: Number(value) })),
                tip(4),
                h.div.class("landmarks").children(...landmarks.map(([name, distance], i) =>
                  h.button.class(`landmark tick-${i}`).attrs({
                    type: "button", disabled: present(reveal), title: formatDistance(distance),
                    style: `--tick:${100 * (Math.log10(distance) - minLog) / (maxLog - minLog)}%`,
                  }).on("click", M.Distance({ value: Math.log10(distance) })).children(name)))),
              h.div.class("lock-controls tour-anchor").children(
                reveal && button(nextLabel, M.Next(), "primary"),
                !reveal && h.button.ref(LockFocus).class("primary").attrs({ type: "button", disabled: present(Option.isNone(m.pin) || !m.atlas) })
                  .on("click", M.Submit()).children("Lock coordinates"),
                tip(5))),
          ),
        ),
      ),
      h.footer.class("ship-footer").children(h.span.children("ASTRA / FLIGHT OPERATIONS"),
        h.span.children("ARROWS  STEER  ·  + / −  ZOOM  ·  ENTER  PIN"),
        h.span.children("CDS / ALADIN LITE")),
    )
  },
})

const app = document.getElementById("app")
if (!app) throw new Error("The application root is missing.")
Layer.launch(BrowserHost.mount(Game, {}, app)).pipe(Effect.runFork)

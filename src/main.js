import { Command, Subscription, UiSchema } from "@effect/ui"
import { BrowserHost, Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Layer, Schema, Stream } from "effect"
import { atlasEvents, constellation, runAtlas, startAtlas, zoomAtlas } from "./atlas.js"
import { dailyRounds, formatDistance, galactic, landmarks, maxLog, minLog, score, sexagesimal } from "./astro.js"
import { Coordinate, decodeCatalog } from "./catalog.js"
import "./style.css"

const M = UiSchema.TaggedEnum({
  Loaded: { rounds: Schema.Unknown },
  Failed: { error: Schema.String },
  AtlasReady: {}, NavDone: {},
  Begin: {}, Next: {}, Hint: {}, Toggle: {}, Submit: {}, Tick: {},
  Cursor: { point: Coordinate }, Pin: { point: Coordinate },
  Distance: { value: Schema.Number }, Zoom: { scale: Schema.Number },
  Nav: { action: Schema.String },
})
const fetchRounds = Command.make("FetchRounds", {}, () => Effect.promise(async () => {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}rounds.json`)
    if (!res.ok) throw new Error(`Catalog request returned ${res.status}.`)
    return M.Loaded({ rounds: decodeCatalog(await res.json()) })
  } catch (e) {
    console.error(e)
    return M.Failed({ error: "The mission catalog is unavailable. Reload to try again." })
  }
}))
const bootAtlas = Command.make("BootAtlas", {}, () => Effect.promise(async () => {
  try {
    await startAtlas()
    return M.AtlasReady()
  } catch (e) {
    console.error(e)
    return M.Failed({ error: "Sky navigation could not start. Use a WebGL 2 browser and reload." })
  }
}))
const steer = Command.make("Steer", {
  action: Schema.String, round: Schema.optional(Schema.Unknown), point: Schema.optional(Coordinate),
  scale: Schema.optional(Schema.Number),
}, ({ action, round, point, scale }) => Effect.sync(() => {
  if (action === "zoom") zoomAtlas(scale)
  else runAtlas(action, round, point)
  return M.NavDone()
}))

const RevealTitle = Html.ref("reveal-title", "h2")
const SummaryTitle = Html.ref("summary-title", "h1")
const Anchor = Html.ref("round-anchor", "h2")
const fmt = n => n.toLocaleString("en-US")
const zero = n => String(n).padStart(2, "0")
const clock = sec => `${zero(Math.floor(sec / 60))}:${zero(sec % 60)}`
const day = new Date().toISOString().slice(0, 10)
const displayDate = new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" })
  .format(new Date(`${day}T00:00:00Z`)).toUpperCase()
const getRound = m => m.rounds[m.index]
const total = m => m.results.reduce((n, r) => n + r.direction + r.distance, 0)
const elapsed = m => Math.max(0, Math.floor((m.now - m.started) / 1000))
const roundStart = { pin: null, cursor: [0, 0], log: 3, hint: 0 }
const begin = ($, index) => {
  const now = Date.now()
  return $.evolve({ ...roundStart, started: now, now, index, phase: "guessing" })
    .run(steer.make({ action: "round", round: $.model.rounds[index] }), HtmlCommand.focus(Anchor, M.NavDone))
}
const button = (h, label, message, cls = "", attrs = {}) =>
  h.button.class(cls).attrs({ type: "button", ...attrs }).on("click", message).children(label)
const caption = (h, number, title, end) => h.div.class("panel-heading").children(
  h.span.class("index").children(number), h.span.children(title), h.span.class("panel-end").children(end))
const numberPart = (h, label, value) => h.div.class("metric").children(h.span.children(label), h.strong.children(value))

const Game = Html.component({
  name: "AstraGuessr",
  model: Schema.Struct({
    phase: Schema.String, error: Schema.String, atlas: Schema.Boolean,
    rounds: Schema.Array(Schema.Unknown), index: Schema.Number, results: Schema.Array(Schema.Unknown),
    pin: Schema.NullOr(Coordinate), cursor: Coordinate, log: Schema.Number, hint: Schema.Number,
    galactic: Schema.Boolean, started: Schema.Number, now: Schema.Number,
  }),
  message: M,
}).make({
  init: $ => $.set({
    ...roundStart, phase: "loading", error: "", atlas: false, rounds: [], index: 0,
    results: [], galactic: false, started: 0, now: 0,
  }).run(fetchRounds.make()),
  update: {
    Loaded: ($, { rounds }) => $.evolve({ phase: "viewing", rounds: dailyRounds(rounds, day) }).run(bootAtlas.make()),
    Failed: ($, { error }) => $.evolve({ phase: "error", error }),
    AtlasReady: $ => $.evolve({ atlas: true }),
    NavDone: $ => $.model,
    Begin: $ => $.model.atlas ? begin($, 0) : $.model,
    Cursor: ($, { point }) => $.evolve({ cursor: point }),
    Pin: ($, { point }) => $.model.phase === "guessing"
      ? $.evolve({ pin: point, cursor: point }).run(steer.make({ action: "pin", point })) : $.model,
    Distance: ($, { value }) => $.model.phase === "guessing" && Number.isFinite(value)
      ? $.evolve({ log: Math.min(maxLog, Math.max(minLog, value)) }) : $.model,
    Toggle: $ => $.evolve({ galactic: !$.model.galactic }),
    Hint: $ => $.evolve({ hint: Math.min($.model.hint + 1, 2) }),
    Tick: $ => $.evolve({ now: Date.now() }),
    Zoom: ($, { scale }) => $.run(steer.make({ action: "zoom", scale })),
    Nav: ($, { action }) => $.run(steer.make({ action })),
    Submit: $ => {
      const m = $.model
      if (m.phase !== "guessing" || !m.pin) return m
      const round = getRound(m)
      const guessLy = 10 ** m.log
      const result = { ...score(round, m.pin, guessLy), guessLy, pin: m.pin }
      return $.evolve({ phase: "reveal", results: [...m.results, result] })
        .run(steer.make({ action: "reveal", round }), HtmlCommand.focus(RevealTitle, M.NavDone))
    },
    Next: $ => {
      const m = $.model
      if (m.phase !== "reveal") return m
      return m.index === m.rounds.length - 1
        ? $.evolve({ phase: "summary" }).run(HtmlCommand.focus(SummaryTitle, M.NavDone)) : begin($, m.index + 1)
    },
  },
  subscriptions: ({ model }) => [
    Subscription.make("sky-pin", Stream.fromEventListener(atlasEvents, "pin").pipe(Stream.map(e => M.Pin({ point: e.detail })))),
    Subscription.make("sky-cursor", Stream.fromEventListener(atlasEvents, "cursor").pipe(Stream.map(e => M.Cursor({ point: e.detail })))),
    Subscription.make("sky-center", Stream.fromEventListener(atlasEvents, "center").pipe(Stream.map(e => M.Cursor({ point: e.detail })))),
    model.phase === "guessing" && Subscription.make("clock", Stream.tick("1 second").pipe(Stream.map(() => M.Tick()))),
  ],
  view: (h, m) => {
    const round = getRound(m)
    const inFlight = ["guessing", "reveal"].includes(m.phase)
    const reveal = m.phase === "reveal"
    const status = !m.atlas ? "INITIALIZING" : reveal ? "SIGNAL IDENTIFIED" : "SYSTEMS ONLINE"
    const point = m.galactic ? galactic(m.cursor) : m.cursor
    const [coordA, coordB] = m.galactic ? point.map(v => `${v.toFixed(3)}°`) : sexagesimal(point)
    const result = m.results[m.index]
    const logPosition = 100 * (m.log - minLog) / (maxLog - minLog)
    return h.div.class("ship").children(
      h.header.class("masthead").children(
        h.div.class("brand").children(
          h.div.class("insignia").attr("aria-hidden", "true").children("✦"),
          h.div.children(h.div.class("wordmark").children("ASTRA", h.span.children("GUESSR")),
            h.div.class("subbrand").children("DEEP SKY NAVIGATION"))),
        h.div.class("mission-code").children("ASTRA EXPLORATION DIVISION", h.span.children(`DAILY EXPEDITION / ${displayDate}`)),
        h.div.class("telemetry").children(
          numberPart(h, "ROUND", inFlight ? `${zero(m.index + 1)} / 05` : "— / 05"),
          numberPart(h, "SCORE", fmt(total(m))),
          numberPart(h, "ELAPSED", inFlight ? clock(elapsed(m)) : "—:—")),
      ),
      h.main.class(`mission ${inFlight ? "in-flight" : "at-rest"}`).children(
        h.div.class("mission-strip").children(h.div.children(h.span.class("light"), status),
          h.div.children(inFlight ? `OBSERVATION FRAME ${zero(m.index + 1)}  /  DAILY FLIGHT` : "FLIGHT DECK  /  READY ROOM")),
        h.div.class("deck").attrs({ inert: inFlight ? undefined : true, "aria-hidden": inFlight ? undefined : "true" }).children(
          h.section.class("panel viewport").children(
            caption(h, "01", "OBSERVATION VIEWPORT", reveal ? "DECODED" : "LIVE FEED"),
            h.h2.ref(Anchor).class("sr-only").attr("tabindex", -1).children(`Observation frame ${m.index + 1}`),
            h.div.class("frame").children(
              round && inFlight ? h.img.attr("src", `${import.meta.env.BASE_URL}${round.image}`)
                .attr("alt", reveal ? round.name : "Unidentified telescope observation") : null,
              h.div.class("frame-lines").attr("aria-hidden", "true"),
              h.div.class("frame-label").children(h.span.children("●"), " OPTICAL DOWNLINK"),
              h.div.class("instrument").children(round ? `${round.telescope}  /  ${round.instrument}` : "—"),
            ),
            reveal ? h.div.class("reveal").children(
              h.div.class("overline").children("SIGNAL MATCH / VERIFIED TARGET"),
              h.h2.ref(RevealTitle).attr("tabindex", -1).children(round.name),
              h.p.children(round.explanation),
              h.div.class("result-grid").children(
                numberPart(h, "DIRECTION / 5,000", fmt(result.direction)),
                numberPart(h, "DISTANCE / 5,000", fmt(result.distance)),
                numberPart(h, "ACTUAL RANGE", formatDistance(round.distanceLy))),
              h.p.class("fine").children(`${result.within ? "Inside the footprint" : `${result.angle.toFixed(3)}° from center`} · You set ${formatDistance(result.guessLy)} · Uncertainty ±${formatDistance(round.uncertaintyLy)}`),
              h.details.class("credits").children(h.summary.children("Science, filters & image credits"),
                h.p.children(`Filters: ${round.filters.join(" · ")}`),
                h.p.children(`Color: ${round.colors.join(" · ")}`),
                h.p.children(`Pointing: ${round.astrometry}`),
                h.p.children(h.a.attrs({ href: round.distanceSource, target: "_blank", rel: "noreferrer" }).children("Distance citation"), ` · ${round.distanceCitation}`),
                h.p.children(h.a.attrs({ href: round.source, target: "_blank", rel: "noreferrer" }).children("Image source"), ` · ${round.credit} · ${round.license}`)),
            ) : h.div.class("scanner").children(
              h.div.children(h.div.class("overline").children("SPECTRAL INTELLIGENCE"),
                h.p.attr("aria-live", "polite").children(!m.hint ? "Read the light. Dust, diffraction spikes and foreground stars leave clues." :
                  m.hint === 1 ? round?.hint : `${round?.hint} Constellation: ${round?.constellation}.`)),
              button(h, m.hint === 2 ? "SCAN COMPLETE" : `SCAN CLUE ${m.hint + 1}/2`, M.Hint(), "ghost", { disabled: m.hint === 2 ? true : undefined })),
          ),
          h.section.class("panel navigation").children(
            caption(h, "02", "CELESTIAL NAVIGATOR", "DSS2 / HiPS"),
            h.div.class("nav-toolbar").children(
              h.div.class("segmented").children(
                button(h, "ICRS", M.Toggle(), !m.galactic ? "selected" : "", { "aria-pressed": String(!m.galactic), disabled: !m.galactic ? true : undefined }),
                button(h, "GALACTIC", M.Toggle(), m.galactic ? "selected" : "", { "aria-pressed": String(m.galactic), disabled: m.galactic ? true : undefined })),
              h.div.class("coordinates").children(
                numberPart(h, m.galactic ? "LONG" : "RA", coordA),
                numberPart(h, m.galactic ? "LAT" : "DEC", coordB),
                numberPart(h, "IAU REGION", constellation(m.cursor)))),
            h.div.class("atlas-shell").children(
              h.div.class("atlas").attrs({ id: "atlas", tabindex: 0, role: "region", "aria-label": "Sky chart. Arrow keys pan, plus and minus zoom, Enter drops a pin." }),
              h.div.class("reticle").attr("aria-hidden", "true").children(h.i, h.b),
              h.div.class("atlas-controls").children(
                button(h, "+", M.Zoom({ scale: .625 }), "", { "aria-label": "Zoom in" }),
                button(h, "−", M.Zoom({ scale: 1.6 }), "", { "aria-label": "Zoom out" }),
                button(h, "⊙", M.Nav({ action: "reset" }), "", { "aria-label": "Reset entire sky" }))),
            h.div.class("nav-footer").children(
              h.span.class(m.pin ? "pinned" : "").children(m.pin ? `◆ PIN ${sexagesimal(m.pin).join(" / ")}` : "◇ CLICK SKY OR PRESS ENTER TO PIN"),
              reveal ? h.div.class("map-links").children(button(h, "TARGET", M.Nav({ action: "target" })), button(h, "YOUR PIN", M.Nav({ action: "guess" }))) :
                button(h, "FIELD SCALE", M.Nav({ action: "field" }), "", { title: "Zoom to observation field scale without changing the center" })),
          ),
          h.section.class("panel throttle").children(
            caption(h, "03", "WARP RANGE ESTIMATOR", "LOG DISTANCE"),
            h.div.class("warp-body").children(
              h.div.class("range-value").children(h.label.attr("for", "warp").children("ESTIMATED RANGE"),
                h.output.attr("for", "warp").children(formatDistance(10 ** m.log))),
              h.div.class("slider-shell").children(
                h.input.class("warp-input").attrs({
                  id: "warp", type: "range", min: minLog, max: maxLog, step: "any",
                  disabled: reveal ? true : undefined, "aria-valuetext": formatDistance(10 ** m.log),
                  style: `--position:${logPosition}%`,
                }).value(String(m.log)).on("input", ({ value }) => M.Distance({ value: Number(value) })),
                h.div.class("landmarks").children(...landmarks.map(([name, distance], i) =>
                  button(h, name, M.Distance({ value: Math.log10(distance) }), `landmark tick-${i}`, {
                    disabled: reveal ? true : undefined,
                    style: `--tick:${100 * (Math.log10(distance) - minLog) / (maxLog - minLog)}%`,
                    title: formatDistance(distance),
                  })))),
              reveal
                ? button(h, m.index === 4 ? "FLIGHT REPORT ↗" : "NEXT FRAME →", M.Next(), "primary")
                : button(h, "LOCK COORDINATES →", M.Submit(), "primary", { disabled: !m.pin ? true : undefined })),
          ),
        ),
        !inFlight ? h.section.class("briefing").children(
          h.div.class("overline").children(`NAVIGATION TERMINAL  /  ${displayDate}`),
          m.phase === "summary" ?
            h.div.children(
              h.h1.ref(SummaryTitle).attr("tabindex", -1).children("Flight complete."),
              h.div.class("flight-score").children(fmt(total(m)), h.span.children(" / 50,000")),
              h.ol.class("flight-results").children(...m.results.map((r, i) => h.li.children(
                h.span.children(zero(i + 1)), h.strong.children(m.rounds[i].name), h.span.children(fmt(r.direction + r.distance))))),
              h.p.children("A new flight path becomes available at 00:00 UTC."),
            ) : h.div.children(
              h.h1.children("Find your place", h.br, "in the cosmos."),
              h.p.children(m.error || "Five real telescope observations. Pin each one on the sky, then set its distance on the warp dial."),
              button(h, m.atlas ? "BEGIN DAILY FLIGHT →" : "INITIALIZING FLIGHT DECK…", M.Begin(), "primary", { disabled: !m.atlas ? true : undefined }),
              h.div.class("brief-foot").children("05 OBSERVATIONS", "•", "50,000 MAX SCORE", "•", "NEW SET AT 00:00 UTC"),
            ),
        ) : null,
      ),
      h.footer.class("ship-footer").children(h.span.children("✦  ASTRA / BUILT FOR THE CURIOUS"),
        h.span.children("ARROW KEYS: STEER  ·  + / −: ZOOM  ·  ENTER: PIN"),
        h.span.children("NAV DATA: CDS / ALADIN LITE")),
    )
  },
})

Layer.launch(BrowserHost.mount(Game, {}, document.getElementById("app"))).pipe(Effect.runFork)

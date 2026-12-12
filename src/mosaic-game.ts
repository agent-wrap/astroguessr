import { Command, Subscription, UiSchema } from "@effect/ui"
import { Html, HtmlCommand } from "@effect/ui/html"
import { Effect, Option, Result, Schema, Stream } from "effect"
import { loadMosaicBoards, loadMosaicImage, mosaicSearchArea, sampleMosaicRound, scoreMosaic, type MosaicBoard } from "./mosaic.js"
import { mountMosaicViewport } from "./mosaic-viewport.js"
import { musicControl, MusicState } from "./music.js"
import { Difficulty } from "./online.js"

const pointSchema = Schema.Tuple([Schema.Number, Schema.Number])
const cardSchema = Schema.Struct({ id: Schema.String, title: Schema.String, credit: Schema.String, license: Schema.String, source: Schema.String })
const model = Schema.Struct({
  phase: Schema.Literals(["LoadingBoards", "Choose", "LoadingImage", "Search", "Reveal", "BoardsError", "ImageError"]),
  boards: Schema.Array(cardSchema), boardId: Schema.String, request: Schema.Number, seed: Schema.String, index: Schema.Number,
  pin: Schema.Option(pointSchema), view: Schema.Literals(["Clue", "Board"]), expanded: Schema.Boolean, total: Schema.Number,
})
type Model = typeof model.Type
const Motion = Schema.Literals(["zoomIn", "zoomOut", "fit", "center"])
const M = UiSchema.TaggedEnum({
  Boards: { boards: Schema.Array(cardSchema) }, BoardsError: {}, LoadBoards: {},
  Choose: { id: Schema.String }, Image: { id: Schema.String, request: Schema.Number, ready: Schema.Boolean },
  Swap: {}, PreviewSize: {}, Pin: { point: pointSchema }, Motion: { action: Motion }, Lock: {}, Next: {}, Replay: {}, Rechoose: {}, Home: {}, Closed: {}, Done: {},
})
const E = UiSchema.TaggedEnum({ SkySelector: {} })
const BoardFocus = Html.ref("mosaic-board", "canvas")
const ClueFocus = Html.ref("mosaic-clue", "canvas")
const ChooseFocus = Html.ref("mosaic-title", "h1")
const ResultFocus = Html.ref("mosaic-result", "h2")
const events = new EventTarget()
const decodePoint = Schema.decodeUnknownOption(pointSchema)
const fmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 })
const freshSeed = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, "0")).join("")
let boards = new Map<string, MosaicBoard>()
let image: HTMLImageElement | undefined
let camera: ReturnType<typeof mountMosaicViewport> | undefined
let epoch = 0

function releaseBoard() {
  epoch++
  camera?.destroy()
  camera = undefined
  image = undefined
}
const loadBoards = Command.make("LoadMosaicBoards", {}, () => Effect.promise(async () => {
  try {
    const entries = await loadMosaicBoards()
    if (!entries.length) return M.BoardsError()
    boards = new Map(entries.map(board => [board.id, board]))
    return M.Boards({ boards: entries.map(({ id, title, credit, license, source }) => ({ id, title, credit, license, source })) })
  } catch {
    return M.BoardsError()
  }
}))
const loadImage = Command.make("LoadMosaicImage", { args: { id: Schema.String, request: Schema.Number } }, ({ id, request }) => Effect.promise(async () => {
  releaseBoard()
  const token = epoch, board = boards.get(id)
  try {
    if (!board) return M.Image({ id, request, ready: false })
    const decoded = await loadMosaicImage(board)
    if (token === epoch) image = decoded
    return M.Image({ id, request, ready: token === epoch })
  } catch {
    return M.Image({ id, request, ready: false })
  }
}))
const sync = Command.make("RenderMosaic", { args: {
  id: Schema.String, seed: Schema.String, index: Schema.Number, difficulty: Difficulty, reveal: Schema.Boolean, pin: Schema.Option(pointSchema),
} }, ({ id, seed, index, difficulty, reveal, pin }) => Effect.promise(async () => {
  const selected = boards.get(id)
  if (!selected || !image) return M.Done()
  if (!camera) {
    const token = epoch
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    const board = document.getElementById("mosaic-board"), clue = document.getElementById("mosaic-clue")
    if (token !== epoch || !image || !(board instanceof HTMLCanvasElement) || !(clue instanceof HTMLCanvasElement)) return M.Done()
    camera = mountMosaicViewport(board, clue, selected, image, point => events.dispatchEvent(new CustomEvent("pin", { detail: point })))
  }
  const round = sampleMosaicRound(selected, seed, index)
  const guide = difficulty !== "Hardcore" && mosaicSearchArea(round, difficulty, seed) || undefined
  camera.update(round, Option.getOrUndefined(pin), reveal, guide)
  return M.Done()
}))
const motion = Command.make("MosaicMotion", { args: { action: Motion } }, ({ action }) => Effect.sync(() => {
  camera?.[action]()
  return M.Done()
}))
const release = Command.make("ReleaseMosaicBoard", {}, () => Effect.sync(() => {
  releaseBoard()
  return M.Done()
}))
const close = Command.make("CloseMosaicBoard", {}, () => Effect.sync(() => {
  releaseBoard()
  return M.Closed()
}))
const frame = (m: Model, difficulty: typeof Difficulty.Type) => sync.make({
  id: m.boardId, seed: m.seed, index: m.index, difficulty, reveal: m.phase === "Reveal", pin: m.pin,
})
const guidance = {
  Easy: "Tight search area",
  Medium: "Wider search area",
  Hard: "Broad search area",
  Hardcore: "Entire mosaic, no outline",
}
function inactive(value: boolean) {
  if (value) return ""
  return undefined
}
const done = () => M.Done()

export const MosaicGame = Html.component({
  name: "AstraGuessrMosaic", model, message: M, events: E, props: Schema.Struct({ music: MusicState, difficulty: Difficulty }),
}).make({
  init: $ => $.set({
    phase: "LoadingBoards", boards: [], boardId: "", request: 0, seed: "", index: 0, pin: Option.none(),
    view: "Clue", expanded: false, total: 0,
  }).run(loadBoards.make()),
  update: {
    Done: $ => $.model,
    LoadBoards: $ => $.evolve({ phase: "LoadingBoards" }).run(loadBoards.make()),
    Boards: ($, { boards }) => $.evolve({ phase: "Choose", boards }).run(HtmlCommand.focus(ChooseFocus, done)),
    BoardsError: $ => $.evolve({ phase: "BoardsError" }),
    Choose: ($, { id }) => {
      const m = $.model
      if (!m.boards.some(board => board.id === id) || m.phase !== "Choose" && m.phase !== "ImageError") return m
      const request = m.request + 1
      return $.evolve({ phase: "LoadingImage", boardId: id, seed: freshSeed(), request, index: 0, total: 0, pin: Option.none(), view: "Clue", expanded: false })
        .run(loadImage.make({ id, request }))
    },
    Image: ($, { id, request, ready }) => {
      const m = $.model
      if (m.request !== request || m.boardId !== id || m.phase !== "LoadingImage") return m
      if (!ready) return $.evolve({ phase: "ImageError" })
      return $.evolve({ phase: "Search" }).run(frame(m, $.props.difficulty), HtmlCommand.focus(ClueFocus, done))
    },
    Swap: $ => {
      const m = $.model
      if (m.phase !== "Search" && m.phase !== "Reveal") return m
      if (m.view === "Clue") return $.evolve({ view: "Board" }).run(HtmlCommand.focus(BoardFocus, done))
      return $.evolve({ view: "Clue" }).run(HtmlCommand.focus(ClueFocus, done))
    },
    PreviewSize: $ => $.evolve({ expanded: !$.model.expanded }),
    Pin: ($, { point }) => {
      const m = $.model
      if (m.phase !== "Search" || m.view !== "Board") return m
      const pin = Option.some(point)
      return $.evolve({ pin }).run(frame({ ...m, pin }, $.props.difficulty))
    },
    Motion: ($, { action }) => {
      const m = $.model
      if (m.view !== "Board" || m.phase !== "Search" && m.phase !== "Reveal") return m
      return $.run(motion.make({ action }))
    },
    Lock: $ => {
      const m = $.model, board = boards.get(m.boardId)
      if (m.phase !== "Search" || m.view !== "Board" || !board || Option.isNone(m.pin)) return m
      const score = scoreMosaic(sampleMosaicRound(board, m.seed, m.index), m.pin.value)
      const phase = "Reveal"
      return $.evolve({ phase, total: m.total + score.points }).run(frame({ ...m, phase }, $.props.difficulty), HtmlCommand.focus(ResultFocus, done))
    },
    Next: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      const update = { index: m.index + 1, pin: Option.none(), phase: "Search", view: "Clue" } satisfies Partial<Model>
      return $.evolve(update).run(frame({ ...m, ...update }, $.props.difficulty), HtmlCommand.focus(ClueFocus, done))
    },
    Replay: $ => {
      const m = $.model
      if (m.phase !== "Reveal") return m
      const update = { seed: freshSeed(), index: 0, total: 0, pin: Option.none(), phase: "Search", view: "Clue" } satisfies Partial<Model>
      return $.evolve(update).run(frame({ ...m, ...update }, $.props.difficulty), HtmlCommand.focus(ClueFocus, done))
    },
    Rechoose: $ => $.evolve({ phase: "Choose", boardId: "", request: $.model.request + 1 })
      .run(release.make(), HtmlCommand.focus(ChooseFocus, done)),
    Home: $ => $.run(close.make()),
    Closed: $ => $.emit(E.SkySelector()),
  },
  subscriptions: () => [
    Subscription.make("mosaic-pin", Stream.fromEventListener(events, "pin").pipe(
      Stream.filterMap(event => {
        if (event instanceof CustomEvent) return Result.fromOption(decodePoint(event.detail), () => "Invalid board pin")
        return Result.fail("Expected a board pin")
      }),
      Stream.map(point => M.Pin({ point })),
    )),
    Subscription.make("mosaic-swap", Stream.fromEventListener<KeyboardEvent>(window, "keydown").pipe(
      Stream.filter(event => !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === "v"),
      Stream.map(() => M.Swap()),
    )),
  ],
  view: (h, m) => {
    const playing = m.phase === "Search" || m.phase === "Reveal", reveal = m.phase === "Reveal"
    const showingClue = m.view === "Clue"
    const board = m.boards.find(entry => entry.id === m.boardId)
    const fullBoard = boards.get(m.boardId)
    const round = fullBoard && m.seed && sampleMosaicRound(fullBoard, m.seed, m.index)
    const result = reveal && round && Option.isSome(m.pin) && scoreMosaic(round, m.pin.value)
    let heading = "Find the crop"
    if (m.phase === "LoadingBoards") heading = "Loading boards…"
    if (m.phase === "LoadingImage") heading = "Decoding mosaic…"
    if (m.phase === "BoardsError") heading = "Could not load the boards"
    if (m.phase === "ImageError") heading = "Could not load the mosaic"
    const btn = (label: string, message: typeof M.Type, primary = false) =>
      h.button.class("eu-btn").attrs({ type: "button", "data-variant": primary && "primary" || "secondary" }).on("click", message).children(label)
    const icon = (glyph: string, label: string, action: typeof Motion.Type) =>
      h.button.class("eu-btn tool").attrs({ type: "button", "aria-label": label, title: label }).on("click", M.Motion({ action })).children(glyph)
    const credit = (entry: typeof cardSchema.Type) => h.details.class("mosaic-credit").children(
      h.summary.children("Image credits"),
      h.p.children(entry.credit, " · ", entry.license, " ",
        h.a.attrs({ href: entry.source, target: "_blank", rel: "noopener noreferrer" }).children("NASA source ↗")),
    )
    return h.main.class("eu-shell flight mosaic-flight").attrs({
      "data-theme": "modern", "data-fui": "", "data-mosaic-phase": m.phase, "data-mosaic-view": m.view, "data-expanded": String(m.expanded),
      "data-difficulty": h.props.difficulty,
    }).children(
      !playing && h.section.class("mosaic-choose instrument").attr("aria-labelledby", "mosaic-title").children(
        h.span.class("channel").children(`MOSAIC SEARCH · ${h.props.difficulty.toUpperCase()}`),
        h.h1.ref(ChooseFocus).attrs({ id: "mosaic-title", tabindex: "-1" }).children(heading),
        m.phase === "Choose" && h.p.children("Match a close-up crop to a real Roman Space Telescope simulation. Pick a board and play as many crops as you like."),
        m.phase === "Choose" && h.p.class("mosaic-guidance").children(guidance[h.props.difficulty]),
        m.phase === "Choose" && h.div.class("mosaic-options").children(...m.boards.map(entry => h.div.class("mosaic-board-option").children(
          btn(entry.title, M.Choose({ id: entry.id })), credit(entry),
        ))),
        m.phase === "LoadingImage" && h.p.attr("role", "status").children(board?.title),
        m.phase === "LoadingImage" && h.progress.attr("aria-label", "Loading selected mosaic"),
        h.div.class("mosaic-panel-actions").children(
          m.phase === "BoardsError" && btn("Retry boards", M.LoadBoards(), true),
          m.phase === "ImageError" && btn("Retry image", M.Choose({ id: m.boardId }), true),
          (m.phase === "LoadingImage" || m.phase === "ImageError") && btn("Back to boards", M.Rechoose()),
          btn("Back to AstraGuessr", M.Home()),
        ),
      ),
      playing && h.div.class("mosaic-surface mosaic-board").children(
        h.canvas.ref(BoardFocus).attrs({
          id: "mosaic-board", tabindex: showingClue && "-1" || "0", role: "region", "aria-hidden": showingClue && "true" || undefined,
          "aria-label": "Mosaic board. Drag or use arrows to pan. Pinch or use plus and minus to zoom. Tap or click to pin, or press Enter to pin center.",
        }),
      ),
      playing && h.div.class("mosaic-surface mosaic-clue").children(
        h.canvas.ref(ClueFocus).attrs({ id: "mosaic-clue", tabindex: "-1", role: "img",
          "aria-hidden": !showingClue && "true" || undefined, "aria-label": "Close-up crop to find on the board" }),
      ),
      playing && board && h.header.class("mosaic-head").children(
        h.div.class("mosaic-ident instrument").children(h.span.class("channel").children("MOSAIC SEARCH"), h.strong.children(board.title)),
        h.div.class("mosaic-nav").children(musicControl(h, h.props.music, true), btn("Change board", M.Rechoose()),
          btn("Exit", M.Home()).attr("aria-label", "Exit Mosaic")),
      ),
      playing && h.button.class("pip-hit mosaic-pip").attrs({
        type: "button", "aria-label": showingClue && "Show board" || "Show clue",
      }).on("click", M.Swap()).children(h.span.class("pip-corner").attr("aria-hidden", "true"),
        h.span.class("pip-legend").children(h.i.attr("aria-hidden", "true"), showingClue && "Board" || "Clue", h.b.attr("aria-hidden", "true").children("↗"))),
      playing && h.button.class("eu-btn pip-size").attrs({
        type: "button", "aria-label": m.expanded && "Collapse preview" || "Expand preview", "aria-pressed": m.expanded && "true" || "false",
      }).on("click", M.PreviewSize()).children(m.expanded && "⊡" || "⛶"),
      playing && !showingClue && h.div.class("optic-tools instrument mosaic-tools").children(
        icon("−", "Zoom board out", "zoomOut"), icon("+", "Zoom board in", "zoomIn"),
        btn("Fit board", M.Motion({ action: "fit" })),
      ),
      playing && board && h.section.class("mosaic-console instrument").attr("aria-label", "Mosaic controls").children(
        h.div.class("mosaic-meta").children(h.span.class("channel").children(`CROP ${fmt.format(m.index + 1)} · ${h.props.difficulty.toUpperCase()}`),
          m.total > 0 && h.span.children(`${fmt.format(m.total)} total points`)),
        !reveal && h.h2.children(showingClue && "Find this crop" || "Mark the matching spot"),
        !reveal && showingClue && h.p.children("Study the close-up, then open the board to find where it came from."),
        !reveal && !showingClue && h.p.children(guidance[h.props.difficulty], ". Drag to explore and tap or click to pin."),
        !reveal && !showingClue && h.div.class("mosaic-pin").children(
          h.span.attr("role", "status").children(Option.isSome(m.pin) && "Pinned" || "Not pinned"),
          btn("Pin center", M.Motion({ action: "center" })),
        ),
        reveal && result && h.h2.ref(ResultFocus).attrs({ id: "mosaic-result", tabindex: "-1" })
          .children(result.inside && "Inside the crop" || "Crop revealed"),
        reveal && result && h.p.class("mosaic-score").children(`${fmt.format(result.points)} / 5,000 points`),
        reveal && result && h.p.children(`${fmt.format(result.missPixels)} source pixels from the crop center.`),
        reveal && result && !showingClue && h.p.class("mosaic-legend").children(
          h.span.children("◇ Your pin"), h.span.children("□ Actual crop")),
        h.div.class("mosaic-panel-actions").children(
          !reveal && showingClue && btn("Open board", M.Swap(), true),
          !reveal && !showingClue && h.button.class("eu-btn").attrs({
            type: "button", "data-variant": "primary", disabled: inactive(Option.isNone(m.pin)),
          }).on("click", M.Lock()).children("Lock pin"),
          reveal && btn("Next crop", M.Next(), true),
          reveal && btn("New run", M.Replay()),
          credit(board),
        ),
      ),
    )
  },
})

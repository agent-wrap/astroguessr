import type { Html } from "@effect/ui/html"
import { Option, Schema } from "effect"
import { Coordinate } from "./catalog.js"
import { formatSeparation } from "./sky-geometry.js"
import { type JournalEntry, type JournalThumbnail } from "./observation-journal.js"
import { difficultyLabels } from "./sky-difficulty.js"
import { sexagesimal } from "./astro.js"
import type { JournalSkyPreview, JournalSkyPreviews } from "./journal-sky-previews.js"

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const number = new Intl.NumberFormat("en-US")
const base = import.meta.env.BASE_URL

type ThumbnailState<Msg> = {
  readonly failed: readonly string[]
  readonly onError: (src: string) => Msg
}

export function thumbnail<Msg>(h: Html.H<Msg>, source: JournalThumbnail, state: ThumbnailState<Msg>, gallery = false) {
  const frame = h.span.class("journal-thumbnail journal-observation-frame")
  let path = source.src
  if (gallery) path = path.replace(/\.webp$/, "-gallery.webp")
  else if (source.kind === "image") path = path.replace(/\.webp$/, "-960.webp")
  if (state.failed.includes(path)) return frame.children(h.span.class("journal-sky-status").children("No preview"))
  const attrs = {
    src: `${base}${path}`, loading: "lazy", decoding: "async", alt: "",
    fetchpriority: gallery && "low" || undefined,
  }
  if (source.kind === "image") {
    return frame.children(h.img.attrs(attrs).on("error", state.onError(path)))
  }
  const [width, height] = source.imageSize
  const { x, y, width: cropWidth, height: cropHeight } = source.crop
  const style = [
    `width:${width / cropWidth * 100}%`, `height:${height / cropHeight * 100}%`,
    `left:${-x / cropWidth * 100}%`, `top:${-y / cropHeight * 100}%`,
  ].join(";")
  return frame.children(h.span.class("journal-thumbnail crop-thumbnail").attrs({
    "data-crop": source.cropId, style: `aspect-ratio:${cropWidth}/${cropHeight};--crop-fit-width:${cropWidth / cropHeight * 100}%`,
  }).children(h.img.attrs({ ...attrs, style }).on("error", state.onError(path))))
}

export function journalCard<Msg>(h: Html.H<Msg>, entry: JournalEntry, lightYears: (ly: number) => string, open: Msg, thumbnails: ThumbnailState<Msg>) {
  let rangeMiss = "Exact distance match"
  if (entry.version === 1 && entry.distanceErrorLy > 0) rangeMiss = `${lightYears(entry.distanceErrorLy)} farther`
  if (entry.version === 1 && entry.distanceErrorLy < 0) rangeMiss = `${lightYears(-entry.distanceErrorLy)} nearer`
  const maximum = entry.version === 1 && "10,000" || "5,000"
  const sky = (guess: boolean) => h.span.class("journal-sky-preview").attr(guess && "data-guess" || "data-target", "").children(
    h.img.attrs({ alt: "", hidden: "", decoding: "async" }),
    h.span.class("journal-sky-status").children("Sky preview"),
  )
  const [guessRa, guessDec] = sexagesimal(entry.guess.point)
  const [targetRa, targetDec] = sexagesimal(entry.target.point)
  return h.li.key(entry.attemptId).class("journal-entry").children(
    h.button.class("journal-attempt").attrs({ type: "button", "data-attempt-id": entry.attemptId,
      "aria-label": `Review ${entry.observation.name}, ${date.format(new Date(entry.revealedAt))}, ${number.format(entry.totalScore)} of ${maximum} points`,
    }).on("click", open).children(
      h.span.class("journal-card-title").children(
        h.span.class("channel").children(entry.telescope, entry.thumbnail.kind === "mosaic-crop" && " · CROP"),
        h.strong.children(entry.observation.name),
        h.span.class("journal-meta").children(
          h.time.attr("datetime", entry.revealedAt).children(date.format(new Date(entry.revealedAt))),
          " · ", difficultyLabels[entry.difficulty],
        ),
      ),
      h.span.class("journal-triptych").attrs({ "data-guess-point": JSON.stringify(entry.guess.point),
        "data-target-point": JSON.stringify(entry.target.point) }).children(
        h.span.children(h.span.class("journal-feed").children("Observation"), thumbnail(h, entry.thumbnail, thumbnails)),
        h.span.children(h.span.class("journal-feed").children("Your guess"), sky(true)),
        h.span.children(h.span.class("journal-feed").children("Target"), sky(false)),
      ),
      h.span.class("journal-metrics").children(
        h.span.children(h.small.children("Sky miss"), h.strong.children(formatSeparation(entry.angleDeg))),
        h.span.children(h.small.children(`Score / ${maximum}`), h.strong.children(number.format(entry.totalScore), " pts")),
        h.span.class("journal-open").attr("aria-hidden", "true").children("↗"),
      ),
    ),
    entry.version === 1 && h.details.class("journal-distance").children(
      h.summary.children("Distance details"),
      h.div.children(h.p.children(h.strong.children(rangeMiss)),
        h.p.children("Guess: ", guessRa, " / ", guessDec, " · ", lightYears(entry.guess.distanceLy)),
        h.p.children("Target: ", targetRa, " / ", targetDec, " · ", lightYears(entry.target.distanceLy)),
        h.p.children(`Sky ${number.format(entry.score.direction)} pts · Range ${number.format(entry.score.distance)} pts`)),
    ),
  )
}

const decodePoint = Schema.decodeUnknownOption(Schema.fromJsonString(Coordinate))

export function bindJournalPreviews(root: HTMLElement, service: JournalSkyPreviews["Service"]) {
  const rows = new Map<HTMLElement, { controller: AbortController; urls: string[]; started: boolean }>()
  const selector = ".journal-triptych"
  function forget(element: HTMLElement) {
    const row = rows.get(element)
    row?.controller.abort()
    if (row) for (const url of row.urls) URL.revokeObjectURL(url)
    rows.delete(element)
    observer.unobserve(element)
  }
  async function show(element: HTMLElement, result: JournalSkyPreview, row: NonNullable<ReturnType<typeof rows.get>>) {
    const image = element.querySelector("img"), status = element.querySelector(".journal-sky-status")
    if (row.controller.signal.aborted || !(image instanceof HTMLImageElement) || !status) return
    if (result.kind === "image") {
      const url = URL.createObjectURL(result.blob)
      row.urls.push(url)
      image.src = url
      try {
        await image.decode()
        if (row.controller.signal.aborted) return
        image.hidden = false
        element.dataset["previewState"] = "ready"
        return
      } catch {
        URL.revokeObjectURL(url)
        image.removeAttribute("src")
      }
    }
    if (row.controller.signal.aborted) return
    element.dataset["previewState"] = "unavailable"
    status.textContent = "Preview unavailable"
  }
  async function load(element: HTMLElement, row: NonNullable<ReturnType<typeof rows.get>>) {
    const guess = decodePoint(element.dataset["guessPoint"]), target = decodePoint(element.dataset["targetPoint"])
    const guessCell = element.querySelector("[data-guess]"), targetCell = element.querySelector("[data-target]")
    if (!(guessCell instanceof HTMLElement) || !(targetCell instanceof HTMLElement)) return
    let pair: Awaited<ReturnType<typeof service.loadPair>> | undefined
    if (Option.isSome(guess) && Option.isSome(target)) {
      try {
        pair = await service.loadPair({ guess: guess.value, target: target.value }, row.controller.signal)
      } catch {
        // A missing preview must not block access to the saved attempt.
      }
    }
    await Promise.all([
      show(guessCell, pair?.guess ?? { kind: "unavailable" }, row),
      show(targetCell, pair?.target ?? { kind: "unavailable" }, row),
    ])
  }
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!isIntersecting || !(target instanceof HTMLElement)) continue
      const row = rows.get(target)
      if (!row || row.started) continue
      row.started = true
      observer.unobserve(target)
      load(target, row).catch(() => {
        if (!row.controller.signal.aborted) forget(target)
      })
    }
  })
  const tree = new MutationObserver(records => {
    for (const record of records) {
      for (const removed of record.removedNodes) {
        if (!(removed instanceof HTMLElement)) continue
        if (removed.matches(selector) && !root.contains(removed)) forget(removed)
        for (const child of removed.querySelectorAll(selector)) {
          if (child instanceof HTMLElement && !root.contains(child)) forget(child)
        }
      }
      for (const added of record.addedNodes) {
        if (!(added instanceof HTMLElement)) continue
        if (added.matches(selector)) watch(added)
        for (const child of added.querySelectorAll(selector)) if (child instanceof HTMLElement) watch(child)
      }
    }
  })
  function watch(element: HTMLElement) {
    if (rows.has(element) || !root.contains(element)) return
    rows.set(element, { controller: new AbortController(), urls: [], started: false })
    observer.observe(element)
  }
  tree.observe(root, { childList: true, subtree: true })
  return () => {
    tree.disconnect()
    for (const element of rows.keys()) forget(element)
    observer.disconnect()
  }
}

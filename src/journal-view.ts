import type { Html } from "@effect/ui/html"
import { formatSeparation } from "./sky-geometry.js"
import { type JournalEntry, type JournalThumbnail } from "./observation-journal.js"
import { difficultyLabels } from "./sky-difficulty.js"

const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" })
const number = new Intl.NumberFormat("en-US")
const base = import.meta.env.BASE_URL

function thumbnail<Msg>(h: Html.H<Msg>, source: JournalThumbnail) {
  if (source.kind === "image") {
    return h.div.class("journal-thumbnail").children(h.img.attrs({
      src: `${base}${source.src.replace(".webp", "-960.webp")}`,
      loading: "lazy", decoding: "async", alt: "",
    }))
  }
  const [width, height] = source.imageSize
  const { x, y, width: cropWidth, height: cropHeight } = source.crop
  const style = [
    `width:${width / cropWidth * 100}%`, `height:${height / cropHeight * 100}%`,
    `left:${-x / cropWidth * 100}%`, `top:${-y / cropHeight * 100}%`,
  ].join(";")
  return h.div.class("journal-thumbnail crop-thumbnail").attrs({
    "data-crop": source.cropId, style: `aspect-ratio:${cropWidth}/${cropHeight}`,
  }).children(h.img.attrs({ src: `${base}${source.src}`, style, loading: "lazy", decoding: "async", alt: "" }))
}

export function journalCard<Msg>(h: Html.H<Msg>, entry: JournalEntry, lightYears: (ly: number) => string) {
  let rangeMiss = "Exact distance match"
  if (entry.distanceErrorLy > 0) rangeMiss = `${lightYears(entry.distanceErrorLy)} farther`
  if (entry.distanceErrorLy < 0) rangeMiss = `${lightYears(-entry.distanceErrorLy)} nearer`
  return h.li.key(entry.attemptId).class("journal-entry instrument").children(
    h.div.class("journal-card-top").children(
      thumbnail(h, entry.thumbnail),
      h.div.class("journal-card-title").children(
        h.span.class("channel").children(entry.telescope, entry.thumbnail.kind === "mosaic-crop" && " · CROP"),
        h.h3.children(entry.observation.name),
        h.p.class("journal-meta").children(
          h.time.attr("datetime", entry.revealedAt).children(date.format(new Date(entry.revealedAt))),
          " · ", difficultyLabels[entry.difficulty],
        ),
      ),
    ),
    h.dl.class("journal-metrics").children(
      h.div.children(h.dt.children("Sky miss"), h.dd.children(formatSeparation(entry.angleDeg))),
      h.div.children(h.dt.children("Score"), h.dd.children(number.format(entry.totalScore), " pts")),
    ),
    h.details.class("journal-distance").children(
      h.summary.children("Distance error"),
      h.p.children(h.strong.children(rangeMiss)),
      h.p.children("Guess: ", lightYears(entry.guess.distanceLy)),
      h.p.children("Target: ", lightYears(entry.target.distanceLy)),
      h.p.children(`Sky ${number.format(entry.score.direction)} pts · Range ${number.format(entry.score.distance)} pts`),
    ),
  )
}

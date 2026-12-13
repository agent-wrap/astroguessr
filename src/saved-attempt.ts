import { Result } from "effect"
import { separation } from "./astro.js"
import type { Observation } from "./catalog.js"
import type { FlightRound } from "./flight.js"
import { mosaicSkyObservation } from "./mosaic-sky.js"
import type { MosaicBoard, MosaicRound } from "./mosaic.js"
import type { JournalEntry, JournalThumbnail } from "./observation-journal.js"

export type SavedAttemptUnavailableReason =
  | "observation-missing"
  | "mosaic-missing"
  | "clue-changed"
  | "target-changed"
  | "astrometry-unavailable"

export type SavedAttemptReview =
  | Readonly<{ status: "ready"; entry: JournalEntry; round: FlightRound; clue: JournalThumbnail }>
  | Readonly<{ status: "unavailable"; entry: JournalEntry; reason: SavedAttemptUnavailableReason }>

function restoreCrop(clue: Extract<JournalThumbnail, { kind: "mosaic-crop" }>, board: MosaicBoard): MosaicRound | undefined {
  const [rasterWidth, rasterHeight] = clue.imageSize
  const { x, y, width, height } = clue.crop
  if (clue.src !== board.imagePath || rasterWidth !== board.width || rasterHeight !== board.height ||
    ![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
    x + width > rasterWidth || y + height > rasterHeight) return undefined
  return {
    id: clue.cropId,
    boardId: board.id,
    crop: clue.crop,
    imageSize: clue.imageSize,
    bounds: { x: x / rasterWidth, y: y / rasterHeight, width: width / rasterWidth, height: height / rasterHeight },
    center: [(x + width / 2) / rasterWidth, (y + height / 2) / rasterHeight],
  }
}

export function reconstructSavedAttempt(
  entry: JournalEntry,
  catalog: readonly Observation[],
  boards: readonly MosaicBoard[],
): SavedAttemptReview {
  const clue = entry.thumbnail
  const unavailable = (reason: SavedAttemptUnavailableReason): SavedAttemptReview => ({ status: "unavailable", entry, reason })
  const ready = (round: FlightRound): SavedAttemptReview => {
    // Allow negligible WCS rounding, but never attach a footprint for a different pointing to the saved pin.
    if (!(separation(round.observation.center, entry.target.point) <= 1e-7)) return unavailable("target-changed")
    return { status: "ready", entry, round, clue }
  }
  switch (clue.kind) {
    case "image": {
      const original = catalog.find(observation => observation.id === entry.observation.id)
      if (!original) return unavailable("observation-missing")
      if (original.image !== clue.src || original.telescope !== entry.telescope) return unavailable("clue-changed")
      return ready({
        kind: "catalog", source: entry.telescope,
        observation: { ...original, name: entry.observation.name },
      })
    }
    case "mosaic-crop": {
      if (entry.telescope !== "Roman") return unavailable("clue-changed")
      const board = boards.find(candidate => candidate.id === clue.boardId)
      if (!board) return unavailable("mosaic-missing")
      const crop = restoreCrop(clue, board)
      if (!crop) return unavailable("clue-changed")
      const original = mosaicSkyObservation(board, crop)
      if (Result.isFailure(original)) return unavailable("astrometry-unavailable")
      return ready({
        kind: "mosaic", source: "Roman", board, crop,
        observation: { ...original.success, ...entry.observation },
      })
    }
  }
}

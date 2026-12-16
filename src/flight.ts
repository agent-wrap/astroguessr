import { Result, Schema } from "effect"
import type { Observation } from "./catalog.js"
import { eligibleClues } from "./clue-eligibility.js"
import { sampleMosaicRound, type MosaicBoard, type MosaicRound } from "./mosaic.js"
import { mosaicSkyObservation } from "./mosaic-sky.js"
import { difficultyLabels, type Difficulty } from "./sky-difficulty.js"

export const TelescopeSource = Schema.Literals(["Hubble", "Webb", "Roman", "Spitzer", "Euclid"])
export type TelescopeSource = typeof TelescopeSource.Type
export const telescopeSources = TelescopeSource.literals
export const TelescopeSources = Schema.Array(TelescopeSource).check(
  Schema.isMinLength(1), Schema.isMaxLength(telescopeSources.length), Schema.isUnique(),
)
export type TelescopeSources = typeof TelescopeSources.Type
export const FlightSeed = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._:-]{1,64}$/))
export const FlightVersion = Schema.Literals([1, 2, 3])
export const currentFlightVersion = 3
export const normalizeSources = (sources: TelescopeSources): TelescopeSources =>
  telescopeSources.filter(source => sources.includes(source))
export const listSources = (catalog: readonly Observation[], boards: readonly MosaicBoard[]): TelescopeSources =>
  telescopeSources.filter(source => (source === "Roman" && boards.length > 0) ||
    catalog.some(observation => observation.telescope === source))

export function emptySourceNotice(sources: TelescopeSources, eligible: TelescopeSources, difficulty: Difficulty) {
  const empty = sources.filter(source => !eligible.includes(source))
  if (!empty.length) return ""
  return `No ${difficultyLabels[difficulty]} clues from ${empty.join(", ")}. Change the difficulty or telescope selection.`
}

export type FlightRound =
  | { readonly kind: "catalog"; readonly source: TelescopeSource; readonly observation: Observation }
  | { readonly kind: "mosaic"; readonly source: "Roman"; readonly observation: Observation; readonly board: MosaicBoard; readonly crop: MosaicRound }

function shuffled<T>(items: readonly T[], key: string) {
  let state = 2166136261
  for (let i = 0; i < key.length; i++) state = Math.imul(state ^ key.charCodeAt(i), 16777619)
  const list = [...items]
  for (let i = list.length - 1; i > 0; i--) {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ state >>> 15, state | 1)
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61)
    const j = Math.floor((((mixed ^ mixed >>> 14) >>> 0) / 4294967296) * (i + 1))
    const a = list[i], b = list[j]
    if (a !== undefined && b !== undefined) [list[i], list[j]] = [b, a]
  }
  return list
}

function cycleItem<T>(items: readonly T[], seed: string, index: number) {
  const cycle = Math.floor(index / items.length)
  const position = index % items.length
  let shuffleCycle = cycle
  if (items.length === 2) shuffleCycle = 0
  const list = shuffled(items, JSON.stringify([seed, shuffleCycle]))
  // Swapping the first two positions leaves the prior cycle's last item unchanged.
  if (items.length > 2 && cycle > 0 && position < 2 &&
    list[0] === shuffled(items, JSON.stringify([seed, cycle - 1])).at(-1)) {
    const [first, second] = list
    if (first !== undefined && second !== undefined) [list[0], list[1]] = [second, first]
  }
  const value = list[position]
  if (value === undefined) return Result.fail(new Error("Selected telescope has no playable observations."))
  return Result.succeed(value)
}

function ordered<T extends { readonly id: string }>(items: readonly T[]) {
  return [...items].sort((a, b) => {
    if (a.id < b.id) return -1
    if (a.id > b.id) return 1
    return 0
  })
}

export function createFlight(
  catalog: readonly Observation[], boards: readonly MosaicBoard[], seed: string, sources: TelescopeSources, difficulty?: Difficulty,
) {
  const decodedSources = Schema.decodeUnknownResult(TelescopeSources)(sources)
  if (Result.isFailure(decodedSources)) return Result.fail(decodedSources.failure)
  const decodedSeed = Schema.decodeUnknownResult(FlightSeed)(seed)
  if (Result.isFailure(decodedSeed)) return Result.fail(decodedSeed.failure)
  const selected = normalizeSources(decodedSources.success)
  const available = listSources(catalog, boards)
  if (!selected.every(source => available.includes(source))) return Result.fail(new Error("A selected telescope is unavailable."))
  const pool = eligibleClues(catalog, boards, difficulty)
  if (difficulty) {
    const notice = emptySourceNotice(selected, listSources(pool.catalog, pool.boards), difficulty)
    if (notice) return Result.fail(new Error(notice))
  }
  const order = shuffled(selected, JSON.stringify([seed, "sources"]))
  const catalogBySource = new Map(telescopeSources.map(source =>
    [source, ordered(pool.catalog.filter(observation => observation.telescope === source))]))
  const roman = shuffled(ordered(pool.boards), JSON.stringify([seed, "boards"]))
  return Result.succeed({
    round(index: number): Result.Result<FlightRound, Error> {
      if (!Number.isSafeInteger(index) || index < 0) return Result.fail(new RangeError("Invalid flight round index."))
      const source = order[index % order.length]
      if (!source) return Result.fail(new Error("No telescope is selected."))
      const images = catalogBySource.get(source) ?? []
      const occurrence = Math.floor(index / order.length)
      if (source === "Roman" && roman.length > 0) {
        if (images.length > 0 && occurrence % 4 === 3) {
          return Result.map(cycleItem(images, `${seed}:Roman`, Math.floor(occurrence / 4)), observation =>
            ({ kind: "catalog", source, observation }))
        }
        let cropIndex = occurrence
        if (images.length > 0) cropIndex -= Math.floor(occurrence / 4)
        const board = roman[cropIndex % roman.length]
        if (!board) return Result.fail(new Error("No Roman mosaic is available."))
        const crop = sampleMosaicRound(board, seed, Math.floor(cropIndex / roman.length))
        return Result.flatMap(crop, sample => Result.map(mosaicSkyObservation(board, sample), observation =>
          ({ kind: "mosaic", source, board, crop: sample, observation: { ...observation, id: `roman:${seed}:${index}:${sample.id}` } })))
      }
      return Result.map(cycleItem(images, `${seed}:${source}`, occurrence), observation => ({ kind: "catalog", source, observation }))
    },
  })
}

export function createVersionedFlight(catalog: readonly Observation[], boards: readonly MosaicBoard[], seed: string,
  sources: TelescopeSources, version: typeof FlightVersion.Type, difficulty: Difficulty) {
  const observations = version < 3 && catalog.filter(observation => !observation.apod) || catalog
  return createFlight(observations, boards, seed, sources, version > 1 && difficulty || undefined)
}

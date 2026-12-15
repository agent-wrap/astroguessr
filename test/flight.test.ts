import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { decodeCatalog } from "../src/catalog.js"
import { eligibleClues } from "../src/clue-eligibility.js"
import { createFlight, listSources, type TelescopeSource } from "../src/flight.js"
import { decodeMosaicBoards, type MosaicRound } from "../src/mosaic.js"
import { difficulties, difficultyLabels } from "../src/sky-difficulty.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"

const catalog = expectSuccess(decodeCatalog(JSON.parse(await readFile(new URL("../public/rounds.json", import.meta.url), "utf8"))))
const boards = expectSuccess(decodeMosaicBoards(JSON.parse(await readFile(new URL("../public/mosaics/boards.json", import.meta.url), "utf8"))))
const fullCatalog = expectSuccess(mergeSupplementalCatalog(
  JSON.parse(await readFile(new URL("../public/supplemental-rounds.json", import.meta.url), "utf8")), catalog))
const referenceWindow = { x: 6165, y: 2375, width: 1668, height: 1251 }

function insideWindow(crop: MosaicRound["crop"], window: typeof referenceWindow) {
  return crop.x >= window.x && crop.y >= window.y &&
    crop.x + crop.width <= window.x + window.width && crop.y + crop.height <= window.y + window.height
}

await test("invalid flight options and indexes return actionable validation failures", () => {
  expectFailure(createFlight(catalog, boards, "invalid seed", ["Hubble"]), /matching the RegExp/)
  expectFailure(createFlight(catalog, boards, "flight", []), /length/)
  expectFailure(createFlight(catalog, boards, "flight", ["Euclid"]), /selected telescope is unavailable/)
  const flight = expectSuccess(createFlight(catalog, boards, "flight", ["Hubble"]))
  for (const index of [-1, NaN, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    expectFailure(flight.round(index), /Invalid flight round index/)
  }
})

await test("seeded telescope histories are order-independent and retain both Roman originals and new crops", () => {
  const available = listSources(catalog, boards)
  assert.deepEqual(available.slice(0, 3), ["Hubble", "Webb", "Roman"])
  const fixture = catalog[0]
  assert.ok(fixture)
  const added = [{ ...fixture, id: "pilot-spitzer", telescope: "Spitzer" }, { ...fixture, id: "pilot-euclid", telescope: "Euclid" }]
  assert.deepEqual(listSources([...catalog, ...added], boards), ["Hubble", "Webb", "Roman", "Spitzer", "Euclid"])
  const expanded = expectSuccess(createFlight([...catalog, ...added], boards, "pilot", ["Spitzer", "Euclid"]))
  assert.deepEqual(new Set([expectSuccess(expanded.round(0)).source, expectSuccess(expanded.round(1)).source]), new Set(["Spitzer", "Euclid"]))
  const originals = catalog.filter(obs => obs.telescope === "Roman").map(obs => obs.id)
  assert.ok(originals.length > 0)
  for (let trial = 0; trial < 40; trial++) {
    const seed = `history-${trial}`
    for (const source of available) {
      const selected = expectSuccess(createFlight(catalog, boards, seed, [source]))
      const expected = catalog.filter(obs => obs.telescope === source).map(obs => obs.id).sort()
      let previous: string | undefined
      for (let cycle = 0; cycle < 4; cycle++) {
        const start = cycle * expected.length
        const ids = expected.map((_, position) => {
          let index = start + position
          if (source === "Roman") index = index * 4 + 3
          const round = expectSuccess(selected.round(index))
          assert.equal(round.kind, "catalog")
          const id = round.observation.id
          if (expected.length > 1) assert.notEqual(id, previous)
          previous = id
          return id
        })
        assert.deepEqual(ids.sort(), expected)
      }
    }
    const base = expectSuccess(createFlight(catalog, boards, seed, ["Roman", "Webb", "Hubble"]))
    const reordered = expectSuccess(createFlight([...catalog].reverse(), [...boards].reverse(), seed, ["Hubble", "Webb", "Roman"]))
    const rounds = Array.from({ length: 90 }, (_, i) => {
      const round = expectSuccess(base.round(i))
      assert.deepEqual(round, expectSuccess(reordered.round(i)))
      return round
    })
    const crops = rounds.filter(round => round.kind === "mosaic")
    assert.ok(crops.length > 20)
    assert.equal(new Set(crops.map(round => round.crop.id)).size, crops.length)
    assert.ok(rounds.some(round => round.kind === "catalog" && round.source === "Roman"))
    assert.equal(expectSuccess(base.round(1_000_000)).observation.id, expectSuccess(reordered.round(1_000_000)).observation.id)
  }
})

await test("all five difficulties gate the reference star field but retain landmark clues and source choices", () => {
  const selected = listSources(fullCatalog, boards)
  assert.deepEqual(selected, ["Hubble", "Webb", "Roman", "Spitzer", "Euclid"])
  const seed = "landmark-screening"
  const legacyRoman = expectSuccess(createFlight(fullCatalog, boards, seed, ["Roman"]))
  const legacyEuclid = expectSuccess(createFlight(fullCatalog, boards, seed, ["Euclid"]))
  for (const difficulty of difficulties) {
    const label = difficultyLabels[difficulty]
    const restricted = label === "Easy" || label === "Medium"
    const mixed = expectSuccess(createFlight(fullCatalog, boards, seed, selected, difficulty))
    const firstSources: TelescopeSource[] = selected.map((_, i) => expectSuccess(mixed.round(i)).source)
    assert.deepEqual(new Set(firstSources), new Set(selected))
    const roman = expectSuccess(createFlight(fullCatalog, boards, seed, ["Roman"], difficulty))
    const euclid = expectSuccess(createFlight(fullCatalog, boards, seed, ["Euclid"], difficulty))
    const fixedIds = new Set(Array.from({ length: 4 }, (_, i) => {
      const round = expectSuccess(euclid.round(i))
      assert.equal(round.source, "Euclid")
      if (!restricted) assert.deepEqual(round, expectSuccess(legacyEuclid.round(i)))
      return round.observation.id
    }))
    assert.equal(fixedIds.has("euclid-ic342"), !restricted, label)
    assert.ok(fixedIds.has("euclid-ngc6744"), label)
    let referencePlays = false
    let hasRomanLandmark = false
    const matchedWindows = new Map<string, Set<string>>()
    for (let i = 0; i < 235; i++) {
      const round = expectSuccess(roman.round(i))
      assert.equal(round.source, "Roman")
      if (!restricted) assert.deepEqual(round, expectSuccess(legacyRoman.round(i)))
      if (round.kind === "catalog") {
        if (round.observation.id === "d2904d391167") hasRomanLandmark = true
        continue
      }
      if (round.board.id === "galactic-center" && insideWindow(round.crop.crop, referenceWindow)) referencePlays = true
      const matched = matchedWindows.get(round.board.id) ?? new Set<string>()
      for (const [x, y, width, height] of round.board.crops) {
        if (insideWindow(round.crop.crop, { x, y, width, height })) matched.add([x, y, width, height].join(":"))
      }
      matchedWindows.set(round.board.id, matched)
    }
    assert.equal(referencePlays, !restricted, label)
    assert.ok(hasRomanLandmark, label)
    if (restricted) {
      assert.equal(matchedWindows.get("galactic-center")?.size, 17)
      assert.equal(matchedWindows.get("large-magellanic-cloud")?.size, 12)
    }
  }
})

await test("empty eligible source pools do not silently change the source list or difficulty", () => {
  const onlyFaintEuclid = fullCatalog.filter(round => round.id !== "euclid-ngc6744")
  expectFailure(createFlight(onlyFaintEuclid, boards, "empty", ["Euclid"], "Guided"), /No Easy clues from Euclid/)
  expectFailure(createFlight(onlyFaintEuclid, boards, "empty", ["Roman", "Euclid"], "Easy"), /No Medium clues from Euclid/)
  const hard = expectSuccess(createFlight(onlyFaintEuclid, boards, "empty", ["Euclid"], "Medium"))
  assert.equal(expectSuccess(hard.round(0)).observation.id, "euclid-ic342")
  const roman = boards.find(board => board.id === "galactic-center")
  assert.ok(roman)
  const crop = roman.crops.find(([x, y, width, height]) =>
    x === referenceWindow.x && y === referenceWindow.y && width === referenceWindow.width && height === referenceWindow.height)
  assert.ok(crop)
  const referenceBoard = { ...roman, crops: [crop] }
  assert.deepEqual(eligibleClues([], [referenceBoard], "Guided").boards, [])
  expectFailure(createFlight([], [referenceBoard], "empty", ["Roman"], "Guided"), /No Easy clues from Roman/)
  assert.equal(expectSuccess(expectSuccess(createFlight([], [referenceBoard], "empty", ["Roman"], "Medium")).round(0)).kind, "mosaic")
})

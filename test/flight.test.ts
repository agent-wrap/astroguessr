import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { decodeCatalog } from "../src/catalog.js"
import { createFlight, listSources } from "../src/flight.js"
import { decodeMosaicBoards } from "../src/mosaic.js"

const catalog = expectSuccess(decodeCatalog(JSON.parse(await readFile(new URL("../public/rounds.json", import.meta.url), "utf8"))))
const boards = expectSuccess(decodeMosaicBoards(JSON.parse(await readFile(new URL("../public/mosaics/boards.json", import.meta.url), "utf8"))))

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

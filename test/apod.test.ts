import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Schema } from "effect"
import { mergeApodCatalog } from "../src/apod-catalog.js"
import { separation } from "../src/astro.js"
import { Coordinate, decodeCatalog } from "../src/catalog.js"
import { createFlight, createVersionedFlight } from "../src/flight.js"
import { createGallery, loadGalleryRegistration } from "../src/gallery-data.js"
import { decodeMosaicBoards } from "../src/mosaic.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"
import { projectObservationUv } from "../src/observation-registration.js"
import { difficulties } from "../src/sky-difficulty.js"
import { expectFailure, expectSuccess } from "./result.js"

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
}
const base = expectSuccess(decodeCatalog(await json("../public/rounds.json")))
const legacy = expectSuccess(mergeSupplementalCatalog(await json("../public/supplemental-rounds.json"), base))
const input = await json("../public/apod-rounds.json")
const catalog = expectSuccess(mergeApodCatalog(input, legacy))
const boards = expectSuccess(decodeMosaicBoards(await json("../public/mosaics/boards.json")))

await test("new Hubble and Webb pools admit APOD at all difficulties without changing v1 or v2", () => {
  for (const source of ["Hubble", "Webb"] satisfies ["Hubble", "Webb"]) {
    for (const difficulty of difficulties) {
      const v1 = expectSuccess(createVersionedFlight(catalog, boards, "flight", [source], 1, difficulty))
      const v2 = expectSuccess(createVersionedFlight(catalog, boards, "flight", [source], 2, difficulty))
      const v3 = expectSuccess(createVersionedFlight(catalog, boards, "flight", [source], 3, difficulty))
      const original = expectSuccess(createFlight(legacy, boards, "flight", [source]))
      const screened = expectSuccess(createFlight(legacy, boards, "flight", [source], difficulty))
      for (let i = 0; i < 12; i++) {
        assert.deepEqual(v1.round(i), original.round(i))
        assert.deepEqual(v2.round(i), screened.round(i))
      }
      const rounds = Array.from({ length: 5 }, (_, i) => expectSuccess(v3.round(i)))
      assert.ok(rounds.some(round => round.observation.apod))
      assert.ok(rounds.every(round => round.source === source))
    }
  }
})

await test("APOD entries preserve canonical provenance and registered Gallery share IDs", async () => {
  const Samples = Schema.Record(Schema.String, Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite])))
  const samples = Schema.decodeUnknownSync(Samples)(await json("./fixtures/apod-registration.json"))
  const gallery = createGallery(catalog, boards)
  const featured = catalog.filter(row => row.apod)
  assert.equal(featured.length, 2)
  expectFailure(mergeApodCatalog(featured, catalog), /APOD catalog/)
  for (const row of featured) {
    assert.ok(row.apod)
    assert.ok(row.apod.url.startsWith("https://science.nasa.gov/image-article/apod-"))
    assert.notEqual(row.apod.url, row.source)
    const item = gallery.select(`catalog:${row.id}`)
    const points = samples[row.id]
    assert.ok(item && points && points.length === 9)
    const reg = await loadGalleryRegistration(item)
    assert.equal(reg.status, "verified")
    if (reg.status !== "verified") continue
    for (const [u, v, ra, dec] of points) {
      const point = projectObservationUv(reg.transform, u, v)
      assert.ok(point)
      const expected: typeof Coordinate.Type = [ra, dec]
      assert.ok(separation(point, expected) * 3600 < .01)
    }
  }
})

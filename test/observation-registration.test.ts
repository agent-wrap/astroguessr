import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Schema } from "effect"
import { separation } from "../src/astro.js"
import { decodeCatalog, type Point } from "../src/catalog.js"
import { TelescopeSource, type FlightRound } from "../src/flight.js"
import { decodeMosaicBoards, sampleMosaicRound, type MosaicBoard, type MosaicRound } from "../src/mosaic.js"
import { mosaicSkyObservation } from "../src/mosaic-sky.js"
import { imageRegistrations } from "../src/observation-registration-data.js"
import { projectObservationUv, revealObservationRegistration, type UvToIcrs } from "../src/observation-registration.js"
import { expectSuccess } from "./result.js"

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
const original = expectSuccess(decodeCatalog(await readJson("../public/rounds.json")))
const supplemental = Schema.decodeUnknownSync(Schema.Array(Schema.Unknown))(await readJson("../public/supplemental-rounds.json"))
const catalog = expectSuccess(decodeCatalog([...original, ...supplemental]))
const boards = expectSuccess(decodeMosaicBoards(await readJson("../public/mosaics/boards.json")))
const Samples = Schema.Array(Schema.Tuple([Schema.Number, Schema.Number, Schema.Number, Schema.Number]))
const fixtures = Schema.decodeUnknownSync(Schema.Struct({
  images: Schema.Record(Schema.String, Samples),
  mosaics: Schema.Record(Schema.String, Schema.Struct({
    crop: Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.Int]),
    samples: Samples,
  })),
}))(await readJson("./fixtures/observation-registration.json"))
const corners: readonly Point[] = [[0, 0], [1, 0], [1, 1], [0, 1]]

function catalogRound(id: string): FlightRound {
  const observation = catalog.find(row => row.id === id)
  assert.ok(observation, id)
  return { kind: "catalog", observation, source: Schema.decodeUnknownSync(TelescopeSource)(observation.telescope) }
}

function romanRound(board: MosaicBoard, crop: MosaicRound): FlightRound {
  return { kind: "mosaic", board, crop, observation: expectSuccess(mosaicSkyObservation(board, crop)), source: "Roman" }
}

function agree(actual: Point | undefined, expected: Point) {
  assert.ok(actual)
  assert.ok(separation(actual, expected) * 3600 < 1e-5, JSON.stringify({ actual, expected }))
}

function compareSamples(transform: UvToIcrs, samples: typeof Samples.Type) {
  assert.equal(samples.length, 9)
  for (const [u, v, ra, dec] of samples) agree(projectObservationUv(transform, u, v), [ra, dec])
}

await test("static registration pins responsive rasters to independent WCSLIB coordinates at corners and inside", async () => {
  assert.equal(imageRegistrations.length, 17)
  assert.equal(Object.keys(fixtures.images).length, 17)
  assert.equal(new Set(imageRegistrations.map(row => row.id)).size, 17)
  assert.equal(imageRegistrations.filter(row => row.transform.kind === "tan-sip").length, 3)
  for (const source of imageRegistrations) {
    const round = catalogRound(source.id)
    const lookup = revealObservationRegistration(round)
    assert.ok(lookup.status === "verified", round.observation.name)
    assert.deepEqual(lookup.raster, { kind: "image", observationId: source.id, image: round.observation.image })
    const samples = fixtures.images[source.id]
    assert.ok(samples)
    compareSamples(lookup.transform, samples)
    const { telescope, footprint } = round.observation
    const bottomUp = telescope === "Hubble" || telescope === "Webb"
    assert.equal(footprint.length, 4)
    for (const [i, [u, v]] of corners.entries()) {
      let index = i
      if (bottomUp) index = 3 - i
      const point = footprint[index]
      assert.ok(point)
      agree(projectObservationUv(lookup.transform, u, v), point)
    }
    for (const [i, path] of [source.image, source.image.replace(".webp", "-960.webp")].entries()) {
      const data = await readFile(new URL(`../public/${path}`, import.meta.url))
      assert.equal(createHash("sha256").update(data).digest("hex"), source.hashes[i], path)
    }
  }
})

await test("registration is unavailable for unverified static sources or changed raster identity", () => {
  const absent = catalog.filter(row => revealObservationRegistration(catalogRound(row.id)).status === "unavailable")
  assert.equal(absent.length, 2)
  assert.ok(absent.some(row => row.astrometry === "host-star pointing (coronagraph)"))
  assert.ok(absent.some(row => row.name === "Pillars of Creation · visible light"))
  const round = catalogRound("spitzer-m81")
  for (const change of [{ image: "frames/000000000000.webp" }, { source: "" }, { compactWidth: 300 }, { telescope: "Roman" }]) {
    assert.deepEqual(revealObservationRegistration({ ...round, observation: { ...round.observation, ...change } }),
      { status: "unavailable", reason: "unverified-raster" })
  }
})

await test("Roman integer windows compose the verified parent transform at both runtime resolutions", () => {
  assert.equal(boards.length, 2)
  for (const board of boards) {
    const fixture = fixtures.mosaics[board.id]
    assert.ok(fixture)
    const [x, y, width, height] = fixture.crop
    const { width: w, height: h } = board
    const crop: MosaicRound = {
      id: `fixture:${board.id}`, boardId: board.id, crop: { x, y, width, height }, imageSize: [w, h],
      bounds: { x: x / w, y: y / h, width: width / w, height: height / h },
      center: [(x + width / 2) / w, (y + height / 2) / h],
    }
    const round = romanRound(board, crop)
    const lookup = revealObservationRegistration(round)
    assert.ok(lookup.status === "verified")
    assert.deepEqual(lookup.raster, { kind: "mosaic-crop", boardId: board.id, crop: fixture.crop })
    compareSamples(lookup.transform, fixture.samples)

    const sampled = romanRound(board, expectSuccess(sampleMosaicRound(board, "replay", 117)))
    const result = revealObservationRegistration(sampled)
    assert.ok(result.status === "verified")
    agree(projectObservationUv(result.transform, .5, .5), sampled.observation.center)
    for (const [i, [u, v]] of corners.entries()) {
      const point = sampled.observation.footprint[i]
      assert.ok(point)
      agree(projectObservationUv(result.transform, u, v), point)
    }

    assert.ok(round.kind === "mosaic")
    for (const changed of [
      { ...round, board: { ...board, sourcePixels: { ...board.sourcePixels, width: w + 1 } } },
      { ...round, crop: { ...crop, crop: { ...crop.crop, x: w } } },
      { ...round, crop: { ...crop, bounds: { ...crop.bounds, y: .5 + crop.bounds.y } } },
      { ...round, crop: { ...crop, imageSize: [w, h + 1] satisfies Point } },
    ]) assert.deepEqual(revealObservationRegistration(changed), { status: "unavailable", reason: "unverified-raster" })
  }
})

await test("only finite in-domain UVs are projected; RA wraps at the meridian", () => {
  const transform: UvToIcrs = {
    kind: "tan", referenceUV: [.5, .5], cdDegPerUV: [[-2, 0], [0, -2]],
    basisIcrs: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  }
  for (const value of [-1, 1.1, NaN, Infinity, -Infinity]) {
    assert.equal(projectObservationUv(transform, value, .5), undefined)
    assert.equal(projectObservationUv(transform, .5, value), undefined)
  }
  assert.deepEqual(projectObservationUv(transform, .5, .5), [0, 0])
  const left = projectObservationUv(transform, 0, .5), right = projectObservationUv(transform, 1, .5)
  assert.ok(left && right && left[0] < 1 && right[0] > 359)
})

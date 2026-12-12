import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Schema } from "effect"
import { fieldContains, score, separation } from "../src/astro.js"
import { Coordinate } from "../src/catalog.js"
import { mosaicSkyObservation } from "../src/mosaic-sky.js"
import { decodeMosaicBoards, sampleMosaicRound, type MosaicRound } from "../src/mosaic.js"
import { difficulties, searchCap } from "../src/sky-difficulty.js"

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
const boards = decodeMosaicBoards(await readJson("../public/mosaics/boards.json"))
const fixtures = Schema.decodeUnknownSync(Schema.Array(Schema.Struct({
  id: Schema.String,
  raster: Coordinate,
  crops: Schema.Array(Schema.Struct({
    rect: Schema.Tuple([Schema.Int, Schema.Int, Schema.Int, Schema.Int]),
    center: Coordinate,
    footprint: Schema.Array(Coordinate),
    fov: Coordinate,
    imageUpPositionAngleDeg: Schema.Number,
  })),
})))(await readJson("./fixtures/mosaic-sky.json"))

await test("crop centers, clockwise edges, FoV and raster up agree with WCSLIB on both detailed releases", () => {
  assert.equal(fixtures.length, 2)
  for (const fixture of fixtures) {
    const entry = boards.find(b => b.id === fixture.id)
    assert.ok(entry)
    const [w, h] = fixture.raster
    const board = { ...entry, width: w, height: h }
    assert.equal(fixture.crops.length, 4)
    for (const { rect: [x, y, width, height], center, footprint, fov, imageUpPositionAngleDeg } of fixture.crops) {
      const round: MosaicRound = {
        id: `check:${board.id}:${x}:${y}`, boardId: board.id, imageSize: [w, h],
        crop: { x, y, width, height }, bounds: { x: x / w, y: y / h, width: width / w, height: height / h },
        center: [(x + width / 2) / w, (y + height / 2) / h],
      }
      const result = mosaicSkyObservation(board, round)
      assert.ok(separation(result.center, center) * 3600 < 0.00001)
      assert.equal(result.footprint.length, 4)
      for (const [i, point] of footprint.entries()) {
        const actual = result.footprint[i]
        assert.ok(actual && separation(actual, point) * 3600 < 0.00001)
      }
      assert.ok(Math.abs(result.fovDeg[0] - fov[0]) < 1e-9)
      assert.ok(Math.abs(result.fovDeg[1] - fov[1]) < 1e-9)
      assert.ok(result.imageUpPositionAngleDeg !== undefined)
      assert.ok(Math.abs(result.imageUpPositionAngleDeg - imageUpPositionAngleDeg) < 1e-7)
    }
  }
})

await test("Node can replay a late-cycle crop and score it in the existing spherical game", () => {
  for (const board of boards) {
    const seed = "shared-flight"
    const index = 7 * board.crops.length + 2
    const round = sampleMosaicRound(board, seed, index)
    const result = mosaicSkyObservation(board, round)
    assert.deepEqual(result, mosaicSkyObservation(board, sampleMosaicRound(board, seed, index)))
    assert.equal(result.id, round.id)
    assert.equal(result.telescope, "Roman")
    assert.equal(result.credit, board.credit)
    assert.match(result.distanceCitation, /Parent-(system|region) range/)
    assert.ok(fieldContains(result.center, result.center, result.footprint))
    assert.ok(result.footprint.every(point => fieldContains(point, result.center, result.footprint)))
    const exact = score(result, result.center, result.distanceLy)
    assert.deepEqual(exact, { angle: 0, within: true, error: 0, direction: 5000, distance: 5000 })
    assert.equal(score(result, [(result.center[0] + 180) % 360, -result.center[1]], result.distanceLy).within, false)
    for (const difficulty of difficulties) {
      const cap = searchCap({ difficulty, seed }, result.id, result.center, result.footprint)
      if (difficulty === "Hardcore") {
        assert.equal(cap, undefined)
      } else {
        assert.ok(cap)
        assert.ok(result.footprint.every(point => separation(point, cap.center) < cap.radius))
      }
    }
    assert.throws(() => mosaicSkyObservation({ ...board, id: "unknown" }, round), /No verified astrometry/)
    assert.throws(() => mosaicSkyObservation(board, { ...round, crop: { ...round.crop, x: board.width } }), /does not match/)
  }
})

await test("the default Easy fits every generated Roman crop without centering on it", () => {
  assert.equal(boards.length, 2)
  for (const board of boards) {
    const seed = "roman-guide"
    for (let index = 0; index < board.crops.length; index++) {
      const round = sampleMosaicRound(board, seed, index)
      const target = mosaicSkyObservation(board, round)
      const easy = searchCap({ difficulty: "Guided", seed }, target.id, target.center, target.footprint)
      const medium = searchCap({ difficulty: "Easy", seed }, target.id, target.center, target.footprint)
      assert.ok(easy && medium)
      assert.ok(easy.radius < medium.radius * 0.55)
      assert.ok(separation(easy.center, target.center) >= easy.radius * 0.2 - 1e-9)
      assert.ok(target.footprint.every(corner => separation(easy.center, corner) <= easy.radius * 0.9 + 1e-9))
    }
  }
})

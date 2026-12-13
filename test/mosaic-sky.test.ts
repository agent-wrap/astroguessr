import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Schema } from "effect"
import { fieldContains, maxLog, minLog, score, separation } from "../src/astro.js"
import { Coordinate } from "../src/catalog.js"
import { mosaicSkyObservation } from "../src/mosaic-sky.js"
import { decodeMosaicBoards, sampleMosaicRound, type MosaicRound } from "../src/mosaic.js"
import { difficulties, distanceGuide, searchCap } from "../src/sky-difficulty.js"

const readJson = async (path: string): Promise<unknown> => JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
const boards = expectSuccess(decodeMosaicBoards(await readJson("../public/mosaics/boards.json")))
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
      const result = expectSuccess(mosaicSkyObservation(board, round))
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
    const round = expectSuccess(sampleMosaicRound(board, seed, index))
    const result = expectSuccess(mosaicSkyObservation(board, round))
    assert.deepEqual(result, expectSuccess(mosaicSkyObservation(board, expectSuccess(sampleMosaicRound(board, seed, index)))))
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
      } else if (difficulty === "Guided") {
        assert.ok(cap && separation(result.center, cap.center) < cap.radius)
      } else {
        assert.ok(cap && cap.openingRadius === cap.radius)
        assert.ok(result.footprint.every(point => separation(point, cap.center) < cap.radius))
      }
    }
    expectFailure(mosaicSkyObservation({ ...board, id: "unknown" }, round), /No verified astrometry/)
    expectFailure(mosaicSkyObservation(board, { ...round, crop: { ...round.crop, x: board.width } }), /does not match/)
  }
})

await test("Easy guides the center and range of every generated Roman crop without giving either away", () => {
  assert.equal(boards.length, 2)
  for (const board of boards) {
    assert.ok(board.crops.length > 0)
    for (const seed of ["roman-guide", "roman-replay", "roman-long-flight"]) {
      const challenge: { difficulty: "Guided"; seed: string } = { difficulty: "Guided", seed }
      for (let index = 0; index < board.crops.length; index++) {
        const round = expectSuccess(sampleMosaicRound(board, seed, index))
        const target = expectSuccess(mosaicSkyObservation(board, round))
        const easy = searchCap(challenge, target.id, target.center, target.footprint)
        const medium = searchCap({ difficulty: "Easy", seed }, target.id, target.center, target.footprint)
        assert.ok(easy && medium)
        assert.ok(easy.radius < medium.radius / 10)
        assert.equal(easy.openingRadius, easy.radius * 3)
        const offset = separation(easy.center, target.center)
        assert.ok(offset >= easy.radius * 0.2 - 1e-9 && offset <= easy.radius * 0.78 + 1e-9)
        const guide = distanceGuide(challenge, target.id, target.distanceLy)
        assert.ok(guide)
        const width = guide.max - guide.min
        assert.ok(Math.abs(width * 10 - (maxLog - minLog)) < 1e-12)
        const fraction = (Math.log10(target.distanceLy) - guide.min) / width
        assert.ok(fraction > 0 && fraction < 1 && Math.abs(fraction - 0.5) >= 1 / 16 - 1e-12)
      }
    }
  }
})

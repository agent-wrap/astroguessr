import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { Schema } from "effect"
import { decodeCatalog, Round } from "../src/catalog.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))
const canonical = expectSuccess(decodeCatalog(read("../public/rounds.json")))
const all = expectSuccess(mergeSupplementalCatalog(read("../public/supplemental-rounds.json"), canonical))

await test("only the pointing-only coronagraph lacks a verified static orientation", () => {
  assert.equal(all.length, 19)
  assert.deepEqual(all.filter(round => round.imageUpPositionAngleDeg === undefined).map(round => round.id), ["4349d913e3af"])
  assert.equal(all.find(round => round.id === "64405c0691d6")?.imageUpPositionAngleDeg, 79.72236865)
  assert.equal(all.find(round => round.id === "euclid-ic342")?.imageUpPositionAngleDeg, 359.97388765)
})

await test("the round decoder accepts zero and rejects invalid position angles", () => {
  const [round] = canonical
  assert.ok(round)
  const decode = Schema.decodeUnknownResult(Round)
  assert.equal(expectSuccess(decode({ ...round, imageUpPositionAngleDeg: 0 })).imageUpPositionAngleDeg, 0)
  for (const angle of [-1, 360, NaN, Infinity, -Infinity, "90", null]) {
    expectFailure(decode({ ...round, imageUpPositionAngleDeg: angle }))
  }
})

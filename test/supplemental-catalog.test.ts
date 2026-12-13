import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { Schema } from "effect"
import { fieldContains, score, separation } from "../src/astro.js"
import { Coordinate, decodeCatalog } from "../src/catalog.js"
import { createFlight } from "../src/flight.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"

const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))
const canonical = expectSuccess(decodeCatalog(read("../public/rounds.json")))
const raw = read("../public/supplemental-rounds.json")
const all = expectSuccess(mergeSupplementalCatalog(raw, canonical))
const supplemental = all.slice(canonical.length)
const evidence = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Struct({
  url: Schema.String, point: Coordinate, gaiaMatches: Schema.Int, gaiaMedianArcsec: Schema.Number,
  gaiaShiftedControls: Schema.Array(Schema.Int), inputs: Schema.Record(Schema.String, Schema.String),
})))(read("../science/supplemental-proof.json"))

await test("Euclid rounds link to the official public image pages rather than XML records", () => {
  const flight = expectSuccess(createFlight(all, [], "source-links", ["Euclid"]))
  const observations = [expectSuccess(flight.round(0)).observation, expectSuccess(flight.round(1)).observation]
  assert.deepEqual(observations.map(round => [round.id, round.source]).sort(), [
    ["euclid-ic342", "https://www.esa.int/media/euclid-s-view-of-spiral-galaxy-ic-342-en-378047"],
    ["euclid-ngc6744", "https://www.esa.int/media/euclid-s-new-image-of-spiral-galaxy-ngc-6744-en-378167"],
  ])
})

await test("supplemental merge validates both catalogs and rejects duplicates and unknown telescopes", () => {
  assert.deepEqual(all.slice(0, canonical.length), canonical)
  const [entry] = supplemental, [old] = canonical
  assert.ok(entry && old)
  expectFailure(mergeSupplementalCatalog({}, canonical))
  expectFailure(mergeSupplementalCatalog([entry, entry], canonical))
  expectFailure(mergeSupplementalCatalog([{ ...entry, id: old.id }], canonical))
  expectFailure(mergeSupplementalCatalog([{ ...entry, telescope: "Unknown" }], canonical))
  expectFailure(mergeSupplementalCatalog([{ ...entry, center: [400, 0] }], canonical))
  expectFailure(mergeSupplementalCatalog([{ ...entry, distanceLy: "123" }], canonical))
})

await test("verified science rows have real targets, Gaia alignment and responsive local WebP assets", () => {
  assert.equal(supplemental.filter(r => r.telescope === "Spitzer").length, 2)
  assert.equal(supplemental.filter(r => r.telescope === "Euclid").length, 2)
  assert.equal(supplemental.length, Object.keys(evidence).length)
  for (const round of supplemental) {
    const proof = evidence[round.id]
    assert.ok(proof && proof.gaiaMatches >= 8 && proof.gaiaMedianArcsec < 2)
    assert.equal(proof.gaiaShiftedControls.length, 4)
    assert.ok(proof.gaiaShiftedControls.every(n => proof.gaiaMatches >= 3 * n))
    assert.match(proof.url, /^https:\/\/simbad\.cfa\.harvard\.edu\//)
    let expectedInputs = 1
    if (round.telescope === "Spitzer") expectedInputs = 3
    assert.equal(Object.keys(proof.inputs).length, expectedInputs)
    for (const [url, hash] of Object.entries(proof.inputs)) {
      assert.match(url, /^https:\/\/irsa\.ipac\.caltech\.edu\//)
      assert.match(hash, /^[0-9a-f]{64}$/)
    }
    assert.ok(fieldContains(proof.point, round.center, round.footprint))
    assert.ok(separation(proof.point, round.center) * 3600 < 2)
    assert.equal(score(round, proof.point, round.distanceLy).direction, 5000)
    const file = (path: string, width: number) => {
      const bytes = readFileSync(new URL(`../public/${path}`, import.meta.url))
      assert.equal(bytes.toString("ascii", 8, 16), "WEBPVP8 ")
      assert.equal(bytes.readUInt16LE(26) & 0x3fff, width)
      assert.ok(bytes.length < 900_000)
      return bytes.length
    }
    const full = file(round.image, round.imageWidth)
    assert.ok(file(round.image.replace(/\.webp$/, "-960.webp"), round.compactWidth) < full)
  }
})

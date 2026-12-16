import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { Result, Schema } from "effect"
import { fieldContains, separation } from "../src/astro.js"
import { Coordinate, decodeCatalog } from "../src/catalog.js"
import { mergeApodCatalog } from "../src/apod-catalog.js"
import { apodRegistrations } from "../src/apod-registration-data.js"

const Proof = Schema.Record(Schema.String, Schema.Struct({ url: Schema.String, target: Schema.String, point: Coordinate }))
function checkFrame(path: string) {
  const file = readFileSync(new URL(`../public/${path}`, import.meta.url))
  assert.equal(file.toString("ascii", 0, 4), "RIFF")
  assert.equal(file.toString("ascii", 8, 12), "WEBP")
  assert.equal(file.readUInt32LE(4) + 8, file.length)
  let offset = 12
  while (offset + 8 <= file.length) {
    const chunk = file.toString("ascii", offset, offset + 4)
    assert.ok(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"].includes(chunk), `${path}: unexpected ${chunk} chunk`)
    const size = file.readUInt32LE(offset + 4)
    offset += 8 + size + size % 2
  }
  assert.equal(offset, file.length, `${path}: invalid RIFF chunk size`)
  return file.length
}
function checkCatalog() {
  const raw = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
    readFileSync(new URL("../public/rounds.json", import.meta.url), "utf8"))
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8")
  const apod = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(read("../public/apod-rounds.json"))
  const catalog = Result.flatMap(Result.flatMap(raw, decodeCatalog), rounds => mergeApodCatalog(apod, rounds))
  const parseProof = Schema.decodeUnknownSync(Schema.fromJsonString(Proof))
  const proof = { ...parseProof(read("../science/catalog-proof.json")), ...parseProof(read("../science/apod-proof.json")) }
  if (Result.isFailure(catalog)) {
    console.error(String(catalog.failure))
    process.exitCode = 1
    return
  }
  const rounds = catalog.success
  assert.equal(rounds.length, Object.keys(proof).length, "Evidence must cover exactly the shipped rounds")
  for (const round of rounds) {
    const ref = proof[round.id]
    assert.ok(ref, `No catalog result for ${round.id}`)
    assert.ok(/^https:\/\/(simbad\.cfa\.harvard\.edu|ned\.ipac\.caltech\.edu)\//.test(ref.url), `${round.id}: invalid catalog provenance`)
    assert.ok(fieldContains(round.center, round.center, round.footprint), `${round.id}: center outside footprint`)
    if (round.astrometry === "host-star pointing (coronagraph)") {
      assert.ok(separation(round.center, ref.point) * 3600 <= 1, `${round.id}: host-star pointing differs by more than 1″`)
    } else {
      assert.ok(fieldContains(ref.point, round.center, round.footprint), `${round.id}: ${ref.target} falls outside the image footprint`)
      assert.ok(separation(round.center, ref.point) <= Math.max(...round.fovDeg), `${round.id}: catalog match exceeds field of view`)
    }
    const full = checkFrame(round.image)
    const compact = checkFrame(round.image.replace(/\.webp$/, "-960.webp"))
    assert.ok(compact < full, `${round.image}: the responsive image must be smaller`)
    if (round.apod) {
      const registration = apodRegistrations.find(entry => entry.id === round.id)
      assert.ok(registration, `${round.id}: APOD requires a verified registration`)
      assert.equal(registration.source, round.source)
      assert.equal(registration.image, round.image)
      assert.equal(registration.telescope, round.telescope)
      assert.deepEqual(registration.widths, [round.imageWidth, round.compactWidth])
      const paths = [round.image, round.image.replace(/\.webp$/, "-960.webp")]
      assert.deepEqual(paths.map(path => createHash("sha256").update(readFileSync(new URL(`../public/${path}`, import.meta.url))).digest("hex")), registration.hashes)
      assert.ok(checkFrame(round.image.replace(/\.webp$/, "-gallery.webp")) < compact)
    }
  }
  assert.equal(apodRegistrations.length, rounds.filter(row => row.apod).length)
  console.log(`Catalog cross-check and WebP metadata gate: ${rounds.length}/${rounds.length} rounds, ${2 * rounds.length} clue images, and ${apodRegistrations.length} APOD thumbnails passed.`)
}
checkCatalog()

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fieldContains, separation } from "../src/astro.js"
import { decodeCatalog } from "../src/catalog.js"

const [rounds, proof] = [
  decodeCatalog(JSON.parse(readFileSync(new URL("../public/rounds.json", import.meta.url)))),
  JSON.parse(readFileSync(new URL("../science/catalog-proof.json", import.meta.url))),
]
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
  const file = readFileSync(new URL(`../public/${round.image}`, import.meta.url))
  assert.equal(file.toString("ascii", 0, 4), "RIFF")
  assert.equal(file.toString("ascii", 8, 12), "WEBP")
  assert.equal(file.readUInt32LE(4) + 8, file.length)
  let offset = 12
  for (; offset + 8 <= file.length;) {
    const chunk = file.toString("ascii", offset, offset + 4)
    assert.ok(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF"].includes(chunk), `${round.image}: unexpected ${chunk} chunk`)
    const size = file.readUInt32LE(offset + 4)
    offset += 8 + size + size % 2
  }
  assert.equal(offset, file.length, `${round.image}: invalid RIFF chunk size`)
}
console.log(`Catalog cross-check and WebP metadata gate: ${rounds.length}/${rounds.length} rounds passed.`)

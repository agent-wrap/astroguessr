import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Effect, Schema } from "effect"
import { apodSkyRegistrations } from "../src/apod-sky-registration-data.js"
import { separation } from "../src/astro.js"
import { ApodDate } from "../src/catalog.js"
import { CatalogReader } from "../src/catalog-reader.js"
import { createGalleryWithApodSky, loadGalleryRegistration } from "../src/gallery-data.js"
import { projectObservationUv } from "../src/observation-registration.js"

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"))
}

const matchSchema = Schema.Record(ApodDate, Schema.Struct({
  galleryId: Schema.String, releaseUrl: Schema.String, credit: Schema.String, license: Schema.String,
}))
const matches = Schema.decodeUnknownSync(matchSchema)(await json("../public/apod-sky-matches.json"))
const { observations, boards } = await Effect.runPromise(Effect.gen(function*() {
  const reader = yield* CatalogReader
  return yield* reader.load
}).pipe(Effect.provide(CatalogReader.layer(file => json(`../public/${file}`), path => `./${path}`))))
const gallery = createGalleryWithApodSky(observations, boards)

await test("each APOD date reopens a verified Gallery image with original release provenance", async () => {
  assert.equal(Object.keys(matches).length, 17)
  assert.equal(new Set(Object.values(matches).map(match => match.galleryId)).size, 9)
  assert.equal(matches["2023-01-15"]?.galleryId, "catalog:b1b810dfa3d1")
  assert.equal(matches["2023-12-14"]?.galleryId, "catalog:d0f4c5b788ef")
  assert.deepEqual(matches["2005-04-28"], matches["2008-01-05"])
  assert.equal(matches["2023-11-09"]?.galleryId, "catalog:9ed9d03ccd61")
  assert.equal(matches["2026-12-08"]?.galleryId, "catalog:64405c0691d6")
  assert.equal(matches["2015-01-07"], undefined)
  assert.equal(matches["2022-09-07"], undefined)
  for (const { galleryId, releaseUrl, credit, license } of Object.values(matches)) {
    const item = gallery.select(galleryId)
    assert.ok(item)
    assert.deepEqual([releaseUrl, credit, license], [
      item.round.observation.source, item.round.observation.credit, item.round.observation.license,
    ])
    assert.equal((await loadGalleryRegistration(item)).status, "verified", galleryId)
  }
})

await test("new Sky assets stay out of the mission catalog and match their pinned registration", async () => {
  const samples = Schema.decodeUnknownSync(Schema.Record(Schema.String,
    Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite, Schema.Finite]))))(
    await json("./fixtures/apod-sky-registration.json"))
  assert.equal(apodSkyRegistrations.length, 2)
  for (const { id, image, widths, hashes } of apodSkyRegistrations) {
    assert.ok(!observations.some(row => row.id === id))
    const item = gallery.select(`catalog:${id}`)
    assert.ok(item?.kind === "catalog")
    const registration = await loadGalleryRegistration(item)
    assert.equal(registration.status, "verified")
    assert.ok(registration.status === "verified")
    const positions = samples[id]
    assert.equal(positions?.length, 9)
    assert.ok(positions)
    for (const [u, v, ra, dec] of positions) {
      const point = projectObservationUv(registration.transform, u, v)
      assert.ok(point)
      assert.ok(separation(point, [ra, dec]) * 3600 < .01)
    }
    const paths = [image, image.replace(/\.webp$/, `-${widths[1]}.webp`)]
    const computed = await Promise.all(paths.map(async path => createHash("sha256")
      .update(await readFile(new URL(`../public/${path}`, import.meta.url))).digest("hex")))
    assert.deepEqual(computed, hashes)
  }
})

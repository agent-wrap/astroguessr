import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Effect, Result } from "effect"
import { createApodSearch, decodeApodArchive, loadApodSearch } from "../src/apod-archive.js"
import { decodeApodImages, decodeApodSky } from "../src/apod-media.js"
import { CatalogReader } from "../src/catalog-reader.js"
import { createGallery, createGalleryWithApodSky } from "../src/gallery-data.js"

const { observations, boards } = await Effect.runPromise(Effect.gen(function*() {
  const reader = yield* CatalogReader
  return yield* reader.load
}).pipe(Effect.provide(CatalogReader.layer(async file => {
  const data: unknown = JSON.parse(await readFile(new URL(`../public/${file}`, import.meta.url), "utf8"))
  return data
}, path => `./${path}`))))

const nasa = "https://science.nasa.gov/image-article/"
const file = {
  version: 1, through: "2022-07-15", entries: [
    { date: "2022-07-15", title: "Lunar photograph", url: `${nasa}example-moon/`, rights: "copyright-notice",
      credit: "Marcín Example", objectTypes: ["Moon"] },
    { date: "2022-07-14", title: "Southern Ring Nebula", url: `${nasa}example-nebula/`, rights: "unverified", objectTypes: ["Nebula"] },
    { date: "1995-06-16", title: "Neutron Star Earth", url: `${nasa}example-star/`, rights: "unverified", objectTypes: ["Star"] },
  ],
}
const filters = { title: "", date: "", telescope: "", objectType: "", photographer: "" }

await test("rejects invalid dates, duplicate dates and links outside the NASA archive", () => {
  const row = file.entries[0]
  assert.ok(row)
  assert.ok(Result.isFailure(decodeApodArchive({ ...file, entries: [...file.entries, row] })))
  for (const bad of [{ date: "2022-02-29" }, { date: "2022-07-16" }, { url: "https://example.com/image-article/test/" },
    { url: "https://science.nasa.gov/apod/" }, { url: `${nasa}test/?photo=another` }, { rights: "public-domain" }]) {
    assert.ok(Result.isFailure(decodeApodArchive({ ...file, entries: [{ ...row, ...bad }] })), JSON.stringify(bad))
  }
})

await test("filters by known metadata and never uses old catalog APOD links as sky matches", () => {
  const base = observations[0]
  assert.ok(base)
  const playable = [
    { ...base, id: "0123456789ab", telescope: "Webb", apod: { date: "2022-07-14", url: `${nasa}example-nebula`, credit: "NASA" } },
    { ...base, id: "111111111111", telescope: "Hubble", apod: { date: "2022-07-14", url: `${nasa}not-the-same/`, credit: "NASA" } },
  ]
  const gallery = createGallery(playable, [])
  const decoded = decodeApodArchive(file)
  assert.ok(Result.isSuccess(decoded))
  const search = createApodSearch(decoded.success, gallery)
  assert.deepEqual(search.find(filters).map(row => row.entry.date), ["2022-07-15", "2022-07-14", "1995-06-16"])
  assert.equal(search.find({ ...filters, date: "2022-07" }).length, 2)
  assert.deepEqual(search.find({ ...filters, title: "southern", date: "2022-07-14", telescope: "WEBB", objectType: "nebula" })
    .map(row => row.playable.map(item => item.id)), [])
  assert.equal(search.find({ ...filters, title: "southern" })[0]?.original, undefined)
  assert.equal(search.skyCount, 0)
  assert.equal(search.find({ ...filters, telescope: "Hubble" }).length, 0)
  assert.deepEqual(search.find({ ...filters, photographer: "marcin", objectType: "moon" })
    .map(row => [row.entry.rights, row.playable.length]), [["copyright-notice", 0]])
  assert.equal(search.find({ ...filters, photographer: "unknown" }).length, 0)
})

await test("loads only base-scoped manifests and keeps the archive when an optional manifest fails", async t => {
  const gallery = createGallery([], [])
  const fetch = t.mock.method(globalThis, "fetch", (input: RequestInfo | URL) =>
    Promise.resolve(new Response(JSON.stringify(file), { status: input === "/astroguessr/apod-archive.json" && 200 || 404 })))
  const result = await Effect.runPromise(loadApodSearch("/astroguessr/", gallery))
  assert.equal(result.count, 3)
  assert.deepEqual(new Set(fetch.mock.calls.map(call => call.arguments[0])), new Set([
    "/astroguessr/apod-archive.json", "/astroguessr/apod-images.json", "/astroguessr/apod-sky-matches.json",
  ]))
  fetch.mock.mockImplementation(() => Promise.resolve(new Response("not found", { status: 404 })))
  await assert.rejects(Effect.runPromise(loadApodSearch("/astroguessr/", gallery)), /unavailable/)
})

await test("viewable filters include safe remote originals and a distinct verified sky fallback", () => {
  const base = observations[0]
  assert.ok(base)
  const gallery = createGallery([{ ...base, id: "abcdef012345" }], [])
  const decoded = decodeApodArchive(file)
  assert.ok(Result.isSuccess(decoded))
  const verified = {
    apodUrl: `${nasa}example-moon/`, imageUrl: "https://cdn.esawebb.org/archives/images/screen/weic2209a.jpg",
    releaseUrl: "https://esawebb.org/images/weic2209a/", license: "CC BY 4.0",
    licenseUrl: "https://esawebb.org/copyright/", credit: "NASA, ESA, CSA, and STScI",
  }
  const images = decodeApodImages({
    "2022-07-15": verified,
    "2022-07-14": { ...verified, imageUrl: "https://example.com/weic2209a.jpg" },
    "1995-06-16": { ...verified, imageUrl: "https://cdn.esawebb.org/archives/images/screen/other.jpg" },
  })
  assert.equal(images.size, 1)
  const sky = decodeApodSky({
    "2022-07-14": { galleryId: "catalog:abcdef012345", releaseUrl: base.source, credit: base.credit, license: base.license },
    "1995-06-16": { galleryId: "catalog:abcdef012345", releaseUrl: base.source, credit: "Wrong credit", license: base.license },
  })
  const search = createApodSearch(decoded.success, gallery, images, sky)
  assert.equal(search.viewableCount, 2)
  assert.equal(search.skyCount, 1)
  assert.equal(search.original("2022-07-15")?.kind, "remote")
  assert.equal(search.original("2022-07-14")?.kind, "catalog")
  assert.equal(search.original("1995-06-16"), undefined)
  assert.deepEqual(search.find({ ...filters, viewableOnly: true }).map(row => row.entry.date), ["2022-07-15", "2022-07-14"])
  assert.deepEqual(search.find({ ...filters, skyOnly: true }).map(row => row.entry.date), ["2022-07-14"])
  assert.deepEqual(search.find({ ...filters, viewableOnly: true, skyOnly: true, date: "1995" }), [])
})

await test("the installed Gallery offers both views for all and only the verified sky dates", async () => {
  const json = async (name: string): Promise<unknown> => JSON.parse(
    await readFile(new URL(`../public/${name}`, import.meta.url), "utf8"))
  const archive = decodeApodArchive(await json("apod-archive.json"))
  assert.ok(Result.isSuccess(archive))
  const images = decodeApodImages(await json("apod-images.json"))
  const sky = decodeApodSky(await json("apod-sky-matches.json"))
  const search = createApodSearch(archive.success, createGalleryWithApodSky(observations, boards), images, sky)
  const rows = search.find({ ...filters, viewableOnly: true, skyOnly: true })
  assert.ok(sky.size > 2)
  assert.equal(search.skyCount, sky.size)
  assert.deepEqual(rows.map(row => row.entry.date).sort(), [...sky.keys()].sort())
  assert.equal(search.viewableCount, new Set([...images.keys(), ...sky.keys()]).size)
  for (const row of rows) {
    assert.deepEqual(row.playable.map(item => item.id), [sky.get(row.entry.date)?.galleryId])
    assert.ok(search.original(row.entry.date))
  }
  for (const date of ["2004-05-05", "2013-05-10", "2020-12-03", "2022-09-07"]) {
    assert.deepEqual(search.find({ ...filters, date })[0]?.playable, [])
  }
  assert.equal(search.find({ ...filters, date: "2015-01-07" })[0]?.playable[0]?.id, "catalog:f2e6bb924a13")
  assert.equal(search.original("2015-01-07")?.kind, "remote")
  const photojournal = search.original("2004-10-28")
  assert.equal(photojournal?.kind, "remote")
  if (photojournal?.kind === "remote") {
    assert.equal(photojournal.releaseUrl, "https://science.nasa.gov/photojournal/titan-in-false-color/")
    assert.equal(photojournal.credit, "NASA/JPL/Space Science Institute")
    assert.equal(decodeApodImages({ "2004-10-28": {
      ...photojournal, imageUrl: photojournal.imageUrl.replace("/pia06139/", "/pia06131/"),
    } }).size, 0)
  }
})

await test("all shipped external image records pass the browser allowlist and match the archive dates", async () => {
  const data: unknown = JSON.parse(await readFile(new URL("../public/apod-images.json", import.meta.url), "utf8"))
  const archiveData: unknown = JSON.parse(await readFile(new URL("../public/apod-archive.json", import.meta.url), "utf8"))
  const decoded = decodeApodArchive(archiveData)
  assert.ok(Result.isSuccess(decoded))
  const images = decodeApodImages(data)
  assert.ok(typeof data === "object" && data !== null && !Array.isArray(data))
  assert.equal(images.size, Object.keys(data).length)
  const search = createApodSearch(decoded.success, createGallery([], []), images)
  assert.equal(search.viewableCount, images.size)
  assert.ok(images.size > 2)
})

await test("the shipped index includes the earliest APOD and agrees with the coverage report", async () => {
  const bytes = await readFile(new URL("../public/apod-archive.json", import.meta.url))
  const raw: unknown = JSON.parse(bytes.toString("utf8"))
  const digest = createHash("sha256").update(bytes).digest("hex")
  const report: unknown = JSON.parse(await readFile(new URL("../science/apod-archive-coverage.json", import.meta.url), "utf8"))
  const decoded = decodeApodArchive(raw)
  assert.ok(Result.isSuccess(decoded))
  const { entries, through } = decoded.success
  assert.equal(entries.at(-1)?.title, "Neutron Star Earth")
  assert.equal(entries.at(-1)?.date, "1995-06-16")
  assert.equal(entries.find(row => row.date === "2022-07-14")?.title, "Webb's Southern Ring Nebula")
  assert.ok(typeof report === "object" && report !== null && "entries" in report && "through" in report &&
    "sha256" in report && "bytes" in report && "unresolvedRequestWindows" in report)
  assert.equal(report.entries, entries.length)
  assert.equal(report.through, through)
  assert.equal(report.sha256, digest)
  assert.equal(report.bytes, bytes.length)
  assert.equal(report.unresolvedRequestWindows, 0)
})

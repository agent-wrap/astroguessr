import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { Effect } from "effect"
import { separation } from "../src/astro.js"
import { CatalogReader } from "../src/catalog-reader.js"
import { createGallery, loadGalleryRegistration } from "../src/gallery-data.js"
import { parseGalleryId } from "../src/gallery-id.js"
import type { Point } from "../src/catalog.js"

const { observations, boards } = await Effect.runPromise(Effect.gen(function*() {
  const reader = yield* CatalogReader
  return yield* reader.load
}).pipe(Effect.provide(CatalogReader.layer(async file => {
  const data: unknown = JSON.parse(await readFile(new URL(`../public/${file}`, import.meta.url), "utf8"))
  return data
}, path => `./${path}`))))

const gallery = createGallery(observations, boards)

await test("Gallery previews cover every source without loading full-size images", async () => {
  const sources = new Set(gallery.items.map(item => item.thumbnail.src))
  let bytes = 0
  for (const source of sources) {
    const path = source.replace(/\.webp$/, "-gallery.webp")
    assert.notEqual(path, source)
    const image = await readFile(new URL(`../public/${path}`, import.meta.url))
    assert.equal(image.toString("ascii", 8, 12), "WEBP")
    bytes += image.length
  }
  assert.ok(bytes < 160_000, `Gallery previews total ${bytes} bytes`)
})

await test("includes every static observation and all Roman rectangles exactly once", () => {
  assert.equal(observations.length, 19)
  assert.equal(gallery.items.length, 167)
  const expected = new Set(observations.map(row => `catalog:${row.id}`))
  for (const board of boards) {
    expected.add(`roman:${board.id}`)
    for (const tuple of board.crops) expected.add(`roman:${board.id}:${tuple.join(":")}`)
  }
  assert.equal(expected.size, 167)
  assert.deepEqual(new Set(gallery.items.map(({ id }) => id)), expected)
  for (const observation of observations) {
    const item = gallery.select(`catalog:${observation.id}`)
    assert.ok(item?.kind === "catalog")
    assert.equal(item.round.observation, observation)
    assert.equal(item.round.source, observation.telescope)
    assert.deepEqual(item.thumbnail, { kind: "image", src: observation.image })
  }
})

await test("stable IDs resolve the exact manifest window, source credit and thumbnail", () => {
  const lmc = boards.find(board => board.id === "large-magellanic-cloud")
  const gc = boards.find(board => board.id === "galactic-center")
  assert.ok(lmc && gc)
  assert.equal(lmc.crops.length, 86)
  assert.equal(gc.crops.length, 60)
  for (const board of [lmc, gc]) {
    const overview = gallery.select(`roman:${board.id}`)
    assert.ok(overview?.kind === "mosaic-board")
    assert.deepEqual(overview.round.crop.bounds, { x: 0, y: 0, width: 1, height: 1 })
    assert.equal(overview.title, board.title)
    const numbers = new Set<number>()
    for (const [x, y, width, height] of board.crops) {
      const item = gallery.select(`roman:${board.id}:${x}:${y}:${width}:${height}`)
      assert.ok(item?.kind === "mosaic-window")
      numbers.add(item.windowNumber)
      assert.deepEqual(item.round.crop.crop, { x, y, width, height })
      assert.equal(item.round.observation.id, `v2:${board.id}:${x}:${y}:${width}:${height}`)
      assert.equal(item.round.observation.source, board.source)
      assert.equal(item.round.observation.credit, board.credit)
      assert.equal(item.round.observation.license, board.license)
      assert.equal(item.boardTitle, board.title)
      assert.deepEqual(item.thumbnail, {
        kind: "mosaic-crop", boardId: board.id, src: board.imagePath, cropId: item.round.crop.id,
        imageSize: [board.width, board.height], crop: { x, y, width, height },
      })
      assert.equal(item.round.board.imageUrl, `./${board.imagePath}`)
    }
    assert.deepEqual([...numbers].sort((a, b) => a - b), board.crops.map((_, i) => i + 1))
  }
})

await test("featured selections are canonical entries and IDs survive input reorder", () => {
  const reordered = createGallery([...observations].reverse(), [...boards].reverse().map(board => ({
    ...board, crops: [...board.crops].reverse(),
  })))
  assert.deepEqual(reordered.items.map(item => item.id), gallery.items.map(item => item.id))
  assert.equal(gallery.featured.length, 6)
  assert.equal(new Set(gallery.featured.map(item => item.id)).size, 6)
  assert.equal(new Set(gallery.featured.map(item => item.round.source)).size, 5)
  for (const item of [...gallery.items, ...gallery.featured]) {
    assert.equal(parseGalleryId(item.id), item.id)
    assert.equal(gallery.select(item.id), item)
    assert.equal(reordered.select(item.id)?.title, item.title)
    assert.deepEqual(reordered.select(item.id)?.round.observation.center, item.round.observation.center)
  }
})

await test("distinguishes canonical syntax from approved collection membership", () => {
  const unknown = ["catalog:missing", "roman:new-board", "roman:galactic-center:0:0:4:3"]
  for (const id of unknown) {
    assert.equal(parseGalleryId(id), id)
    assert.equal(gallery.select(id), undefined)
  }
  for (const id of [
    "", "catalog:", "CATALOG:euclid-ic342", "catalog:../euclid-ic342", "catalog:euclid-ic342 ", "catalog:euclid-ic342:0",
    "catalog:%65uclid-ic342", "roman:large-magellanic-cloud:1:2", "roman:galactic-center:00:0:4:3",
    "roman:galactic-center:-1:0:4:3", "roman:galactic-center:1e2:0:4:3", "roman:galactic-center:0:0:0:0",
    "roman:galactic-center:0:0:4:4", "roman:galactic-center:16383:0:4:3", "roman:galactic-center:0:0:4:3:",
  ]) {
    assert.equal(parseGalleryId(id), undefined, id)
    assert.equal(gallery.select(id), undefined, id)
  }
})

await test("uses verified registration for each Roman frame and leaves unsupported static images separate", async () => {
  const registration = await import("../src/observation-registration.js")
  const unavailable: string[] = []
  let verified = 0
  for (const item of gallery.items) {
    const result = await loadGalleryRegistration(item)
    if (result.status === "unavailable") {
      unavailable.push(item.id)
      continue
    }
    verified++
    if (item.round.kind !== "mosaic") continue
    const { x, y, width, height } = item.round.crop.crop
    assert.deepEqual(result.raster, { kind: "mosaic-crop", boardId: item.round.board.id, crop: [x, y, width, height] })
    const vertices: readonly Point[] = [[0, 0], [1, 0], [1, 1], [0, 1]]
    for (const [i, [u, v]] of vertices.entries()) {
      const expected = item.round.observation.footprint[i]
      const projected = registration.projectObservationUv(result.transform, u, v)
      assert.ok(expected && projected)
      assert.ok(separation(expected, projected) * 3600 < 1e-5, item.id)
    }
  }
  assert.equal(verified, 165)
  assert.deepEqual(unavailable, ["catalog:4349d913e3af", "catalog:f2e6bb924a13"])
})

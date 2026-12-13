import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { decodeMosaicBoards } from "../src/mosaic.js"
import { planRomanDziTiles, romanDziSource } from "../src/roman-dzi.js"
import { expectSuccess } from "./result.js"

const manifest: unknown = JSON.parse(await readFile(new URL("../public/mosaics/boards.json", import.meta.url), "utf8"))
const [lmcBoard, gcBoard] = expectSuccess(decodeMosaicBoards(manifest))
assert.ok(lmcBoard && gcBoard)
const lmc = romanDziSource(lmcBoard)
const gc = romanDziSource(gcBoard)
assert.ok(lmc && gc)
const full = { x: 0, y: 0, width: 1, height: 1 }

await test("binds only known release rasters to the confirmed official native dimensions", () => {
  assert.deepEqual([lmc.width, lmc.height, lmc.maxLevel], [52205, 31171, 16])
  assert.deepEqual([gc.width, gc.height, gc.maxLevel], [97501, 107819, 17])
  assert.equal(romanDziSource({ ...lmcBoard, imagePath: "mosaics/other.webp" }), undefined)
  assert.equal(romanDziSource({ ...gcBoard, sourcePixels: { width: 9260, height: 10240 } }), undefined)
  assert.equal(romanDziSource({ ...lmcBoard, source: "https://example.org" }), undefined)
})

await test("native tile cores match DZI overlap and independently measured JPEG dimensions", () => {
  const cases = [
    { source: lmc, x: 101, y: 60, url: "https://stsci-opo.org/STScI-01M84PD57MCHYM3B4JF4878WPS/manifest_files/16/101_60.jpg", size: [258, 258], core: [256, 256] },
    { source: gc, x: 190, y: 210, url: "https://stsci-opo.org/STScI-01M8S7KHFSSGZG3Y26GBBRKDS8/manifest_files/17/190_210.jpg", size: [258, 258], core: [256, 256] },
    { source: lmc, x: 203, y: 121, url: "https://stsci-opo.org/STScI-01M84PD57MCHYM3B4JF4878WPS/manifest_files/16/203_121.jpg", size: [238, 196], core: [237, 195] },
    { source: gc, x: 380, y: 421, url: "https://stsci-opo.org/STScI-01M8S7KHFSSGZG3Y26GBBRKDS8/manifest_files/17/380_421.jpg", size: [222, 44], core: [221, 43] },
  ]
  for (const { source, x, y, url, size, core } of cases) {
    const area = { x: x * 256 / source.width, y: y * 256 / source.height, width: 1 / source.width, height: 1 / source.height }
    const tiles = planRomanDziTiles(source, area, source.width)
    assert.equal(tiles.length, 1)
    const [tile] = tiles
    assert.ok(tile)
    assert.equal(tile.url, url)
    assert.deepEqual([tile.width, tile.height], size)
    assert.deepEqual(tile.sourceRect, { x: 1, y: 1, width: core[0], height: core[1] })
    assert.equal(tile.bounds.x, area.x)
    assert.equal(tile.bounds.y, area.y)
  }
})

await test("coarser levels preserve the native grid and clip only the padded last pixel", () => {
  const tiles = planRomanDziTiles(lmc, { x: .999, y: .999, width: 1, height: 1 }, 13052)
  assert.equal(tiles.length, 1)
  const [tile] = tiles
  assert.ok(tile)
  assert.equal(tile.level, 14)
  assert.equal(tile.bounds.x, 50 * 1024 / 52205)
  assert.equal(tile.bounds.y, 30 * 1024 / 31171)
  assert.equal(tile.bounds.x + tile.bounds.width, 1)
  assert.equal(tile.bounds.y + tile.bounds.height, 1)
  assert.deepEqual([tile.width, tile.height], [253, 114])
  assert.deepEqual(tile.sourceRect, { x: 1, y: 1, width: 251.25, height: 112.75 })
})

await test("integer Gallery window edges map to a local unit square without moving a tile seam", () => {
  for (const [board, source] of [[lmcBoard, lmc], [gcBoard, gc]] satisfies ReadonlyArray<readonly [typeof lmcBoard, typeof lmc]>) {
    const crop = board.crops[0]
    assert.ok(crop)
    const [x, y, width, height] = crop
    const bounds = { x: x / board.width, y: y / board.height, width: width / board.width, height: height / board.height }
    const visibleWidth = 600 / source.width
    const tiles = planRomanDziTiles(source, { ...bounds, width: visibleWidth, height: 400 / source.height }, source.width)
    assert.ok(tiles.length > 2 && tiles.length <= 12)
    const [left, right] = tiles
    assert.ok(left && right && left.row === right.row && left.level === source.maxLevel && right.level === source.maxLevel)
    const local = (u: number) => (u - x / board.width) / (width / board.width)
    assert.equal(local(bounds.x), 0)
    assert.ok(Math.abs(local(bounds.x + bounds.width) - 1) < 1e-13)
    assert.ok(Math.abs(local(left.bounds.x + left.bounds.width) - local(right.bounds.x)) < 1e-13)
    assert.equal(right.sourceRect.x, 1)
  }
})

await test("fits broad views to a bounded level and ignores empty, invalid, or off-board views", () => {
  for (const { source, tileCount } of [{ source: lmc, tileCount: 8 }, { source: gc, tileCount: 12 }]) {
    const wide = planRomanDziTiles(source, full, source.width)
    assert.equal(wide.length, tileCount)
    assert.ok(wide.every(tile => tile.level === 10))
    const tiny = planRomanDziTiles(source, { x: .1, y: .1, width: .001, height: .001 }, source.width * 2)
    assert.ok(tiny.length > 0 && tiny.every(tile => tile.level === source.maxLevel))
    assert.deepEqual(planRomanDziTiles(source, { ...full, x: 2 }, 400), [])
    assert.deepEqual(planRomanDziTiles(source, { ...full, width: 0 }, 400), [])
    assert.deepEqual(planRomanDziTiles(source, full, NaN), [])
  }
})

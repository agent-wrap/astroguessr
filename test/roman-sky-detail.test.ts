import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"
import { Result } from "effect"
import { decodeMosaicBoards } from "../src/mosaic.js"
import { romanDziSource } from "../src/roman-dzi.js"
import { romanCanvasSize, romanSkyTiles, romanTileTriangle } from "../src/roman-sky-detail.js"

const manifest: unknown = JSON.parse(await readFile(new URL("../public/mosaics/boards.json", import.meta.url), "utf8"))
const boards = Result.getOrThrow(decodeMosaicBoards(manifest))

await test("both Roman mosaics progress from the local pyramid to visible native tiles only", () => {
  for (const board of boards) {
    const source = romanDziSource(board)
    assert.ok(source)
    const view = { bounds: { x: .493, y: .499, width: .012, height: .007 }, xDensity: source.width, yDensity: source.height }
    const local = { ...view, xDensity: board.width, yDensity: board.height }
    assert.deepEqual(romanSkyTiles(board, source, local, 1, 1), [])
    const tiles = romanSkyTiles(board, source, view, 1, 1)
    assert.ok(tiles.length && tiles.length <= 24)
    for (const tile of tiles) {
      assert.equal(tile.level, source.maxLevel)
      assert.ok(tile.bounds.x < view.bounds.x + view.bounds.width && tile.bounds.x + tile.bounds.width > view.bounds.x)
      assert.ok(tile.bounds.y < view.bounds.y + view.bounds.height && tile.bounds.y + tile.bounds.height > view.bounds.y)
      assert.equal(tile.sourceRect.x, 1)
      assert.equal(tile.sourceRect.y, 1)
    }
    assert.deepEqual(romanSkyTiles(board, source, { ...view, bounds: { ...view.bounds, x: 2 } }, 1, 1), [])
  }
})

await test("bounds the detail canvas at high DPR without changing normal viewport sizes", () => {
  assert.deepEqual(romanCanvasSize(1280, 633), [1280, 633])
  for (const [width, height] of [[7680, 4320], [16000, 100], [1170, 2532]]) {
    assert.ok(width && height)
    const [w, h] = romanCanvasSize(width, height)
    assert.ok(w * h <= 2_500_000 && w <= 4096 && h <= 4096)
    assert.ok(Math.abs(w * height - h * width) < width + height)
  }
})

await test("maps overlapped source pixel edges to their registered vertices for either winding", () => {
  const a: Parameters<typeof romanTileTriangle>[0] = [30, 10, 1, 1]
  const b: typeof a = [340, 20, 257, 1], c: typeof a = [60, 180, 1, 257]
  for (const triangle of [romanTileTriangle(a, b, c), romanTileTriangle(a, c, b)]) {
    assert.ok(triangle)
    const [m00, m10, m01, m11, dx, dy] = triangle.transform
    for (const [x, y, u, v] of [a, b, c]) {
      assert.ok(Math.abs(x - (dx + m00 * u + m01 * v)) < 1e-10)
      assert.ok(Math.abs(y - (dy + m10 * u + m11 * v)) < 1e-10)
    }
    assert.ok(triangle.clip[0][0] < a[0] && triangle.clip[0][1] < a[1])
  }
  assert.equal(romanTileTriangle(a, b, a), undefined)
})

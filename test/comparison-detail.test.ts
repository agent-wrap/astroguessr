import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile } from "node:fs/promises"
import { Result } from "effect"
import { comparisonDetailCache, comparisonDetailTiles, comparisonTileMesh, visibleComparison } from "../src/comparison-detail.js"
import { decodeMosaicBoards, type MosaicTile } from "../src/mosaic.js"
import { projectComparison } from "../src/sky-comparison.js"

const catalog: unknown = JSON.parse(await readFile(new URL("../public/mosaics/boards.json", import.meta.url), "utf8"))
const decoded = Result.getOrThrow(decodeMosaicBoards(catalog))
const board = decoded[0]
assert.ok(board)
const crop = { x: .38, y: .41, width: .08, height: .06 }
const size: readonly [number, number] = [128, 96]

await test("Roman zoom loads only a bounded parent region mapped through the window's UV", () => {
  const view = { bounds: { x: .2, y: .15, width: .3, height: .4 }, xDensity: 1_600, yDensity: 1_100 }
  const tiles = comparisonDetailTiles({ kind: "mosaic", board, bounds: crop }, view, size, 4096)
  assert.ok(tiles.length > 0 && tiles.length <= 24)
  for (const tile of tiles) {
    assert.match(tile.url, /\/2\//)
    const left = crop.x + tile.bounds.x * crop.width
    const right = left + tile.bounds.width * crop.width
    assert.ok(left < crop.x + .5 * crop.width && right > crop.x + .2 * crop.width)
    assert.ok(tile.width <= 512 && tile.height <= 512)
  }
  assert.deepEqual(comparisonDetailTiles({ kind: "mosaic", board, bounds: crop }, { ...view, xDensity: 90, yDensity: 90 }, size, 4096), [])
})

await test("a crop's tile mesh exactly remaps the parent projection and shares adjoining edges", () => {
  const mesh = projectComparison((u, v) => [u, v],
    { width: 400, height: 400, project: ([u, v]) => [400 * u, 400 * v] }, true).vertices
  const split = .5823
  const a = comparisonTileMesh(mesh, { x: 0, y: 0, width: split, height: 1 })
  const b = comparisonTileMesh(mesh, { x: split, y: 0, width: 1 - split, height: 1 })
  assert.ok(a.length > 0 && b.length > 0)
  function boundary(data: Float32Array, left: number, width: number) {
    let min = Infinity, max = -Infinity
    for (let i = 0; i < data.length; i += 4) {
      const [x, y, u, v] = data.subarray(i, i + 4)
      assert.ok(x !== undefined && y !== undefined && u !== undefined && v !== undefined)
      assert.ok(Math.abs((x + 1) / 2 - (u * width + left)) < 1e-7)
      assert.ok(Math.abs((1 - y) / 2 - v) < 1e-7)
      if (Math.abs((x + 1) / 2 - split) < 1e-7) { min = Math.min(min, y); max = Math.max(max, y) }
    }
    return [min, max]
  }
  assert.deepEqual(boundary(a, 0, split), [-1, 1])
  assert.deepEqual(boundary(b, split, 1 - split), [-1, 1])
})

await test("clipped visibility and GPU limits retain preview instead of loading giant images", () => {
  const mesh = projectComparison((u, v) => [u, v],
    { width: 400, height: 400, project: ([u, v]) => [800 * u - 200, 800 * v - 200] }, true).vertices
  const visible = visibleComparison(mesh, 400, 400)
  assert.ok(visible)
  assert.deepEqual(visible.bounds, { x: .25, y: .25, width: .5, height: .5 })
  assert.deepEqual([visible.xDensity, visible.yDensity], [800, 800])
  const detail = { kind: "image", src: "/detail.webp", width: 4400, height: 4400, bytes: 100_000 } satisfies Parameters<typeof comparisonDetailTiles>[0]
  assert.deepEqual(comparisonDetailTiles(detail, visible, [500, 500], 4096), [])
  assert.equal(comparisonDetailTiles(detail, visible, [500, 500], 8192).length, 1)
})

await test("tile cache limits concurrent loads and releases stale completion after a pause", async () => {
  const requests: { readonly signal: AbortSignal; readonly finish: (v: string) => void }[] = []
  const releases: string[] = []
  let ready: () => void = () => {}
  const started = new Promise<void>(resolve => { ready = resolve })
  const cache = comparisonDetailCache<string>((_tile, signal) => new Promise(finish => {
    requests.push({ signal, finish })
    if (requests.length === 4) ready()
  }), texture => releases.push(texture), () => {})
  const tiles: MosaicTile[] = Array.from({ length: 8 }, (_, i) => ({
    id: String(i), url: String(i), width: 512, height: 512, bounds: { x: 0, y: 0, width: 1, height: 1 },
  }))
  cache.select(tiles)
  await started
  assert.equal(requests.length, 4)
  cache.select([])
  assert.ok(requests.every(r => r.signal.aborted))
  requests.forEach(r => r.finish("stale"))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(releases.length, 4)
  assert.deepEqual(cache.selected(), [])
  assert.equal(requests.length, 4)
  cache.clear()
})

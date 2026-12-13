import { expectFailure, expectSuccess } from "./result.js"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import test from "node:test"
import { decodeMosaicBoards, mosaicSearchArea, mosaicTiles, type MosaicRound, sampleMosaicRound, scoreMosaic } from "../src/mosaic"

const url = new URL("../public/mosaics/boards.json", import.meta.url)
const text = await readFile(url, "utf8")
const boards = expectSuccess(decodeMosaicBoards(JSON.parse(text)))

await test("version, unique board IDs and the packaged crop geometry are checked", () => {
  expectFailure(decodeMosaicBoards({ version: 1, boards }))
  const [first, ...rest] = boards
  assert.ok(first)
  expectFailure(decodeMosaicBoards({ version: 2, boards: [first, first] }))
  expectFailure(decodeMosaicBoards({
    version: 2, boards: [{ ...first, imagePath: "../escape.webp" }, ...rest],
  }))
  expectFailure(decodeMosaicBoards({
    version: 2, boards: [{ ...first, crops: [[first.width, 0, 400, 300], ...first.crops.slice(1)] }, ...rest],
  }))
  expectFailure(decodeMosaicBoards({
    version: 2, boards: [{ ...first, crops: first.crops.concat(first.crops.slice(0, 1)) }, ...rest],
  }))
})

await test("manifest and each independently loadable WebP stay within the asset budget", async () => {
  assert.ok(Buffer.byteLength(text) < 12 * 1024)
  for (const board of boards) {
    const file = await readFile(new URL(`../public/${board.imagePath}`, import.meta.url))
    assert.ok(file.length <= 420 * 1024)
    assert.equal(file.toString("ascii", 8, 12), "WEBP")
    assert.equal(file.toString("ascii", 12, 16), "VP8 ")
    assert.equal(file.readUInt16LE(26) & 0x3fff, board.overview.width)
    assert.equal(file.readUInt16LE(28) & 0x3fff, board.overview.height)
  }
})

await test("viewports select only intersecting tiles, with consistent detail coordinates and bounded fan-out", async () => {
  for (const board of boards) {
    const whole = { x: 0, y: 0, width: 1, height: 1 }
    assert.deepEqual(mosaicTiles(board, whole, board.overview.width), [])
    assert.deepEqual(mosaicTiles(board, whole, board.width * 2), [])
    assert.deepEqual(mosaicTiles(board, { ...whole, x: 2 }, board.width * 2), [])
    const round = expectSuccess(sampleMosaicRound(board, "tiles", 6))
    const medium = mosaicTiles(board, round.bounds, board.overview.width + 1)
    const detail = mosaicTiles(board, round.bounds, board.width * 2)
    assert.ok(medium.length > 0 && medium.length < detail.length && detail.length <= 24)
    assert.ok(medium.every(t => t.id.startsWith(`${board.id}/1/`)))
    assert.ok(detail.every(t => t.id.startsWith(`${board.id}/2/`)))
    let covered = 0
    for (const tile of detail) {
      const { x, y, width, height } = tile.bounds
      assert.ok(Math.abs(width * board.width - tile.width) < 1e-8)
      assert.ok(Math.abs(height * board.height - tile.height) < 1e-8)
      const dx = Math.min(x + width, round.bounds.x + round.bounds.width) - Math.max(x, round.bounds.x)
      const dy = Math.min(y + height, round.bounds.y + round.bounds.height) - Math.max(y, round.bounds.y)
      assert.ok(dx > 0 && dy > 0)
      covered += dx * dy
    }
    assert.ok(Math.abs(covered - round.bounds.width * round.bounds.height) < 1e-12)
    const [edge] = mosaicTiles(board, { x: 1 - 1 / board.width, y: 1 - 1 / board.height,
      width: 1 / board.width, height: 1 / board.height }, board.width)
    assert.ok(edge)
    const file = await readFile(new URL(`../public${edge.url}`, import.meta.url))
    assert.ok(file.length <= 160 * 1024)
    assert.equal(file.toString("ascii", 12, 16), "VP8 ")
    assert.equal(file.readUInt16LE(26) & 0x3fff, edge.width)
    assert.equal(file.readUInt16LE(28) & 0x3fff, edge.height)
    assert.ok(Math.abs(edge.bounds.x + edge.bounds.width - 1) < 1e-12)
    assert.ok(Math.abs(edge.bounds.y + edge.bounds.height - 1) < 1e-12)
  }
})

await test("seeded assistance nests all three search areas without revealing the crop center", () => {
  for (const board of boards) {
    let shifted = 0
    for (let i = 0; i < board.crops.length; i++) {
      const round = expectSuccess(sampleMosaicRound(board, "search-geometry", i))
      const easy = mosaicSearchArea(round, "Easy", "one")
      const medium = mosaicSearchArea(round, "Medium", "one")
      const hard = mosaicSearchArea(round, "Hard", "one")
      const hardcore = mosaicSearchArea(round, "Hardcore", "one")
      assert.deepEqual(hardcore, { x: 0, y: 0, width: 1, height: 1 })
      assert.deepEqual(mosaicSearchArea(round, "Easy", "one"), easy)
      assert.ok(easy.width * easy.height < medium.width * medium.height)
      assert.ok(medium.width * medium.height < hard.width * hard.height)
      assert.ok(hard.width * hard.height < 1)
      for (const [small, large] of [[round.bounds, easy], [easy, medium], [medium, hard], [hard, hardcore]]) {
        assert.ok(small && large)
        assert.ok(small.x >= large.x && small.y >= large.y)
        assert.ok(small.x + small.width <= large.x + large.width + 1e-12)
        assert.ok(small.y + small.height <= large.y + large.height + 1e-12)
      }
      const other = mosaicSearchArea(round, "Easy", "two")
      if (Math.abs(easy.x - other.x) + Math.abs(easy.y - other.y) > .001) shifted++
      assert.ok(Math.abs(easy.x + easy.width / 2 - round.center[0]) +
        Math.abs(easy.y + easy.height / 2 - round.center[1]) > 1e-12)
    }
    assert.ok(shifted > board.crops.length / 2)
  }
})

await test("seeds span the photographed field and sample without replacement through each cycle", () => {
  for (const board of boards) {
    const n = board.crops.length
    const sample = (seed: string, i: number) => expectSuccess(sampleMosaicRound(board, seed, i))
    for (const seed of ["roman", "other-seed", "✨", ""]) {
      const rounds = Array.from({ length: n * 3 }, (_, i) => sample(seed, i))
      assert.deepEqual(sample(seed, n + 3), rounds[n + 3])
      for (let cycle = 0; cycle < 3; cycle++) {
        const slice = rounds.slice(cycle * n, (cycle + 1) * n)
        assert.equal(new Set(slice.map(r => r.id)).size, n)
        assert.ok(new Set(slice.map(r => r.crop.width)).size >= 3)
        assert.ok(slice.some(r => r.center[0] < .3))
        assert.ok(slice.some(r => r.center[0] > .7))
        assert.ok(slice.some(r => r.center[1] < .3))
        assert.ok(slice.some(r => r.center[1] > .7))
        if (cycle > 0) assert.notEqual(rounds[cycle * n - 1]?.id, slice[0]?.id)
      }
    }
    assert.ok(new Set(Array.from({ length: 32 }, (_, i) => sample(`run-${i}`, 0).id)).size >= 20)
    expectFailure(sampleMosaicRound(board, "seed", -1), RangeError)
    expectFailure(sampleMosaicRound(board, "seed", 1.5), RangeError)
  }
})

await test("exact image-pixel bounds map to the hit area, with isotropic pixel misses", () => {
  for (const board of boards) {
    const round = expectSuccess(sampleMosaicRound(board, "geometry-check", 7))
    const { x, y, width, height } = round.crop
    const cx = x + width / 2
    const cy = y + height / 2
    const score = (px: number, py: number) => expectSuccess(scoreMosaic(round, [px / board.width, py / board.height]))
    assert.deepEqual(round.center, [cx / board.width, cy / board.height])
    assert.deepEqual(Object.values(round.bounds), [x / board.width, y / board.height, width / board.width, height / board.height])
    assert.deepEqual(score(cx, cy), { inside: true, points: 5000, missInCrops: 0, missPixels: 0 })
    for (const px of [x, x + width]) {
      for (const py of [y, y + height]) assert.equal(score(px, py).points, 5000)
    }
    assert.equal(score(x - 1, cy).inside, false)
    assert.equal(score(x + width + 1, cy).inside, false)
    assert.equal(score(cx, y - 1).inside, false)
    assert.equal(score(cx, y + height + 1).inside, false)
    const near = score(x - 1, cy)
    const far = score(0, cy)
    assert.ok(near.points < 5000 && near.points > far.points && far.points >= 0)
    assert.ok(Math.abs(near.missPixels - (width / 2 + 1)) < 1e-8)
    assert.ok(Math.abs(score(cx, y).missPixels - height / 2) < 1e-8)
    assert.ok(Math.abs(near.missInCrops - (width / 2 + 1) / Math.sqrt(width * height)) < 1e-8)
    expectFailure(scoreMosaic(round, [NaN, 0]), RangeError)
    expectFailure(scoreMosaic(round, [1, -0.01]), RangeError)
  }
})

await test("the same safe windows produce distinct inset clues across later cycles and seeds", () => {
  for (const board of boards) {
    const count = board.crops.length
    const sampleCycle = (seed: string, cycle: number) => {
      const shifted = new Map<number, MosaicRound>()
      for (let offset = 0; offset < count; offset++) {
        const round = expectSuccess(sampleMosaicRound(board, seed, cycle * count + offset))
        const { x, y, width, height } = round.crop
        const windows = board.crops.flatMap(([wx, wy, ww, wh], index) => {
          if (x >= wx && y >= wy && x + width <= wx + ww && y + height <= wy + wh) return [{ index, ww }]
          return []
        })
        assert.equal(windows.length, 1)
        const [window] = windows
        assert.ok(window)
        assert.ok(!shifted.has(window.index), "each window appears only once in the cycle")
        shifted.set(window.index, round)
        assert.ok(width >= 0.86 * window.ww && width <= 0.96 * window.ww)
        assert.ok([x, y, width, height].every(Number.isInteger))
        assert.equal(width * 3, height * 4)
        assert.deepEqual(round.bounds, {
          x: x / board.width, y: y / board.height, width: width / board.width, height: height / board.height,
        })
        assert.equal(expectSuccess(scoreMosaic(round, round.center)).points, 5000)
        assert.equal(expectSuccess(scoreMosaic(round, [(x - 1) / board.width, round.center[1]])).inside, false)
      }
      return shifted
    }

    const later = sampleCycle("inset-replay", 3)
    assert.deepEqual(sampleCycle("inset-replay", 3), later)
    for (const comparison of [sampleCycle("inset-replay", 4), sampleCycle("new-run", 3)]) {
      let shiftedX = 0
      let shiftedY = 0
      let resized = 0
      for (const [index, { crop }] of later) {
        const next = comparison.get(index)
        assert.ok(next)
        if (Math.abs(next.crop.x - crop.x) >= 4) shiftedX++
        if (Math.abs(next.crop.y - crop.y) >= 4) shiftedY++
        if (Math.abs(next.crop.width - crop.width) >= 4) resized++
      }
      assert.ok(shiftedX > count / 2 && shiftedY > count / 2 && resized > count / 2)
    }
  }
})

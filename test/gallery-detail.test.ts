import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { decodeCatalog } from "../src/catalog.js"
import { galleryDetail } from "../src/gallery-detail.js"
import { imageRegistrations } from "../src/observation-registration-data.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"
import { expectSuccess } from "./result.js"

const base = "/astroguessr/"
const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"))
const canonical = expectSuccess(decodeCatalog(read("../public/rounds.json")))
const catalog = expectSuccess(mergeSupplementalCatalog(read("../public/supplemental-rounds.json"), canonical))
const expected = new Map([
  ["64405c0691d6", [4096, 2544]], ["a875e8e469f9", [4096, 2445]],
  ["70a07c6e89ab", [4096, 2704]], ["9a65ff4969d3", [4096, 2774]],
  ["de8cd1f63d53", [4096, 4531]], ["d2904d391167", [4096, 4283]],
  ["79b8e5f5f4c6", [14557, 8418]], ["4c3c6aa26233", [14575, 8441]],
  ["5738dca561d4", [4833, 4501]], ["f2e6bb924a13", [6780, 7071]],
  ["703095ee9c26", [7857, 7462]], ["5588ea1403ba", [4633, 3590]],
  ["60889484d1ae", [8919, 6683]], ["euclid-ic342", [4400, 4400]],
  ["euclid-ngc6744", [4400, 4400]],
])

function checkWebP(url: string, width: number, height: number) {
  assert.ok(url.startsWith(`${base}gallery-detail/`))
  const bytes = readFileSync(new URL(`../public/${url.slice(base.length)}`, import.meta.url))
  assert.equal(bytes.toString("ascii", 8, 16), "WEBPVP8 ")
  assert.deepEqual([bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff], [width, height])
  return bytes.length
}

await test("only audited static originals receive local higher-resolution Gallery detail", () => {
  const originalOnly = "f2e6bb924a13"
  assert.equal(imageRegistrations.some(record => record.id === originalOnly), false)
  assert.deepEqual(catalog.filter(row => galleryDetail(row, base)).map(row => row.id).sort(), [...expected.keys()].sort())
  for (const row of catalog) {
    const detail = galleryDetail(row, base)
    if (!detail) continue
    const native = detail.kind === "image" && detail || detail.kind === "tiles" && detail.levels.at(-1)
    assert.ok(native && native.width > row.imageWidth)
    assert.deepEqual([native.width, native.height], expected.get(row.id))
    assert.equal(imageRegistrations.some(record => record.id === row.id), row.id !== originalOnly)
    assert.equal(galleryDetail({ ...row, source: "changed" }, base), undefined)
    assert.equal(galleryDetail({ ...row, image: "changed" }, base), undefined)
    assert.equal(galleryDetail({ ...row, telescope: "changed" }, base), undefined)
    assert.equal(galleryDetail({ ...row, compactWidth: row.compactWidth + 1 }, base), undefined)
    assert.equal(galleryDetail({ ...row, imageWidth: row.imageWidth + 1 }, base), undefined)
  }
})

await test("each variant preserves the whole extent with bounded textures and no padded edge tiles", () => {
  let tiled = 0
  for (const row of catalog) {
    const detail = galleryDetail(row, base)
    if (!detail) continue
    if (detail.kind === "image") {
      assert.equal(checkWebP(detail.src, detail.width, detail.height), detail.bytes)
      assert.ok(Math.max(detail.width, detail.height) <= 3072)
      assert.ok(detail.width * detail.height <= 8_000_000)
      continue
    }
    tiled++
    let previousLongest = 0
    for (const { width, height, tiles } of detail.levels) {
      const longest = Math.max(width, height)
      assert.ok(longest > previousLongest)
      previousLongest = longest
      assert.equal(tiles.length, Math.ceil(width / 512) * Math.ceil(height / 512))
      const positions = new Set<string>()
      for (const tile of tiles) {
        const { x, y, width: u, height: v } = tile.bounds
        assert.equal(tile.url, `${base}${tile.id}`)
        assert.ok(tile.width > 0 && tile.height > 0 && tile.width <= 512 && tile.height <= 512)
        assert.ok(x >= 0 && y >= 0 && x + u <= 1 + 1e-15 && y + v <= 1 + 1e-15)
        const originX = Math.round(x * width), originY = Math.round(y * height)
        assert.ok(Math.abs(x * width - originX) < 1e-9 && originX % 512 === 0)
        assert.ok(Math.abs(y * height - originY) < 1e-9 && originY % 512 === 0)
        assert.equal(u, tile.width / width)
        assert.equal(v, tile.height / height)
        assert.deepEqual([tile.width, tile.height], [Math.min(width - originX, 512), Math.min(height - originY, 512)])
        positions.add(`${originX},${originY}`)
        assert.ok(checkWebP(tile.url, tile.width, tile.height) < 280_000)
      }
      assert.equal(positions.size, tiles.length)
    }
  }
  assert.equal(tiled, 15)
})

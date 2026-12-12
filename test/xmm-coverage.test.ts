import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { gunzipSync } from "node:zlib"
import { offset, separation } from "../src/astro.js"
import type { Point } from "../src/catalog.js"
import { coverageRadius, loadXmmCoverage, xmmOutside } from "../src/xmm-coverage.js"

const coverage = gunzipSync(readFileSync(new URL("../public/xmm-coverage.bin", import.meta.url)))

await test("XMM footprint proof never hides the known boundary or a covered pointing", () => {
  assert.equal(coverage.byteLength, 720 * 361)
  assert.equal(xmmOutside(coverage, [10, 0], .15), true)
  assert.equal(xmmOutside(coverage, [10, 0], 1), false)
  assert.equal(xmmOutside(coverage, [10, .46], .15), false)
  assert.equal(xmmOutside(coverage, [187.2779, 2.0524], .001), false)
  assert.equal(xmmOutside(coverage, [370, 0], .15), true)
  assert.equal(xmmOutside(coverage, [10, 0], Number.NaN), false)
})

await test("gnomonic coverage retains the farthest corner with RA wrap, polar and rolled views", () => {
  for (const center of [[359.99, 0], [15, 89.9]] satisfies readonly Point[]) {
    for (const rotation of [0, Math.PI / 4, -Math.PI / 2]) {
      const unproject = (x: number, y: number) => {
        const east = (x - 60) / 1000, north = (50 - y) / 1000
        return offset(center, east * Math.cos(rotation) - north * Math.sin(rotation),
          east * Math.sin(rotation) + north * Math.cos(rotation))
      }
      const radius = coverageRadius("TAN", center, [120, 100], unproject)
      assert.ok(radius !== undefined)
      for (const point of [[0, 0], [0, 100], [120, 100], [120, 0], [60, 25]] satisfies readonly Point[]) {
        assert.ok(radius > separation(center, unproject(...point)))
      }
    }
  }
})

await test("projection clipping cannot authorize hiding a survey", () => {
  assert.equal(coverageRadius("AIT", [0, 0], [100, 100], () => undefined), undefined)
  assert.equal(coverageRadius("TAN", [0, 0], [100, 100], () => [75, 0]), undefined)
  assert.equal(coverageRadius("MOL", [0, 0], [100, 100], () => [0, 0]), undefined)
})

await test("the Hammer bound exceeds every point in a rectangular image", () => {
  const maxX = .07, maxY = .10
  const unproject = (px: number, py: number): Point => {
    const x = maxX * (px / 50 - 1), y = maxY * (1 - py / 50)
    const z = Math.sqrt(1 - (x / 4) ** 2 - (y / 2) ** 2)
    const lon = 2 * Math.atan2(z * x, 2 * (2 * z * z - 1))
    return [lon * 180 / Math.PI, Math.asin(z * y) * 180 / Math.PI]
  }
  const radius = coverageRadius("AIT", [0, 0], [100, 100], unproject)
  assert.ok(radius !== undefined && radius < 8)
  for (let y = 0; y <= 100; y += 5) {
    for (let x = 0; x <= 100; x += 5) {
      assert.ok(separation([0, 0], unproject(x, y)) < radius)
    }
  }
})

await test("a changed provider MOC cannot suppress newly covered data", async () => {
  const compressed = readFileSync(new URL("../public/xmm-coverage.bin", import.meta.url))
  const requests: string[] = []
  const transport: typeof fetch = input => {
    const url = String(input)
    requests.push(url)
    if (url.endsWith("Moc.fits")) return Promise.resolve(new Response("different provider revision"))
    return Promise.resolve(new Response(new Uint8Array(compressed)))
  }
  assert.equal(await loadXmmCoverage(transport, "https://example.com/xmm", "/xmm-coverage.bin", AbortSignal.timeout(3000)), undefined)
  assert.deepEqual(requests, ["https://example.com/xmm/Moc.fits", "/xmm-coverage.bin"])
})

await test("coverage transport errors leave the native layer visible", async () => {
  const transport: typeof fetch = () => Promise.reject(new Error("Network unavailable"))
  assert.equal(await loadXmmCoverage(transport, "https://example.com/xmm", "/xmm-coverage.bin", AbortSignal.timeout(3000)), undefined)
})

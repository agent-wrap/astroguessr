import assert from "node:assert/strict"
import { test } from "node:test"
import type { Point } from "../src/catalog.js"
import { projectComparison, type ComparisonPlacement } from "../src/sky-comparison.js"

const uv: ComparisonPlacement = (u, v) => [u, v]
const width = 800, height = 600
const linear = ([u, v]: Point): Point => [100 + u * 460, 120 + v * 300]
function vertices(data: Float32Array) {
  const result: { pixel: Point; uv: Point }[] = []
  for (let i = 0; i < data.length; i += 4) {
    const [x, y, u, v] = data.subarray(i, i + 4)
    if (x !== undefined && y !== undefined && u !== undefined && v !== undefined) {
      result.push({ pixel: [(x + 1) * width / 2, (1 - y) * height / 2], uv: [u, v] })
    }
  }
  return result
}

await test("top-left outer-edge coordinates are shared by the outline and image", () => {
  const frame = { width, height, project: linear }
  const on = projectComparison(uv, frame, true)
  const off = projectComparison(uv, frame, false)
  const samples = vertices(on.vertices)
  assert.equal(samples.length, 4 * 4 * 4 * 3)
  assert.equal(off.vertices.length, 0)
  assert.equal(off.outline, on.outline)
  assert.match(on.outline, /^M100,120L215,120/)
  assert.match(on.outline, /L560,420/)
  for (const { pixel: [x, y], uv: [u, v] } of samples) {
    assert.ok(Math.abs(x - (100 + 460 * u)) < 1e-4)
    assert.ok(Math.abs(y - (120 + 300 * v)) < 1e-4)
  }
})

await test("draws both sides of a discontinuity but never a connecting triangle or outline", () => {
  const project = ([u, v]: Point): Point => {
    if (u < .513) return [10 + u * 100, 100 + v * 300]
    return [740 + u * 100, 100 + v * 300]
  }
  const { vertices: data, outline } = projectComparison(uv, { width: 900, height, project }, true)
  assert.ok(data.length > 100)
  const edgeXs = [...outline.matchAll(/[ML]([0-9.]+),/g)].map(match => Number(match[1]))
  assert.ok(edgeXs.some(x => x < 70) && edgeXs.some(x => x > 780))
  for (let i = 0; i < data.length; i += 12) {
    const triangle = [data[i], data[i + 4], data[i + 8]]
    assert.ok(triangle.every(x => x !== undefined && x < -.7) || triangle.every(x => x !== undefined && x > .6))
  }
  for (let i = 0; i + 1 < edgeXs.length; i += 2) {
    assert.ok(Math.abs((edgeXs[i] ?? 0) - (edgeXs[i + 1] ?? 0)) < 100)
  }
})

await test("offscreen and invalid projections clear the visible geometry on the same draw", () => {
  const away = projectComparison(uv, { width, height, project: () => [width + 5, 30] }, true)
  const invalid = projectComparison(uv, { width, height, project: () => [NaN, 30] }, true)
  for (const result of [away, invalid]) {
    assert.equal(result.vertices.length, 0)
    assert.equal(result.outline, "")
  }
})

await test("curved projection subdivides the footprint and uses exact registered samples", () => {
  const project = ([u, v]: Point): Point => [80 + 600 * u, 110 + 250 * v + 300 * u * (1 - u)]
  const result = projectComparison(uv, { width, height, project }, true)
  const samples = vertices(result.vertices)
  assert.ok(samples.length > 4 * 4 * 4 * 3)
  assert.match(result.outline, /M80,110L117.5,127.578125/)
  for (const { pixel: [x, y], uv: coordinates } of samples) {
    const [expectedX, expectedY] = project(coordinates)
    assert.ok(Math.abs(x - expectedX) < 1e-4 && Math.abs(y - expectedY) < 1e-4)
  }
})

await test("deep zoom retains the visible textured interior instead of dropping curved cells at the subdivision limit", () => {
  const mid = .63
  let probes = 0
  const project = ([u, v]: Point): Point => {
    probes++
    return [400 + 2e7 * (u - mid) * (1 + .08 * (v - mid)), 300 + 1.4e7 * (v - mid)]
  }
  const result = projectComparison(uv, { width, height, project }, true)
  assert.ok(result.vertices.length > 0)
  assert.equal(result.outline, "")
  assert.ok(probes < 1_500, `offscreen subdivisions ran ${probes} projections`)
})

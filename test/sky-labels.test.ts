import assert from "node:assert/strict"
import { test } from "node:test"
import type { Point } from "../src/catalog.js"
import { greatCircle } from "../src/sky-geometry.js"
import constellationData from "../src/sky-label-data/constellations.json"
import galaxyData from "../src/sky-label-data/galaxies.json"
import starData from "../src/sky-label-data/stars.json"
import { layoutSkyLabels, traceConstellationEdge, type SkyLabelProjection } from "../src/sky-labels.js"

function checkCoordinates({ ra, dec }: { ra: number; dec: number }) {
  assert.ok(Number.isFinite(ra) && ra >= 0 && ra < 360)
  assert.ok(Number.isFinite(dec) && Math.abs(dec) <= 90)
}

await test("catalogs retain unique IDs, valid J2000 degrees, and attributed subsets", () => {
  for (const dataset of [starData, constellationData, galaxyData]) {
    assert.equal(dataset.license, "CC-BY-SA-4.0")
    assert.equal(dataset.credits, "sky-credits.txt")
    assert.ok(dataset.rows.length > 80)
    assert.equal(new Set(dataset.rows.map(({ id }) => id)).size, dataset.rows.length)
    for (const row of dataset.rows) {
      assert.ok(row.name.length > 0)
      checkCoordinates(row)
    }
  }
  assert.equal(constellationData.rows.length, 88)
  assert.equal(constellationData.rows.reduce((sum, figure) => sum + figure.edges.length, 0), 695)
  for (const figure of constellationData.rows) {
    assert.ok(figure.radius > 0 && figure.edges.length > 0)
    for (const vertex of figure.vertices) checkCoordinates(vertex)
    for (const [a, b] of figure.edges) {
      assert.ok(a !== undefined && b !== undefined && a !== b &&
        Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b >= 0 &&
        a < figure.vertices.length && b < figure.vertices.length)
    }
    assert.equal(Object.hasOwn(figure, "ly"), false)
  }
})

await test("bright named landmarks agree with known positions and rounded distances", () => {
  const sirius = starData.rows.find(row => row.id === "HIP 32349")
  assert.ok(sirius)
  assert.equal(sirius.name, "Sirius")
  assert.ok(Math.abs(sirius.ra - 101.287) < 0.001)
  assert.ok(Math.abs(sirius.dec - (-16.716)) < 0.001)
  assert.equal(sirius.ly, 8.6)
  assert.equal(starData.rows.find(row => row.name === "Betelgeuse")?.ly, null)
  const andromeda = galaxyData.rows.find(row => row.id === "M31")
  assert.ok(andromeda)
  assert.equal(andromeda.name, "Andromeda Galaxy")
  assert.ok(Math.abs(andromeda.ra - 10.685) < 0.001)
  assert.ok(Math.abs(andromeda.dec - 41.269) < 0.001)
  assert.equal(andromeda.ly, 2_500_000)
  assert.equal(galaxyData.rows.filter(row => row.ly !== null).length, 7)
})

const measure = (_kind: string, text: string) => text.length * 6
const all = { stars: true, constellations: true, galaxies: true }
const starsOnly = { stars: true, constellations: false, galaxies: false }

function sampleFrame(horizontalFov: number, project: SkyLabelProjection["project"]): SkyLabelProjection {
  return { width: 610, height: 400, horizontalFov, project }
}

await test("wide sky makes room for all layers, while closer zoom adds less prominent objects", () => {
  const project: SkyLabelProjection["project"] = point => {
    if (Math.abs(point[0] - 101.287) < 0.001) return [150, 180]
    if (Math.abs(point[0] - 158.759) < 0.001) return [200, 80]
    if (Math.abs(point[0] - 213.915) < 0.001) return [100, 300]
    if (Math.abs(point[0] - 190.415) < 0.001 && Math.abs(point[1] - (-1.449)) < 0.001) return [450, 240]
    if (Math.abs(point[0] - 10.685) < 0.001) return [400, 90]
    return undefined
  }
  const wide = layoutSkyLabels(sampleFrame(195, project), all, [], measure)
  const names = wide.map(label => label.candidate.name)
  assert.ok(names.includes("Hydra"))
  assert.ok(names.includes("Sirius"))
  assert.ok(names.includes("Andromeda Galaxy"))
  assert.ok(!names.includes("Porrima"))
  const closer = layoutSkyLabels(sampleFrame(65, project), starsOnly, [], measure)
  assert.ok(closer.some(label => label.candidate.name === "Porrima"))
  const near = layoutSkyLabels(sampleFrame(6, project), starsOnly, [], measure)
  assert.ok(near.some(label => label.candidate.name === "Porrima"))
  assert.equal(near.find(label => label.candidate.name === "Sirius")?.detail, "RA 101.29°  Dec -16.72°  ~8.6 ly")
})

await test("a bright galaxy fades in as the field narrows; wide landmarks stay opaque", () => {
  const project: SkyLabelProjection["project"] = ([ra]) => {
    if (Math.abs(ra - 10.685) < 0.001) return [185, 100]
    if (Math.abs(ra - 3.723) < 0.001) return [330, 180]
    return undefined
  }
  const layers = { stars: false, constellations: false, galaxies: true }
  const wide = layoutSkyLabels(sampleFrame(300, project), layers, [], measure)
  assert.deepEqual(wide.map(({ candidate, opacity }) => [candidate.name, opacity]), [["Andromeda Galaxy", 1]])
  const transition = layoutSkyLabels(sampleFrame(210, project), layers, [], measure)
  const fainter = transition.find(({ candidate }) => candidate.name === "NGC 55")
  assert.ok(fainter && fainter.opacity >= 0.28 && fainter.opacity < 1)
  const closer = layoutSkyLabels(sampleFrame(180, project), layers, [], measure)
  assert.equal(closer.find(({ candidate }) => candidate.name === "NGC 55")?.opacity, 1)
})

await test("layer switches, viewport bounds, overlap rejection and small previews", () => {
  const frame = sampleFrame(45, () => [300, 200])
  assert.equal(layoutSkyLabels(frame, all, [], measure).length, 1)
  const exclusion = { x: 270, y: 170, width: 60, height: 60 }
  assert.equal(layoutSkyLabels(frame, all, [exclusion], measure).length, 0)
  assert.equal(layoutSkyLabels({ ...frame, width: 160 }, all, [], measure).length, 0)
  assert.equal(layoutSkyLabels(sampleFrame(20, () => [-5, 200]), all, [], measure).length, 0)
  assert.equal(layoutSkyLabels(sampleFrame(20, () => [NaN, 200]), all, [], measure).length, 0)
  const noLayers = { stars: false, constellations: false, galaxies: false }
  assert.equal(layoutSkyLabels(frame, noLayers, [], measure).length, 0)
  const galaxies = layoutSkyLabels(frame, { ...noLayers, galaxies: true }, [], measure)
  assert.equal(galaxies.length, 1)
  assert.equal(galaxies[0]?.candidate.kind, "galaxy")
})

await test("constellation lines do not bridge a wrapped projection seam", () => {
  const edge = greatCircle([178, 0], [182, 0])
  const wrapped = sampleFrame(330, ([ra]) => {
    if (ra < 180) return [300 + ra * 1.6, 200]
    return [300 + (ra - 360) * 1.6, 200]
  })
  const paths: Point[][] = []
  traceConstellationEdge(wrapped, edge, (...points) => paths.push(points))
  assert.ok(paths.some(path => path.every(([x]) => x < 20)))
  assert.ok(paths.some(path => path.every(([x]) => x > 580)))
  assert.ok(paths.every(path => Math.max(...path.map(([x]) => x)) - Math.min(...path.map(([x]) => x)) < 10))
  const clipped: Point[][] = []
  traceConstellationEdge(sampleFrame(40, ([ra]) => {
    if (ra > 180) return undefined
    return [300 + (ra - 180) * 15, 200]
  }), edge, (...points) => clipped.push(points))
  assert.ok(clipped.length > 0)
  assert.ok(clipped.every(path => path.every(([x]) => x <= 300)))
})

await test("a deep field clips a long constellation edge even when both stars are offscreen", () => {
  const edge = greatCircle([20, 0], [40, 0])
  const frame = sampleFrame(0.01, ([ra, dec]) => [305 + (ra - 26.183) * 61000, 200 - dec * 61000])
  const paths: Point[][] = []
  traceConstellationEdge(frame, edge, (...points) => paths.push(points))
  const xs = paths.flatMap(path => path.map(([x]) => x))
  assert.ok(xs.length > 0)
  assert.ok(xs.every(x => x >= 0 && x <= 610))
  assert.ok(Math.min(...xs) < 1e-6 && Math.max(...xs) > 610 - 1e-6)
})

await test("a deep polar field uses the world center when all initial samples are unprojectable", () => {
  const edge = greatCircle([0, 85], [180, 70])
  let projections = 0
  const frame: SkyLabelProjection = {
    ...sampleFrame(0.01, ([ra, dec]) => {
      projections++
      const distance = 90 - dec
      if (distance > 0.007) return undefined
      const turn = ra * Math.PI / 180
      return [305 + distance * 61000 * Math.cos(turn), 200 + distance * 61000 * Math.sin(turn)]
    }),
    center: [0, 90],
  }
  const paths: Point[][] = []
  traceConstellationEdge(frame, edge, (...points) => paths.push(points))
  const xs = paths.flatMap(path => path.map(([x]) => x))
  assert.ok(xs.every(x => x >= 0 && x <= 610))
  assert.ok(Math.min(...xs) < 1e-5 && Math.max(...xs) > 610 - 1e-5)
  assert.ok(projections > 0 && projections < 32)
  projections = 0
  traceConstellationEdge({ ...frame, center: [90, 0] }, edge, () => assert.fail("invisible edge"))
  assert.equal(projections, 0)
})

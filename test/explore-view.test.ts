import assert from "node:assert/strict"
import test from "node:test"
import { decodeExploreView, defaultExploreView, encodeExploreView, type ExploreView } from "../src/explore-view.js"
import { ProjectionId, SurveyId } from "../src/sky-preferences.js"
import { defaultSurveyFilters } from "../src/survey-filters.js"

const shared: ExploreView = {
  camera: { center: [83.8221234567, -5.3911123456], horizontalFov: .00015, roll: -37.39123, projection: "TAN" },
  overlays: {
    surveys: [
      { id: "xmm", enabled: false, opacity: .41 },
      { id: "dss2", enabled: true, opacity: 0 },
      { id: "panstarrs", enabled: true, opacity: .73 },
    ],
    layers: { stars: false, constellations: true, galaxies: true, simbad: true, grid: false },
    gridOpacity: .62, projection: "TAN",
  },
  solo: "panstarrs", marker: [359.9998, -88.375], inspector: "surveys", expandedSurveys: ["panstarrs", "xmm"], cameraOpen: true,
  filters: defaultSurveyFilters,
}

await test("a shared Explore view keeps every disclosure and inactive setting", () => {
  const query = encodeExploreView(shared)
  assert.match(query, /^v=1&s=/)
  assert.deepEqual(decodeExploreView(`?${query}`), shared)
  const parsed = decodeExploreView(query)
  assert.ok(parsed)
  assert.equal(encodeExploreView(parsed), query)
  assert.deepEqual(decodeExploreView(encodeExploreView(defaultExploreView)), defaultExploreView)
  assert.equal(decodeExploreView(""), undefined)
})

await test("Explore links stay canonical across projections, poles, tiny fields, and user-reordered stacks", () => {
  for (const projection of ProjectionId.literals) {
    for (const angle of [-720, -180.00000000002, 0, 179.99999999999, 359.999999999999, 720]) {
      const camera = { ...shared.camera, projection, roll: angle, center: [angle, 90] } satisfies ExploreView["camera"]
      const query = encodeExploreView({ ...shared, camera, overlays: {
        ...shared.overlays,
        surveys: [...SurveyId.literals].reverse().map((id, i) => ({ id, enabled: i % 2 === 0, opacity: i / 10 })),
      } })
      assert.ok(query.length < 4096)
      const value = decodeExploreView(query)
      assert.ok(value)
      assert.equal(value.camera.projection, projection)
      assert.equal(value.overlays.projection, projection)
      assert.equal(value.camera.horizontalFov, .00015)
      assert.equal(value.camera.center[1], 90)
      assert.ok(value.camera.center[0] >= 0 && value.camera.center[0] < 360)
      assert.ok(value.camera.roll >= -180 && value.camera.roll < 180)
      assert.deepEqual(value.overlays.surveys.map(({ id }) => id), [...SurveyId.literals].reverse())
      assert.equal(encodeExploreView(value), query)
    }
  }
})

await test("invalid or unsupported Explore links fail as a whole", () => {
  const valid = encodeExploreView(shared)
  assert.equal(decodeExploreView(valid.replace("v=1", "v=2")), undefined)
  assert.equal(decodeExploreView(valid + "&v=1"), undefined)
  assert.equal(decodeExploreView(valid + "&url=https://example.test/sky"), undefined)
  assert.equal(decodeExploreView("v=1&s=%"), undefined)
  assert.equal(decodeExploreView("v=1&s=" + "x".repeat(4096)), undefined)
  for (const value of [
    { ...shared, camera: { ...shared.camera, center: [0, -91] } },
    { ...shared, camera: { ...shared.camera, horizontalFov: 200 } },
    { ...shared, camera: { ...shared.camera, roll: "Infinity" } },
    { ...shared, camera: { ...shared.camera, center: [0, 0, 0] } },
    { ...shared, overlays: { ...shared.overlays, projection: "AIT" } },
    { ...shared, overlays: { ...shared.overlays, gridOpacity: 1.01 } },
    { ...shared, overlays: { ...shared.overlays, surveys: [...shared.overlays.surveys, ...shared.overlays.surveys] } },
    { ...shared, overlays: { ...shared.overlays, surveys: [{ id: "external", enabled: true, opacity: .7 }] } },
    { ...shared, expandedSurveys: ["dss2", "dss2"] },
    { ...shared, marker: [2, 91] }, { ...shared, inspector: "score" }, { ...shared, round: "secret" },
  ]) {
    assert.equal(decodeExploreView(new URLSearchParams({ v: "1", s: JSON.stringify(value) }).toString()), undefined)
  }
})

await test("unrelated application state stays out of shared Explore URLs", () => {
  const decorated = { ...shared, target: "private", overlays: { ...shared.overlays, score: 20 } }
  assert.equal(encodeExploreView(decorated), encodeExploreView(shared))
})

await test("Explore v1 accepts legacy links and only stores nondefault filter choices", () => {
  const { filters: legacyDefault, ...legacy } = shared
  const oldLink = new URLSearchParams({ v: "1", s: JSON.stringify(legacy) }).toString()
  assert.deepEqual(decodeExploreView(oldLink), shared)
  assert.equal(encodeExploreView({ ...legacy, filters: legacyDefault }), oldLink)
  const filtered = {
    ...shared, filters: { wavelength: "x-ray", coverage: "partial", detail: "fine" },
  } satisfies ExploreView
  const encoded = encodeExploreView(filtered)
  assert.deepEqual(decodeExploreView(encoded), filtered)
  const malformed = { ...filtered, filters: { ...filtered.filters, detail: "best" } }
  assert.equal(decodeExploreView(new URLSearchParams({ v: "1", s: JSON.stringify(malformed) }).toString()), undefined)
})

import assert from "node:assert/strict"
import test from "node:test"
import { defaultSurveyFilters, surveyFilterMetadata, surveyMatchesFilters, type SurveyFilters } from "../src/survey-filters.js"
import { defaultSurveyOrder, skySurveys, type SkySurveyId } from "../src/imagery-layers.js"

function matches(filters: Partial<SurveyFilters>, order: readonly SkySurveyId[] = defaultSurveyOrder) {
  return order.filter(id => surveyMatchesFilters(id, { ...defaultSurveyFilters, ...filters }))
}

await test("all survey filters preserve the source order and include each configured survey by default", () => {
  assert.deepEqual(Object.keys(surveyFilterMetadata).sort(), skySurveys.map(({ id }) => id).sort())
  assert.deepEqual(matches({}), defaultSurveyOrder)
  const reordered: readonly SkySurveyId[] = ["fermi", "sdss9", "dss2", "panstarrs"]
  assert.deepEqual(matches({ wavelength: "optical" }, reordered), ["sdss9", "dss2", "panstarrs"])
  assert.deepEqual(reordered, ["fermi", "sdss9", "dss2", "panstarrs"])
})

await test("wavelength, survey footprint and finest advertised sampling are independent filters", () => {
  assert.deepEqual(matches({ coverage: "all-sky" }), ["dss2", "2mass", "allwise", "fermi"])
  assert.deepEqual(matches({ coverage: "partial" }), ["panstarrs", "sdss9", "galex", "erosita", "xmm", "chandra"])
  assert.deepEqual(matches({ detail: "fine" }), ["dss2", "panstarrs", "2mass", "sdss9", "chandra"])
  assert.deepEqual(matches({ detail: "medium" }), ["allwise", "galex", "xmm"])
  assert.deepEqual(matches({ detail: "coarse" }), ["erosita", "fermi"])
  assert.deepEqual(matches({ wavelength: "infrared" }), ["2mass", "allwise"])
  assert.deepEqual(matches({ wavelength: "infrared", coverage: "all-sky" }), ["2mass", "allwise"])
  assert.deepEqual(matches({ wavelength: "x-ray", coverage: "partial", detail: "fine" }), ["chandra"])
  assert.deepEqual(matches({ wavelength: "ultraviolet", coverage: "all-sky" }), [])
})

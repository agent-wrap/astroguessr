import assert from "node:assert/strict"
import test from "node:test"
import { activeSurveys, completeSurveyOrder, decodePreferences, defaults, editSurvey, moveSurvey, storagePreferences,
  type SurveyLayer } from "../src/sky-preferences.js"

const stack: readonly typeof SurveyLayer.Type[] = [
  { id: "dss2", enabled: true, opacity: 1 },
  { id: "2mass", enabled: false, opacity: 0.7 },
  { id: "fermi", enabled: true, opacity: 0.3 },
]

await test("legacy partial stacks complete once and keep row order across zero and enabled states", () => {
  const surveyRows = completeSurveyOrder(stack)
  assert.equal(new Set(surveyRows.map(row => row.id)).size, 10)
  assert.deepEqual(surveyRows.slice(0, stack.length), stack)
  const zero = editSurvey(surveyRows, "panstarrs", row => ({ ...row, opacity: 0 }))
  const enabled = editSurvey(zero, "panstarrs", row => ({ ...row, enabled: true }))
  assert.deepEqual(completeSurveyOrder(enabled).map(row => row.id), surveyRows.map(row => row.id))
  assert.deepEqual(activeSurveys(enabled, null).find(row => row.id === "panstarrs"), { id: "panstarrs", opacity: 0, enabled: true })
  assert.deepEqual(decodePreferences(JSON.stringify({ ...defaults, surveys: enabled })).surveys, enabled)
})

await test("an off survey remembers opacity without joining the stack, then enables in one edit", () => {
  const edited = editSurvey(defaults.surveys, "chandra", layer => ({ ...layer, opacity: 0.37 }))
  const freshBlend = [{ id: "dss2", opacity: 1, enabled: true }, { id: "2mass", opacity: 0.2, enabled: true }]
  assert.deepEqual(activeSurveys(edited, null), freshBlend)
  const enabled = editSurvey(edited, "chandra", layer => ({ ...layer, enabled: true }))
  assert.deepEqual(activeSurveys(enabled, null), [...freshBlend, { id: "chandra", opacity: 0.37, enabled: true }])
  assert.deepEqual(editSurvey(defaults.surveys, "galex", layer => ({ ...layer, enabled: true })).find(layer => layer.id === "galex"),
    { id: "galex", opacity: 0.55, enabled: true })
  assert.deepEqual(decodePreferences(JSON.stringify({ ...defaults, surveys: enabled })).surveys, enabled)
})

await test("the new blend applies only without saved preferences, preserving explicit DSS2-only", () => {
  const prefs = decodePreferences(null)
  assert.deepEqual(prefs.surveys.map(({ id }) => id), ["dss2", "panstarrs", "2mass", "sdss9", "allwise", "galex", "erosita", "xmm", "chandra", "fermi"])
  assert.deepEqual(activeSurveys(prefs.surveys, null).map(({ id, opacity }) => [id, opacity]), [["dss2", 1], ["2mass", 0.2]])
  const dssOnly = { ...prefs, surveys: [{ id: "dss2", enabled: true, opacity: 0.8 }] }
  assert.deepEqual(decodePreferences(JSON.stringify(dssOnly)), dssOnly)
})

await test("preferences validate order, ranges and uniqueness before applying", () => {
  const value = { ...defaults, projection: "SIN", gridOpacity: 0, surveys: stack }
  assert.deepEqual(decodePreferences(JSON.stringify(value)), value)
  assert.deepEqual(decodePreferences(JSON.stringify({ ...value, surveys: [...stack, ...stack] })), defaults)
  assert.deepEqual(decodePreferences(JSON.stringify({ ...value, gridOpacity: 50 })), defaults)
  assert.deepEqual(decodePreferences(JSON.stringify({ ...value, projection: "invented" })), defaults)
})

await test("the displayed reorder maps to bottom-to-top native stacking and solo does not modify the mix", () => {
  const moved = moveSurvey(stack, "dss2", 2)
  assert.deepEqual(moved.map(layer => layer.id), ["2mass", "fermi", "dss2"])
  assert.deepEqual(activeSurveys(moved, null).map(layer => [layer.id, layer.opacity]), [["fermi", 0.3], ["dss2", 1]])
  assert.deepEqual(activeSurveys(moved, "2mass"), [{ id: "2mass", opacity: .7 }])
  assert.deepEqual(activeSurveys(editSurvey(moved, "2mass", row => ({ ...row, opacity: 0 })), "2mass"), [{ id: "2mass", opacity: 0 }])
  assert.equal(moveSurvey(moved, "dss2", 3), moved)
})

await test("a large saved stack restores only DSS2 but retains order and other settings", () => {
  const surveys: readonly typeof SurveyLayer.Type[] = [
    { id: "sdss9", enabled: true, opacity: 0.64 },
    { id: "galex", enabled: true, opacity: 0.5 },
    { id: "2mass", enabled: true, opacity: 0.4 },
    { id: "fermi", enabled: true, opacity: 0.3 },
    { id: "allwise", enabled: true, opacity: 0.2 },
  ]
  const preferences = { ...defaults, projection: "MOL", surveys } satisfies typeof defaults
  const stored = storagePreferences(preferences)
  assert.deepEqual(stored.surveys.slice(1), surveys.map(layer => ({ ...layer, enabled: false })))
  assert.deepEqual(activeSurveys(stored.surveys, null).map(layer => layer.id), ["dss2"])
  assert.equal(stored.projection, "MOL")
  assert.deepEqual(decodePreferences(JSON.stringify(preferences)), stored)
  assert.equal(preferences.surveys.filter(layer => layer.enabled).length, 5)
})

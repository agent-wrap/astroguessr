import assert from "node:assert/strict"
import test from "node:test"
import { activeSurveys, decodePreferences, defaults, moveSurvey, storagePreferences,
  type SurveyLayer } from "../src/sky-preferences.js"

const stack: readonly typeof SurveyLayer.Type[] = [
  { id: "dss2", enabled: true, opacity: 1 },
  { id: "2mass", enabled: false, opacity: 0.7 },
  { id: "fermi", enabled: true, opacity: 0.3 },
]

test("preferences validate order, ranges and uniqueness before applying", () => {
  const value = { ...defaults, projection: "SIN", gridOpacity: 0, surveys: stack }
  assert.deepEqual(decodePreferences(JSON.stringify(value)), value)
  assert.deepEqual(decodePreferences(JSON.stringify({ ...value, surveys: [...stack, ...stack] })), defaults)
  assert.deepEqual(decodePreferences(JSON.stringify({ ...value, gridOpacity: 50 })), defaults)
  assert.deepEqual(decodePreferences(JSON.stringify({ ...value, projection: "invented" })), defaults)
})

test("the displayed reorder maps to bottom-to-top native stacking and solo does not modify the mix", () => {
  const moved = moveSurvey(stack, "dss2", 2)
  assert.deepEqual(moved.map(layer => layer.id), ["2mass", "fermi", "dss2"])
  assert.deepEqual(activeSurveys(moved, null).map(layer => [layer.id, layer.opacity]), [["fermi", 0.3], ["dss2", 1]])
  assert.deepEqual(activeSurveys(moved, "2mass"), [{ id: "2mass", opacity: 1 }])
  assert.equal(moveSurvey(moved, "dss2", 3), moved)
})

test("a large saved stack restores only DSS2 but retains order and other settings", () => {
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

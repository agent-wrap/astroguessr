import assert from "node:assert/strict"
import test from "node:test"
import { fieldFraming, nativeSurveyFov, selectDssSurvey, surveyOrder } from "../src/survey.js"
import { simbadSources } from "../src/simbad.js"

test("FIELD keeps native DSS sampling for a sub-arcsecond Roman exposure", () => {
  const field = [0.0002470833333333333, 0.0002470833333333333] as const
  const width = 1280
  assert.ok(fieldFraming(field, width, 633) > 0.28)
  assert.ok(fieldFraming(field, width, 633) < 0.29)
  assert.equal(fieldFraming(field, width, 633), nativeSurveyFov(width))
})

test("FIELD keeps the diagonal and context on both portrait and landscape", () => {
  assert.equal(fieldFraming([3, 4], 400, 800), 15)
  assert.equal(fieldFraming([3, 4], 800, 400), 30)
})

test("zoom beyond native DSS detail cannot request a finer survey order", () => {
  assert.equal(surveyOrder(50, 1280), 2)
  assert.equal(surveyOrder(0.5, 1280), 9)
  assert.equal(surveyOrder(0.00015, 1280), 9)
  assert.equal(surveyOrder(120, 360), 0)
})

test("IRSA is probed alone first; CDS is used only after a failed primary", async () => {
  let rejectPrimary: ((available: boolean) => void) | undefined
  const calls: string[] = []
  const selection = selectDssSurvey(root => {
    calls.push(new URL(root).hostname)
    if (calls.length === 1) return new Promise(resolve => { rejectPrimary = resolve })
    return Promise.resolve(true)
  })
  assert.deepEqual(calls, ["irsa.ipac.caltech.edu"])
  assert.ok(rejectPrimary)
  rejectPrimary(false)
  assert.match(await selection, /^https:\/\/alasky\.cds\.unistra\.fr/)
  assert.deepEqual(calls, ["irsa.ipac.caltech.edu", "alasky.cds.unistra.fr"])
  assert.match(await selectDssSurvey(async root => {
    assert.match(root, /^https:\/\/irsa\.ipac\.caltech\.edu/)
    return true
  }), /\/CDS\/DSS2\/color$/)
  await assert.rejects(selectDssSurvey(async () => false), /Neither DSS2 mirror/)
})

test("SIMBAD accepts real IDs, discards malformed positions, and caps returned markers", () => {
  const header = "main_id\tra\tdec\n"
  assert.throws(() => simbadSources("<html>503</html>"), /Unexpected SIMBAD response/)
  assert.deepEqual(simbadSources(`${header}"M  42"\t83.822\t-5.39\nbad\t\t5\nbad\t361\t10\n"M  42"\t83.82\t-5.39\n`), {
    sources: [{ id: "M  42", point: [83.822, -5.39] }],
    limited: false,
  })
  const rows = Array.from({ length: 110 }, (_, index) => `HD ${index}\t${index}\t0`)
  const capped = simbadSources(header + rows.join("\n"))
  assert.equal(capped.sources.length, 96)
  assert.equal(capped.limited, true)
})

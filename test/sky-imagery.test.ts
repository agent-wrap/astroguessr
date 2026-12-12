import assert from "node:assert/strict"
import test from "node:test"
import { fieldFraming, nativeSurveyFov, selectDssSurvey, surveyOrder } from "../src/survey.js"
import { simbadSources } from "../src/simbad.js"
import { parseHiPSProperties } from "../src/imagery-layers.js"
import { projectionFov } from "../src/sky-geometry.js"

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

test("sparse HiPS prefer transparent tiles when the real metadata offers them", () => {
  const properties = `creator_did = ivo://CDS/P/GALEXGR6/AIS/color
hips_frame = equatorial
hips_order = 8
hips_tile_width = 512
hips_tile_format = jpeg png
`
  assert.deepEqual(parseHiPSProperties(properties, "GALEX", 0.798), {
    creatorDid: "ivo://CDS/P/GALEXGR6/AIS/color", name: "GALEX", cooFrame: "equatorial",
    maxOrder: 8, tileSize: 512, imgFormat: "png", skyFraction: 0.798,
  })
  assert.throws(() => parseHiPSProperties(properties.replace("equatorial", "unexpected"), "GALEX", 0.798), /Unsupported HiPS/)
})

test("projection switches can retain a close field and clamp a wide aperture only where needed", () => {
  assert.equal(projectionFov("AIT", 220), 220)
  assert.equal(projectionFov("TAN", 220), 150)
  assert.equal(projectionFov("SIN", 220), 180)
  assert.equal(projectionFov("ZEA", 360), 359.9)
  assert.equal(projectionFov("MER", 0.25), 0.25)
})

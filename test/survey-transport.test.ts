import assert from "node:assert/strict"
import test from "node:test"
import { surveyReader } from "../src/survey.js"

await test("SurveyReader calls the injected transport without rebinding its receiver", async () => {
  const transport: typeof fetch = function (this: unknown, input) {
    assert.equal(this, undefined)
    return Promise.resolve(new Response(String(input)))
  }
  const reader = surveyReader(transport)
  assert.equal(await (await reader.fetch("/survey/properties")).text(), "/survey/properties")
})

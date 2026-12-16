import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Schema } from "effect"
import { Catalog } from "../src/catalog.js"
import { dailyApod, dailyApodId, dailyFlightDay, dailyFlightId, dailySchedule, utcDay } from "../src/daily-apod.js"

const rows = Schema.decodeUnknownSync(Schema.fromJsonString(Catalog))(
  await readFile(new URL("../public/apod-rounds.json", import.meta.url), "utf8"))
const crab = "b1b810dfa3d1"
const cas = "d0f4c5b788ef"

await test("the UTC boundary is shared and archive challenges alternate independently of catalog order", () => {
  const before = utcDay(new Date("2026-12-16T15:59:59.999-08:00"))
  const after = utcDay(new Date("2026-12-16T16:00:00.000-08:00"))
  assert.equal(before, "2026-12-16")
  assert.equal(after, "2026-12-17")
  assert.equal(dailyFlightId(before), "daily-apod-2026-12-16")
  assert.equal(dailyFlightDay(dailyFlightId(before)), before)
  assert.equal(dailyFlightDay("daily-apod-2026-02-29"), "")
  assert.equal(dailyApod(rows, before)?.observation.id, crab)
  assert.equal(dailyApod([...rows].reverse(), after)?.observation.id, cas)
  assert.equal(dailyApod(rows, "2026-12-18")?.observation.id, crab)
  assert.equal(dailyApod(rows, "2026-12-15"), undefined)
  assert.equal(dailyApod(rows.filter(row => row.id !== crab), before), undefined)
})

await test("a future schedule release does not change past days and avoids a repeat at activation", () => {
  const schedule = [...dailySchedule, { from: "2026-12-18", rotation: [cas, crab] }]
  assert.equal(dailyApodId("2026-12-16", schedule), crab)
  assert.equal(dailyApodId("2026-12-17", schedule), cas)
  assert.equal(dailyApodId("2026-12-18", schedule), crab)
  assert.equal(dailyApodId("2026-12-19", schedule), cas)
})

await test("a pinned exact-date selection takes priority, then rotation resumes without repeats", () => {
  const schedule = [{ from: "2026-12-17", rotation: [crab, cas], featured: { "2026-12-18": crab } }]
  assert.equal(dailyApodId("2026-12-18", schedule), crab)
  assert.equal(dailyApodId("2026-12-19", schedule), cas)
  assert.equal(dailyApodId("2026-12-20", schedule), crab)
  assert.equal(dailyApod(rows, "2026-12-18", schedule), undefined)
  const sameDayExample = rows.map(row => row.id === crab && row.apod &&
    { ...row, apod: { ...row.apod, date: "2026-12-18" } } || row)
  assert.equal(dailyApod(sameDayExample, "2026-12-18", schedule)?.observation.id, crab)
  const archive = dailyApod(rows, "2026-12-17", schedule)
  assert.equal(archive?.observation.apod?.date, "2023-01-15")
})

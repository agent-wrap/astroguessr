import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { Effect } from "effect"
import { CatalogReader } from "../src/catalog-reader.js"
import { creditSections, type CreditEntry } from "../src/credits.js"
import { skySurveys } from "../src/imagery-layers.js"

const fixtureCatalog = CatalogReader.layer(async file => {
  const json: unknown = JSON.parse(await readFile(new URL(`../public/${file}`, import.meta.url), "utf8"))
  return json
})

await test("credits retain every active survey's provider and product links, and distinguish restricted terms", () => {
  const surveys = creditSections("/astroguessr/").find(section => section.id === "surveys")
  assert.ok(surveys)
  assert.deepEqual(surveys.entries.filter(entry => entry.id.startsWith("survey-")).map(entry => entry.id),
    skySurveys.map(survey => `survey-${survey.id}`))
  for (const survey of skySurveys) {
    const row: CreditEntry | undefined = surveys.entries.find(entry => entry.id === `survey-${survey.id}`)
    assert.ok(row)
    assert.equal(row.credit, survey.credit)
    assert.ok(row.links.some(link => link.href === survey.creditUrl))
    assert.ok(row.links.some(link => link.href === `${survey.url}/properties`))
  }
  assert.match(surveys.entries.find(entry => entry.id === "survey-dss2")?.description ?? "", /CC BY-NC-SA 4\.0/)
  assert.match(surveys.entries.find(entry => entry.id === "survey-sdss9")?.description ?? "", /requires explicit approval/)
})

await test("notice links match shipped paths under the host base and core credits do not depend on catalog loading", async () => {
  const sections = creditSections("/custom")
  assert.equal(sections.find(section => section.id === "observation-sources")?.entries.length, 0)
  const entries = sections.flatMap(section => section.entries)
  assert.ok(entries.some(entry => entry.title === "Made with Droid"))
  assert.ok(entries.some(entry => entry.title === "Aladin Lite" && entry.description.includes("LGPL-3.0-or-later")))
  const files = ["sky-credits.txt", "music-credits.txt", "third-party-licenses.txt"]
  const notices = entries.flatMap(entry => entry.links).filter(link => link.href.startsWith("/custom/"))
  assert.deepEqual(notices.map(link => link.href), files.map(file => `/custom/${file}`))
  const relativeNotices = creditSections("./").flatMap(section => section.entries.flatMap(entry => entry.links))
    .filter(link => link.href.startsWith("./"))
  assert.deepEqual(relativeNotices.map(link => link.href), files.map(file => `./${file}`))
  const terms = new Map([["sky-credits.txt", /creativecommons\.org\/licenses\//], ["music-credits.txt", /creativecommons\.org\/licenses\//],
    ["third-party-licenses.txt", /GNU LESSER GENERAL PUBLIC LICENSE/]])
  for (const file of files) {
    const text = await readFile(new URL(`../public/${file}`, import.meta.url), "utf8")
    assert.match(text, terms.get(file) ?? /^$/)
  }
})

await test("individual source credits preserve released observation metadata and mosaic acknowledgements", async () => {
  const catalog = await Effect.runPromise(CatalogReader.use(reader => reader.load).pipe(Effect.provide(fixtureCatalog)))
  const sources = creditSections("/astroguessr/", catalog).find(section => section.id === "observation-sources")
  assert.ok(sources)
  assert.equal(sources.entries.length, catalog.observations.length + catalog.boards.length)
  assert.equal(new Set(sources.entries.map(entry => entry.id)).size, sources.entries.length)
  assert.ok(catalog.observations.some(item => item.telescope === "Euclid"))
  assert.ok(catalog.boards.length)
  for (const item of catalog.observations) {
    const row: CreditEntry | undefined = sources.entries.find(entry => entry.id === `observation-${item.id}`)
    assert.ok(row)
    assert.equal(row.credit, item.credit)
    assert.ok(row.description.includes(item.license))
    assert.ok(row.description.includes(item.distanceCitation))
    assert.ok(row.links.some(link => link.href === item.source))
    assert.ok(row.links.some(link => link.href === item.distanceSource))
  }
  for (const board of catalog.boards) {
    const row: CreditEntry | undefined = sources.entries.find(entry => entry.id === `mosaic-${board.id}`)
    assert.ok(row)
    assert.equal(row.credit, board.credit)
    assert.ok(row.description.includes(board.license))
    assert.ok(row.links.some(link => link.href === board.source))
  }
})

await test("interaction inspirations are distinct from data sources and credit the AstroGuessr peek adaptation", () => {
  const sections = creditSections("/astroguessr/")
  const inspiration = sections.find(section => section.id === "inspiration")
  assert.ok(inspiration)
  assert.deepEqual(inspiration.entries.map(entry => entry.credit),
    ["AAS WorldWide Telescope.", "Stellarium.", "ESA ESASky’s Webb Outreach Images."])
  assert.match(inspiration.entries.find(entry => entry.id === "wwt")?.description ?? "", /AstroGuessr’s adaptation/)
  assert.ok(inspiration.entries.every(entry => entry.links.length === 1 && entry.links.every(link => link.href.startsWith("https://"))))
})

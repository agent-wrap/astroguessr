#!/bin/sh
set -eu

# Start Vite first. PLAYWRIGHT_MODULE can point to an existing Playwright index.mjs.
node --input-type=module - "${1:-http://localhost:5177/}" <<'JS'
import assert from "node:assert/strict"
import { mkdir } from "node:fs/promises"
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright")
const evidence = process.env.SWITCH_EVIDENCE_DIR
if (evidence) await mkdir(evidence, { recursive: true })
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-webgl", "--enable-unsafe-swiftshader"] })

async function check(width, height, tier, { daily = false, guide = false } = {}) {
  const touch = width < 1000
  const page = await browser.newPage({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: "reduce" })
  page.setDefaultTimeout(8000)
  try {
    await page.addInitScript(() => {
      const random = crypto.getRandomValues.bind(crypto)
      crypto.getRandomValues = values => values instanceof Uint32Array && values.length === 4 ? values.fill(0) : random(values)
    })
    const button = name => page.getByRole("button", { name, exact: true })
    const mode = name => page.locator(`main[data-phase=Guessing][data-mode=${name}]`).waitFor()
    const press = async name => touch ? button(name).tap() : button(name).click()
    await page.goto(process.argv[2])
    if (daily) {
      await press("Daily APOD Challenge")
    } else {
      for (const source of ["Hubble", "Roman", "Spitzer", "Euclid"]) await press(source)
      await page.locator(`button[data-difficulty="${tier}"]`).click()
      await press("Start")
    }
    await mode("Observation")
    if (guide) {
      await press("Switch to Guess")
      await mode("Guess")
      const hints = page.locator(".phone-top button", { hasText: "Hints" })
      await hints.tap()
      await page.getByText("Read first hint", { exact: true }).waitFor()
      await press("Skip tour")
      await press("Switch to Observation")
      await mode("Observation")
    } else if (await button("Skip tour").isVisible()) await press("Skip tour")
    if (!touch) {
      await page.locator(".pip-hit").waitFor()
      assert.equal(await page.locator(".phone-view-switch").count(), 0)
      await press("Switch to Guess")
      await mode("Guess")
      await press("Switch to Observation")
      await mode("Observation")
      return
    }

    const shortcut = page.locator(".phone-bottom .phone-view-switch")
    const row = page.locator(".phone-flight-actions")
    const lock = row.locator(".commit")
    const estimate = row.locator(".phone-disclosure")
    const needsRange = ["Hard", "Hardcore", "Singularity"].includes(tier) && !daily
    assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true)
    const capture = async name => {
      if (!evidence || !(width === 390 && guide || width === 844)) return
      await page.evaluate(() => document.fonts.ready.then(() => true))
      await page.screenshot({ path: `${evidence}/${name}-${width}-after.jpg`, quality: 78 })
    }
    const hints = page.locator(".phone-top button", { hasText: "Hints" })
    await hints.tap()
    await press("Read first hint")
    await press("Close Observation hints")
    await page.evaluate(() => document.fonts.ready.then(() => true))
    assert.equal(await shortcut.textContent(), "Guess")
    await capture("observation")
    const slot = await shortcut.boundingBox()
    assert.ok(slot && slot.height >= 44 && slot.width >= 44 && slot.x + slot.width <= width)
    const sameTap = () => page.touchscreen.tap(slot.x + slot.width / 2, slot.y + slot.height / 2)
    const switchMode = async name => {
      assert.equal(await page.locator(".phone-top button[aria-label^='Switch to']").count(), 0)
      await sameTap()
      await mode(name)
      assert.deepEqual(await shortcut.boundingBox(), slot)
      assert.equal(await shortcut.textContent(), name === "Guess" ? "Observation" : "Guess")
      assert.ok(await shortcut.evaluate(button => button.scrollWidth <= button.clientWidth))
    }

    await switchMode("Guess")
    await page.locator("main[data-atlas-ready]").waitFor()
    await lock.and(row.locator(":enabled")).waitFor()
    assert.equal(await estimate.count(), Number(needsRange))
    if (needsRange) {
      assert.match(await estimate.textContent(), /Range required/)
      await estimate.tap()
      await page.locator("#range").press("ArrowRight")
      await press("Close Estimate distance")
      assert.match(await estimate.textContent(), /Range set/)
    }
    const lockSlot = await lock.boundingBox()
    const estimateSlot = needsRange && await estimate.boundingBox()
    for (const rect of [lockSlot, estimateSlot].filter(Boolean)) {
      assert.ok(rect.width >= 44 && rect.height >= 44)
      assert.equal(rect.y, slot.y)
      assert.ok(rect.x + rect.width <= slot.x)
    }
    await press("Tools")
    await press("Camera")
    const coords = async () => Promise.all(["#coord-a", "#coord-b"].map(id => page.locator(id).textContent()))
    await button("Observation image").and(page.locator(":enabled")).waitFor()
    await press("Field")
    await press("Observation image")
    const opacity = page.locator("#camera-observation-blend")
    await opacity.press("ArrowRight")
    const value = await opacity.inputValue()
    assert.equal(value, "51")
    const aim = await coords()
    assert.ok(aim.every(text => text.trim()))
    await press("Close Sky Camera")
    await capture("guess")

    for (let cycle = 0; cycle < 3; cycle++) {
      await switchMode("Observation")
      assert.equal(await lock.isVisible(), false)
      assert.equal(await estimate.isVisible(), false)
      assert.match(await hints.textContent(), /1 left/)
      await switchMode("Guess")
      assert.deepEqual(await lock.boundingBox(), lockSlot)
      if (needsRange) {
        assert.deepEqual(await estimate.boundingBox(), estimateSlot)
        assert.match(await estimate.textContent(), /Range set/)
      }
    }
    await shortcut.focus()
    await shortcut.press("Enter")
    await mode("Observation")
    await page.waitForFunction(() => document.activeElement?.matches(".phone-view-switch"))
    await shortcut.press("Space")
    await mode("Guess")
    await page.waitForFunction(() => document.activeElement?.matches(".phone-view-switch"))
    if (guide) {
      await press("Clear view")
      await page.locator("main[data-clear-view]").waitFor()
      assert.deepEqual(await shortcut.boundingBox(), slot)
      await press("Restore controls")
    }
    await press("Tools")
    await press("Camera")
    assert.equal(await opacity.inputValue(), value)
    assert.deepEqual(await coords(), aim)
    await page.keyboard.press("Escape")
    await button("Close Sky Camera").waitFor({ state: "hidden" })
    await lock.tap()
    await page.locator("main[data-phase=Reveal]").waitFor()
    await button(daily ? "Finish challenge" : "Next observation").waitFor()
    assert.equal(await shortcut.count(), 0)
    console.log(`${width}×${height} ${daily ? "Daily" : tier}`, { slot, lockSlot, estimateSlot })
  } finally {
    await page.close()
  }
}

try {
  await check(390, 844, "Medium", { guide: true })
  await check(360, 740, "Easy")
  await check(768, 1024, "Hardcore")
  await check(844, 390, "Hard")
  await check(390, 844, "Singularity")
  await check(360, 740, "Medium", { daily: true })
  await check(1440, 900, "Medium")
} finally {
  await browser.close()
}
JS

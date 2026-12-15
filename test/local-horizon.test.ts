import assert from "node:assert/strict"
import test from "node:test"
import { separation } from "../src/astro.js"
import { localHorizon, localZenith } from "../src/local-horizon.js"

const epoch = Date.UTC(2000, 0, 1, 12)

await test("Greenwich and east and west longitudes use local sidereal time", () => {
  // Greenwich mean sidereal time at J2000.0 is 18h 41m 50.548s.
  const greenwich = 15 * (18 + 41 / 60 + 50.548 / 3600)
  assert.ok(separation(localZenith(0, 0, epoch), [greenwich, 0]) < 0.00001)
  assert.ok(separation(localZenith(45, 90, epoch), [greenwich - 270, 45]) < 0.00001)
  assert.ok(separation(localZenith(-30, -90, epoch), [greenwich - 90, -30]) < 0.00001)
})

await test("an observer at either pole looks toward the corresponding celestial pole", () => {
  assert.ok(separation(localZenith(90, 174, epoch), [0, 90]) < 1e-10)
  assert.ok(separation(localZenith(-90, -179, epoch), [0, -90]) < 1e-10)
  // The pole motion is about 50.3 arcsec/year times the sine of the 23.4° obliquity.
  const date = Date.UTC(2028, 10, 13, 4, 33, 36)
  const reference = 28.87 * 50.3 * Math.sin(23.4 * Math.PI / 180) / 3600
  assert.ok(Math.abs(separation(localZenith(90, 0, date), [0, 90]) - reference) < 0.001)
})

await test("the horizon is a closed great circle with inward marks at positive altitude", () => {
  for (const zenith of [localZenith(0, 0, epoch), localZenith(51.48, -0.01, epoch), localZenith(90, -180, epoch)]) {
    const horizon = localHorizon(zenith)
    assert.ok(horizon.above(zenith))
    assert.ok(!horizon.above(horizon.at(0, -90)))
    assert.ok(separation(horizon.at(0), horizon.at(1)) < 1e-10)
    for (let i = 0; i < 64; i++) {
      const phase = i / 64
      const point = horizon.at(phase)
      assert.ok(Number.isFinite(point[0]) && point[0] >= 0 && point[0] < 360)
      assert.ok(Math.abs(separation(zenith, point) - 90) < 1e-10)
      assert.ok(Math.abs(separation(point, horizon.at(phase + 0.25)) - 90) < 1e-10)
      assert.ok(horizon.above(horizon.at(phase, 3)))
      assert.ok(!horizon.above(horizon.at(phase, -3)))
    }
  }
})

await test("the equatorial zenith advances 90° in one quarter sidereal day", () => {
  const quarterDay = (23 * 3600 + 56 * 60 + 4.0905) * 250
  assert.ok(Math.abs(separation(localZenith(0, 0, epoch), localZenith(0, 0, epoch + quarterDay)) - 90) < 0.00001)
})

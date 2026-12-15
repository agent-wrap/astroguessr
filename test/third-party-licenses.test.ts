import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { test } from "node:test"
import { renderThirdPartyLicenses } from "../scripts/third-party-licenses.js"

await test("the shipped third-party license notice matches the installed packages", async () => {
  const shipped = await readFile(new URL("../public/third-party-licenses.txt", import.meta.url), "utf8")
  assert.equal(shipped, renderThirdPartyLicenses(), "Run npm run licenses after changing a bundled dependency.")
})

await test("the notice carries the full LGPL and GPL for Aladin Lite and every bundled notice", () => {
  const text = renderThirdPartyLicenses()
  assert.match(text, /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/)
  assert.match(text, /GNU GENERAL PUBLIC LICENSE\s+Version 3, 29 June 2007/)
  assert.match(text, /Modified: the AstroGuessr build changes the bundled dist\/aladin\.js/)
  assert.equal(text.match(/Copyright \(c\) 2023 Effectful Technologies Inc/g)?.length, 2)
  assert.match(text, /Copyright \(c\) 2026 Soham Waychal \(ff\.bio\), Evangelion UI/)
  assert.equal(text.match(/SIL OPEN FONT LICENSE Version 1\.1/g)?.length, 2)
  assert.match(text, /Copyright \(c\) 2019-present, VoidZero Inc\. and Vite contributors[\s\S]+SOFTWARE\./)
})

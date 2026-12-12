import { mkdir, readFile } from "node:fs/promises"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { decodeCatalog } from "../src/catalog.js"
import { decodeMosaicBoards } from "../src/mosaic.js"
import { mergeSupplementalCatalog } from "../src/supplemental-catalog.js"
import { createOnlineServer } from "./http.js"

const root = fileURLToPath(new URL("../", import.meta.url))
const host = process.env["ASTRAGUESSR_HOST"] ?? "127.0.0.1"
const port = Number(process.env["ASTRAGUESSR_PORT"] ?? "4174")
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error("ASTRAGUESSR_PORT must be between 1 and 65535.")
const database = resolve(process.env["ASTRAGUESSR_DB"] ?? resolve(root, ".cache", "astraguessr.sqlite"))
const allowedOrigins = (process.env["ASTRAGUESSR_ALLOWED_ORIGINS"] ??
  "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173")
  .split(",").map(origin => origin.trim()).filter(Boolean)

await mkdir(dirname(database), { recursive: true })
const canonical = decodeCatalog(JSON.parse(await readFile(resolve(root, "public", "rounds.json"), "utf8")))
const additional: unknown = JSON.parse(await readFile(resolve(root, "public", "supplemental-rounds.json"), "utf8"))
const observations = mergeSupplementalCatalog(additional, canonical)
const boards = decodeMosaicBoards(JSON.parse(await readFile(resolve(root, "public", "mosaics", "boards.json"), "utf8")))
const online = createOnlineServer({ catalog: observations, boards, database, dist: resolve(root, "dist"), allowedOrigins })
try {
  await online.initialize()
  await new Promise<void>((done, fail) => {
    online.server.once("error", fail).listen(port, host, () => {
      online.server.off("error", fail)
      done()
    })
  })
} catch (error) {
  await online.close()
  throw error
}
const authority = host.includes(":") && `[${host}]` || host
console.log(`AstraGuessr online: http://${authority}:${port}/astraguessr/`)
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  void online.close().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
})

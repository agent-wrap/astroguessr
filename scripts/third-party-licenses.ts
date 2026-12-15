import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

type Notice = Readonly<{
  name: string
  version: string
  authors: string
  spdx: string
  license: string
  source: string
  use: string
  note: string
  texts: readonly string[]
}>

const root = new URL("../", import.meta.url)
const output = new URL("public/third-party-licenses.txt", root)
const read = (path: string) => readFileSync(new URL(path, root), "utf8").trimEnd()
const rule = "-".repeat(72)

function installedVersion(dir: string): string {
  const pkg: unknown = JSON.parse(read(`${dir}/package.json`))
  if (typeof pkg === "object" && pkg !== null && "version" in pkg && typeof pkg.version === "string") return pkg.version
  return "unknown"
}

// Vite's LICENSE.md also lists the licenses of tools bundled into Vite itself; only the core MIT notice
// covers the runtime helpers that Vite injects into the site.
function viteCoreLicense(): string {
  const text = read("node_modules/vite/LICENSE.md")
  const start = text.indexOf("MIT License")
  const end = text.indexOf("SOFTWARE.", start)
  if (start < 0 || end < 0) return ""
  return text.slice(start, end + "SOFTWARE.".length)
}

function notices(): readonly Notice[] {
  const aladin = installedVersion("node_modules/aladin-lite")
  return [
    {
      name: "Aladin Lite",
      version: aladin,
      authors: "Thomas Boch, Matthieu Baumann and the Centre de Données astronomiques de Strasbourg (CDS)",
      spdx: "LGPL-3.0-or-later",
      license: "GNU Lesser General Public License v3.0 or later (LGPL-3.0-or-later). The LGPL text and the GNU GPL v3 text it incorporates follow.",
      source: `https://github.com/cds-astro/aladin-lite and https://www.npmjs.com/package/aladin-lite/v/${aladin}`,
      use: "Sky atlas renderer, including its WebAssembly module (aladin.wasm and its gzip copy aladin.pack).",
      note: [
        "Modified: the AstroGuessr build changes the bundled dist/aladin.js. The long-press timer starts",
        "only when the context menu is enabled, and the embedded WebAssembly is emitted as separate files",
        "that src/aladin-wasm.ts loads. The change is in vite.config.ts in the AstroGuessr source.",
        "To use a modified Aladin Lite, replace node_modules/aladin-lite (or change the aladin-lite",
        "dependency in package.json) and run npm run build. The build checks for the pinned code",
        "patterns, so update them in vite.config.ts for a different version.",
      ].join("\n"),
      texts: [read("node_modules/aladin-lite/LICENSE"), read("node_modules/aladin-lite/COPYING")],
    },
    {
      name: "Effect",
      version: installedVersion("node_modules/effect"),
      authors: "Effectful Technologies Inc and Effect contributors",
      spdx: "MIT",
      license: "MIT",
      source: "https://github.com/Effect-TS/effect",
      use: "Typed operations, schemas and resources.",
      note: "",
      texts: [read("node_modules/effect/LICENSE")],
    },
    {
      name: "Effect UI",
      version: "Effect-TS/ui@9a74c8278e18ceea2ef0aa153d1b78fb69a8694a",
      authors: "Effectful Technologies Inc and Effect contributors",
      spdx: "MIT",
      license: "MIT",
      source: "https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a",
      use: "Interface runtime, vendored unmodified in vendor/effect-ui.",
      note: "",
      texts: [read("vendor/effect-ui/LICENSE")],
    },
    {
      name: "EVA-UI Modern",
      version: "selected primitives retrieved 2026-12-12",
      authors: "Soham Waychal (ff.bio), Evangelion UI",
      spdx: "MIT",
      license: "MIT",
      source: "https://www.ff.bio/ui/evangelion?theme=modern",
      use: "Control styling in vendor/eva-modern/primitives.css. No upstream artwork or brand marks are used.",
      note: "",
      texts: [read("vendor/eva-modern/LICENSE")],
    },
    {
      name: "Geist",
      version: installedVersion("node_modules/@fontsource-variable/geist"),
      authors: "The Geist Project Authors, packaged by Fontsource",
      spdx: "OFL-1.1",
      license: "SIL Open Font License 1.1 (OFL-1.1)",
      source: "https://github.com/vercel/geist-font and https://fontsource.org/fonts/geist",
      use: "Interface font (Latin variable subset).",
      note: "",
      texts: [read("node_modules/@fontsource-variable/geist/LICENSE")],
    },
    {
      name: "Geist Mono",
      version: installedVersion("node_modules/@fontsource-variable/geist-mono"),
      authors: "The Geist Project Authors, packaged by Fontsource",
      spdx: "OFL-1.1",
      license: "SIL Open Font License 1.1 (OFL-1.1)",
      source: "https://github.com/vercel/geist-font and https://fontsource.org/fonts/geist-mono",
      use: "Monospace font for coordinates and telemetry (Latin variable subset).",
      note: "",
      texts: [read("node_modules/@fontsource-variable/geist-mono/LICENSE")],
    },
    {
      name: "Vite",
      version: installedVersion("node_modules/vite"),
      authors: "VoidZero Inc. and Vite contributors",
      spdx: "MIT",
      license: "MIT",
      source: "https://github.com/vitejs/vite",
      use: "Build tool; its module preload helpers are included in the site's scripts.",
      note: "",
      texts: [viteCoreLicense()],
    },
  ]
}

export function renderThirdPartyLicenses(): string {
  const list = notices()
  const header = [
    "AstroGuessr third-party licenses",
    "================================",
    "",
    "AstroGuessr's own code is available under the MIT License (LICENSE in the source repository):",
    "https://github.com/agent-wrap/astroguessr",
    "",
    "The site also contains the third-party software and fonts below. Each keeps its own license,",
    "reproduced in full. Data, imagery and music have separate notices: sky-credits.txt,",
    "music-credits.txt and the in-game credits.",
    "",
    "Contents",
    ...list.map((item, index) => `${index + 1}. ${item.name} ${item.version} (${item.spdx})`),
  ]
  const sections = list.map((item, index) => [
    rule,
    `${index + 1}. ${item.name} ${item.version}`,
    `Authors: ${item.authors}`,
    `License: ${item.license}`,
    `Source: ${item.source}`,
    `Used for: ${item.use}`,
    ...[item.note].filter(note => note.length > 0),
    "",
    item.texts.join(`\n\n${rule}\n\n`),
  ].join("\n"))
  return `${[header.join("\n"), ...sections].join("\n\n")}\n`
}

function main(args: readonly string[]) {
  const text = renderThirdPartyLicenses()
  if (!args.includes("--check")) {
    writeFileSync(output, text)
    console.log("Wrote public/third-party-licenses.txt")
    return
  }
  if (readFileSync(output, "utf8") !== text) {
    console.error("public/third-party-licenses.txt is out of date. Run npm run licenses.")
    process.exitCode = 1
    return
  }
  console.log("Third-party license notices are current.")
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main(process.argv.slice(2))

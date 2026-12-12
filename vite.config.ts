import { defineConfig } from "vite"
import { gzipSync } from "node:zlib"

export default defineConfig({
  base: "/astraguessr/",
  plugins: [{
    name: "aladin-streaming-wasm",
    apply: "build",
    enforce: "pre",
    transform(code, id) {
      if (!id.endsWith("/aladin-lite/dist/aladin.js")) return
      const embedded = /new URL\("data:application\/wasm;base64,([A-Za-z0-9+/=]+)",self\.location\)/.exec(code)
      if (!embedded?.[1]) this.error("The pinned Aladin build no longer contains the expected WASM initializer.")
      // Serve portable compressed bytes even when the static host does not compress WASM.
      const wasm = Buffer.from(embedded[1], "base64")
      // A .gz suffix can make static servers apply HTTP decoding before our loader sees the bytes.
      const compressed = this.emitFile({ type: "asset", name: "aladin.pack", source: gzipSync(wasm, { level: 9 }) })
      const fallback = this.emitFile({ type: "asset", name: "aladin.wasm", source: wasm })
      const response = `(() => {
        if (typeof DecompressionStream !== "function") return import.meta.ROLLUP_FILE_URL_${fallback};
        return fetch(import.meta.ROLLUP_FILE_URL_${compressed}).then(response => {
          if (!response.ok || !response.body) throw new Error("Aladin WASM request failed");
          return new Response(response.body.pipeThrough(new DecompressionStream("gzip")), {
            headers: { "Content-Type": "application/wasm" }
          });
        });
      })()`
      return { code: code.replace(embedded[0], response), map: null }
    },
  }],
})

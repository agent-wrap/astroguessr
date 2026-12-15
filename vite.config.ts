import { defineConfig } from "vite"
import { gzipSync } from "node:zlib"

export default defineConfig(({ command }) => ({
  base: "/astroguessr/",
  resolve: { dedupe: ["effect"] },
  optimizeDeps: { exclude: ["aladin-lite"] },
  build: {
    // Aladin 3.9.5 is one upstream JS module, even with its WASM served separately.
    chunkSizeWarningLimit: 521,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("/aladin-lite/dist/") || id.endsWith("/src/aladin-wasm.ts")) return "aladin"
          return undefined
        },
      },
    },
  },
  plugins: [{
    name: "aladin-streaming-wasm",
    enforce: "pre",
    transform(code, id) {
      if (!id.split("?")[0]?.endsWith("/aladin-lite/dist/aladin.js")) return
      // Aladin 3.9.5 starts a long-press timer even with its menu disabled and uninitialized.
      const startMenu = 'c=setTimeout(()=>{M(b),E.dragging=!1},h),J=Date.now()'
      if (!code.includes(startMenu)) this.error("The pinned Aladin touch menu handler has changed.")
      code = code.replace(startMenu, `E.aladin.options.showContextMenu&&(${startMenu.split(",J=")[0]}),J=Date.now()`)
      if (command !== "build") return { code, map: null }
      const embedded = /new URL\("data:application\/wasm;base64,([A-Za-z0-9+/=]+)",self\.location\)/.exec(code)
      if (!embedded?.[1]) this.error("The pinned Aladin build no longer contains the expected WASM initializer.")
      // Serve portable compressed bytes even when the static host does not compress WASM.
      const wasm = Buffer.from(embedded[1], "base64")
      // A .gz suffix can make static servers apply HTTP decoding before our loader sees the bytes.
      const compressed = this.emitFile({ type: "asset", name: "aladin.pack", source: gzipSync(wasm, { level: 9 }) })
      const fallback = this.emitFile({ type: "asset", name: "aladin.wasm", source: wasm })
      const response = `loadAladinWasm(import.meta.ROLLUP_FILE_URL_${compressed}, import.meta.ROLLUP_FILE_URL_${fallback})`
      return {
        code: `import { loadAladinWasm } from "/src/aladin-wasm.ts";\n${code.replace(embedded[0], response)}`,
        map: null,
      }
    },
  }],
}))

export function loadAladinWasm(compressed: string, fallback: string): string | Promise<Response> {
  if (typeof DecompressionStream !== "function") return fallback
  function loadUncompressed(cause: unknown) {
    console.warn("Aladin WASM request failed; retrying with uncompressed WASM.", cause)
    return fetch(fallback)
  }
  return fetch(compressed).then(response => {
    if (!response.ok || !response.body) return loadUncompressed(response.status)
    return new Response(response.body.pipeThrough(new DecompressionStream("gzip")), {
      headers: { "Content-Type": "application/wasm" },
    })
  }, loadUncompressed)
}

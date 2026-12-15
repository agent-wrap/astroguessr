import type { SkyProjection } from "./atlas.js"
import type { Point } from "./catalog.js"
import { comparisonDetailCache, comparisonDetailTiles, comparisonTileMesh, visibleComparison,
  type ComparisonDetail, type ComparisonDetailStatus } from "./comparison-detail.js"
import type { MosaicTile } from "./mosaic.js"
import { mountRomanSkyDetail } from "./roman-sky-detail.js"
export type { ComparisonDetail, ComparisonDetailStatus } from "./comparison-detail.js"

export type ComparisonPlacement = (u: number, v: number) => Point | undefined
type Projection = Pick<SkyProjection, "width" | "height" | "project">
type Source = HTMLImageElement | HTMLCanvasElement | ImageBitmap

const ns = "http://www.w3.org/2000/svg"
const lattice = 4096
const seed = lattice / 4
const seamCell = lattice / 64
const probeBudget = 12_000
const tolerance = .45
const vertexShader = `#version 300 es
layout(location=0) in vec2 position;
layout(location=1) in vec2 uv;
out vec2 imageUV;
void main() {
  gl_Position = vec4(position, 0, 1);
  imageUV = uv;
}`
const fragmentShader = `#version 300 es
precision highp float;
uniform sampler2D observation;
in vec2 imageUV;
out vec4 color;
void main() {
  color = texture(observation, imageUV);
  color.rgb *= color.a;
}`

type Vertex = { readonly x: number; readonly y: number; readonly pixel: Point }
type Cell = { readonly corners: readonly [Vertex, Vertex, Vertex, Vertex]; readonly center: Vertex }
type ProjectedComparison = { readonly vertices: Float32Array; readonly outline: string }

function finite(point: Point | undefined): point is Point {
  return !!point && Number.isFinite(point[0]) && Number.isFinite(point[1])
}

function midpointError(a: Vertex, b: Vertex, mid: Vertex) {
  return Math.hypot(mid.pixel[0] - (a.pixel[0] + b.pixel[0]) / 2, mid.pixel[1] - (a.pixel[1] + b.pixel[1]) / 2)
}

function offscreen(left: number, top: number, right: number, bottom: number, width: number, height: number, margin: number) {
  return right < -margin || left > width + margin || bottom < -margin || top > height + margin
}

export function projectComparison(
  placement: ComparisonPlacement, view: Projection, includeTexture: boolean,
  world = new Map<number, Point | undefined>(),
): ProjectedComparison {
  const empty = { vertices: new Float32Array(0), outline: "" }
  const { width, height } = view
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return empty
  const projected = new Map<number, Vertex | undefined>()
  const cells: Cell[] = []
  const horizontal = new Map<number, Set<number>>()
  const vertical = new Map<number, Set<number>>()
  function sample(x: number, y: number) {
    const key = y * (lattice + 1) + x
    if (projected.has(key)) return projected.get(key)
    if (!world.has(key)) world.set(key, placement(x / lattice, y / lattice))
    const sky = world.get(key)
    let vertex: Vertex | undefined
    if (finite(sky)) {
      const pixel = view.project(sky)
      if (finite(pixel)) vertex = { x, y, pixel }
    }
    projected.set(key, vertex)
    return vertex
  }
  function line(map: Map<number, Set<number>>, a: number, b: number) {
    const set = map.get(a)
    if (set) set.add(b)
    else map.set(a, new Set([b]))
  }
  function visit(x: number, y: number, size: number) {
    if (projected.size + 9 > probeBudget) return
    const h = size / 2
    const tl = sample(x, y), tr = sample(x + size, y), br = sample(x + size, y + size), bl = sample(x, y + size)
    const top = sample(x + h, y), right = sample(x + size, y + h)
    const bottom = sample(x + h, y + size), left = sample(x, y + h), center = sample(x + h, y + h)
    if (!tl && !tr && !br && !bl && !top && !right && !bottom && !left && !center) return
    if (tl && tr && br && bl && top && right && bottom && left && center) {
      const error = Math.max(midpointError(tl, tr, top), midpointError(tr, br, right), midpointError(br, bl, bottom),
        midpointError(bl, tl, left), midpointError(tl, br, center), midpointError(tr, bl, center))
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
      for (const { pixel: [px, py] } of [tl, tr, br, bl, top, right, bottom, left, center]) {
        minX = Math.min(minX, px); maxX = Math.max(maxX, px)
        minY = Math.min(minY, py); maxY = Math.max(maxY, py)
      }
      const span = Math.max(maxX - minX, maxY - minY)
      const jump = error > Math.min(width, height) / 5 && error > span / 5
      // At deep zoom, most cells are far outside the viewport even after allowing for sampled curvature.
      if (!jump && offscreen(minX, minY, maxX, maxY, width, height, 1 + 4 * error)) return
      if (error <= tolerance) {
        const corners: Cell["corners"] = [tl, tr, br, bl]
        cells.push({ corners, center })
        if (includeTexture) for (const p of corners) {
          line(horizontal, p.y, p.x)
          line(vertical, p.x, p.y)
        }
        return
      }
      if (jump && size <= seamCell) return
    } else if (size <= seamCell) return
    // At a discontinuity, omit the unresolved sliver rather than bridging the projection seam.
    if (size <= 2) return
    visit(x, y, h)
    visit(x + h, y, h)
    visit(x + h, y + h, h)
    visit(x, y + h, h)
  }
  for (let y = 0; y < lattice; y += seed) for (let x = 0; x < lattice; x += seed) visit(x, y, seed)

  const mesh: number[] = []
  let outline = ""
  function emit({ x, y, pixel }: Vertex) {
    mesh.push(2 * pixel[0] / width - 1, 1 - 2 * pixel[1] / height, x / lattice, y / lattice)
  }
  function edge(a: Vertex, b: Vertex, center: Vertex) {
    const across = a.y === b.y
    const isBoundary = (across && (a.y === 0 || a.y === lattice)) || (!across && (a.x === 0 || a.x === lattice))
    if (!isBoundary && !includeTexture) return
    let points = [a, b]
    if (includeTexture && !isBoundary) {
      // Stitch subdivided neighbors using the same projected edge vertices on both sides.
      let axis = vertical.get(a.x), start = a.y, end = b.y
      if (across) { axis = horizontal.get(a.y); start = a.x; end = b.x }
      const low = Math.min(start, end), high = Math.max(start, end)
      const stations = [...(axis ?? [])].filter(value => value > low && value < high)
      if (stations.length) {
        stations.sort((x, y) => (x - y) * Math.sign(end - start))
        points = [a]
        for (const station of stations) {
          let vertex: Vertex | undefined
          if (across) vertex = sample(station, a.y)
          else vertex = sample(a.x, station)
          if (vertex) points.push(vertex)
        }
        points.push(b)
      }
    }
    let previous = a
    for (const p of points.slice(1)) {
      if (isBoundary) outline += `M${previous.pixel.join(",")}L${p.pixel.join(",")}`
      if (includeTexture) { emit(center); emit(previous); emit(p) }
      previous = p
    }
  }
  for (const { corners: [tl, tr, br, bl], center } of cells) {
    edge(tl, tr, center)
    edge(tr, br, center)
    edge(br, bl, center)
    edge(bl, tl, center)
  }
  return { vertices: new Float32Array(mesh), outline }
}

function compile(gl: WebGL2RenderingContext, kind: number, code: string) {
  const shader = gl.createShader(kind)
  if (!shader) return
  gl.shaderSource(shader, code)
  gl.compileShader(shader)
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS) === true) return shader
  gl.deleteShader(shader)
  return undefined
}

function imageSurface(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("webgl2", { alpha: true, depth: false, stencil: false })
  if (!context) return
  const gl = context
  const vertex = compile(gl, gl.VERTEX_SHADER, vertexShader)
  const fragment = compile(gl, gl.FRAGMENT_SHADER, fragmentShader)
  const program = gl.createProgram()
  const buffer = gl.createBuffer()
  let ready = false
  if (vertex && fragment && program && buffer) {
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.linkProgram(program)
    ready = gl.getProgramParameter(program, gl.LINK_STATUS) === true
  }
  if (vertex) gl.deleteShader(vertex)
  if (fragment) gl.deleteShader(fragment)
  if (!ready || !program || !buffer) {
    if (program) gl.deleteProgram(program)
    if (buffer) gl.deleteBuffer(buffer)
    return
  }
  gl.useProgram(program)
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.enableVertexAttribArray(0)
  gl.enableVertexAttribArray(1)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0)
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8)
  let texture: WebGLTexture | null = null
  const clearSource = () => {
    if (texture) gl.deleteTexture(texture)
    texture = null
  }
  function makeTexture(source: Source, preview: boolean): WebGLTexture | undefined {
    const [width, height] = sourceSize(source)
    if (width > textureLimit || height > textureLimit) return undefined
    const next = gl.createTexture()
    if (!next) return undefined
    gl.bindTexture(gl.TEXTURE_2D, next)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, preview && gl.LINEAR_MIPMAP_LINEAR || gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
      if (preview) gl.generateMipmap(gl.TEXTURE_2D)
      if (gl.getError() === gl.NO_ERROR) return next
    } catch {
      // An undecoded or cross-origin raster cannot become a comparison texture.
    }
    gl.deleteTexture(next)
    return undefined
  }
  const textureLimit = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE))
  function draw(vertices: Float32Array, source: WebGLTexture | null) {
    gl.bindTexture(gl.TEXTURE_2D, source)
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW)
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 4)
  }
  return {
    textureLimit,
    uploadDetail: (source: Source) => makeTexture(source, false),
    release: (entry: WebGLTexture) => gl.deleteTexture(entry),
    upload(source: Source) {
      clearSource()
      texture = makeTexture(source, true) ?? null
      return texture !== null
    },
    clearSource,
    paint(vertices: Float32Array, width: number, height: number, detail: readonly { vertices: Float32Array; texture: WebGLTexture }[]) {
      gl.viewport(0, 0, width, height)
      gl.clear(gl.COLOR_BUFFER_BIT)
      draw(vertices, texture)
      for (const entry of detail) if (entry.vertices.length) draw(entry.vertices, entry.texture)
    },
    dispose() {
      clearSource()
      gl.deleteBuffer(buffer)
      gl.deleteProgram(program)
      gl.getExtension("WEBGL_lose_context")?.loseContext()
    },
  }
}

function sourceSize(source: Source): Point {
  if ("naturalWidth" in source) return [source.naturalWidth, source.naturalHeight]
  return [source.width, source.height]
}

export function comparisonCrop(
  image: HTMLImageElement, bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): HTMLCanvasElement | undefined {
  const { x, y, width, height } = bounds
  if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
      x + width > 1 + 1e-12 || y + height > 1 + 1e-12 || !image.naturalWidth || !image.naturalHeight) return
  const crop = image.ownerDocument.createElement("canvas")
  const w = width * image.naturalWidth, h = height * image.naturalHeight
  crop.width = Math.max(1, Math.round(w))
  crop.height = Math.max(1, Math.round(h))
  const ctx = crop.getContext("2d")
  if (!ctx) return
  ctx.drawImage(image, x * image.naturalWidth, y * image.naturalHeight, w, h, 0, 0, crop.width, crop.height)
  return crop
}

export function mountSkyComparison(host: HTMLElement, purpose: "guess" | "registered" = "registered") {
  const doc = host.ownerDocument
  const window = doc.defaultView
  const group = doc.createElement("div")
  group.dataset["skyComparison"] = purpose
  group.setAttribute("aria-hidden", "true")
  group.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:2"
  const imageStack = doc.createElement("div")
  const canvas = doc.createElement("canvas")
  const svg = doc.createElementNS(ns, "svg")
  const surfaceStyle = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none"
  imageStack.style.cssText = `${surfaceStyle};opacity:0`
  canvas.style.cssText = `${surfaceStyle};visibility:hidden`
  svg.style.cssText = surfaceStyle
  function stroke(color: string, width: string) {
    const path = doc.createElementNS(ns, "path")
    path.setAttribute("fill", "none")
    path.setAttribute("stroke", color)
    path.setAttribute("stroke-width", width)
    path.setAttribute("stroke-linecap", "round")
    path.setAttribute("vector-effect", "non-scaling-stroke")
    svg.append(path)
    return path
  }
  const paths = purpose === "guess" && [stroke("#07151b", "5"), stroke("#ffe2a7", "1.75")] || [stroke("#a4d4e2", "1.5")]

  function drawOutline(outline: string) {
    for (const path of paths) {
      if (outline) path.setAttribute("d", outline)
      else path.removeAttribute("d")
    }
  }
  imageStack.append(canvas)
  group.append(imageStack, svg)
  host.append(group)

  let placement: ComparisonPlacement | undefined
  let source: Source | undefined
  let surface: ReturnType<typeof imageSurface>
  let view: Projection | undefined
  let opacity = 0, uploaded = false, disposed = false, lost = false
  let detail: ComparisonDetail | undefined
  let roman: ReturnType<typeof mountRomanSkyDetail>
  let romanFrame: number | undefined
  let detailStatus: ComparisonDetailStatus | undefined
  let onDetail: ((status: ComparisonDetailStatus) => void) | undefined
  let detailVisible = true, primary = true
  const world = new Map<number, Point | undefined>()
  const events = new AbortController()
  const cache = comparisonDetailCache(loadDetail, texture => surface?.release(texture), redraw)

  function queueRomanRedraw() {
    if (!window || romanFrame !== undefined) return
    romanFrame = window.requestAnimationFrame(() => {
      romanFrame = undefined
      redraw()
    })
  }

  async function loadDetail(tile: MosaicTile, signal: AbortSignal) {
    const existing = surface
    if (!existing || !window || signal.aborted) return
    const url = new URL(tile.url, doc.baseURI)
    if (url.origin !== window.location.origin) return
    const response = await window.fetch(url, { signal })
    if (!response.ok || signal.aborted) return
    const blob = await response.blob()
    if (signal.aborted || blob.size > 16 * 1024 * 1024) return
    const bmp = await window.createImageBitmap(blob, { premultiplyAlpha: "none" })
    try {
      if (signal.aborted || surface !== existing || bmp.width !== tile.width || bmp.height !== tile.height) return
      return existing.uploadDetail(bmp)
    } finally { bmp.close() }
  }

  function publish(status: ComparisonDetailStatus) {
    if (status === detailStatus) return
    detailStatus = status
    onDetail?.(status)
  }

  function reconcileDetail(mesh: Float32Array, width: number, height: number) {
    if (!detail || !detailVisible || !primary || !source || !view || !surface) {
      cache.select([])
      roman?.pause()
      publish("preview")
      return []
    }
    const visible = visibleComparison(mesh, width, height)
    const planned = visible && comparisonDetailTiles(detail, visible, sourceSize(source), surface.textureLimit) || []
    const geometries = new Map<string, Float32Array>()
    const visibleTiles = planned.filter(tile => {
      const vertices = comparisonTileMesh(mesh, tile.bounds)
      if (!vertices.length) return false
      geometries.set(tile.url, vertices)
      return true
    })
    cache.select(visibleTiles)
    const results = cache.selected().flatMap(({ tile, texture }) => {
      const vertices = geometries.get(tile.url)
      return vertices && [{ vertices, texture }] || []
    })
    const shown = results.some(entry => entry.vertices.length)
    if (!visible) roman?.pause()
    const native = visible && roman?.paint(mesh, visible, width, height)
    publish(native && "native" || shown && "detail" || cache.pending() && "loading" || "preview")
    return results
  }

  function upload() {
    if (uploaded) return true
    if (!source || lost) return false
    surface ??= imageSurface(canvas)
    uploaded = surface?.upload(source) === true
    return uploaded
  }

  function redraw() {
    if (disposed || !view || !placement || !Number.isFinite(view.width) || !Number.isFinite(view.height) ||
        view.width <= 0 || view.height <= 0) {
      cache.select([])
      roman?.pause()
      canvas.style.visibility = "hidden"
      drawOutline("")
      return
    }
    const texture = opacity > 0 && upload()
    if (world.size > 2 * probeBudget) world.clear()
    const mesh = projectComparison(placement, view, texture, world)
    svg.setAttribute("viewBox", `0 0 ${view.width} ${view.height}`)
    drawOutline(mesh.outline)
    if (!surface || !texture || mesh.vertices.length === 0) {
      cache.select([])
      roman?.pause()
      publish("preview")
      canvas.style.visibility = "hidden"
      return
    }
    const dpr = window?.devicePixelRatio ?? 1
    const w = Math.max(1, Math.round(view.width * dpr)), h = Math.max(1, Math.round(view.height * dpr))
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    surface.paint(mesh.vertices, w, h, reconcileDetail(mesh.vertices, w, h))
    canvas.style.visibility = "visible"
  }

  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault()
    lost = true
    uploaded = false
    cache.clear()
    roman?.pause()
    surface = undefined
    canvas.style.visibility = "hidden"
  }, { signal: events.signal })
  canvas.addEventListener("webglcontextrestored", () => {
    lost = false
    redraw()
  }, { signal: events.signal })

  return {
    setOutlineVisible(visible: boolean) {
      svg.style.visibility = !visible && "hidden" || ""
    },
    setPlacement(next?: ComparisonPlacement) {
      if (disposed || next === placement) return
      placement = next
      world.clear()
      redraw()
    },
    setSource(next?: Source) {
      if (disposed) return false
      surface?.clearSource()
      uploaded = false
      source = undefined
      if (!next) cache.clear()
      if (next) {
        const [width, height] = sourceSize(next)
        if (width > 0 && height > 0) source = next
      }
      if (source && opacity > 0 && !upload()) source = undefined
      redraw()
      return !next || source !== undefined
    },
    draw(next: Projection, nextPlacement = placement) {
      if (disposed) return
      if (nextPlacement !== placement) {
        placement = nextPlacement
        world.clear()
      }
      view = next
      redraw()
    },
    setDetail(next?: ComparisonDetail, onStatus?: (status: ComparisonDetailStatus) => void) {
      if (disposed || purpose !== "registered") return
      if (next !== detail) {
        cache.clear()
        roman?.dispose()
        roman = undefined
        if (next?.kind === "mosaic" && next.native && !next.bounds) {
          roman = mountRomanSkyDetail(imageStack, next.board, queueRomanRedraw)
        }
      }
      detail = next
      onDetail = onStatus
      detailStatus = undefined
      redraw()
      if (detailStatus === undefined) publish("preview")
    },
    setDetailVisible(visible: boolean) {
      if (disposed || visible === detailVisible) return
      detailVisible = visible
      redraw()
    },
    setPrimary(visible: boolean) {
      if (disposed || visible === primary) return
      primary = visible
      if (!visible) {
        cache.select([])
        roman?.pause()
        publish("preview")
      }
    },
    setOpacity(alpha: number) {
      if (disposed || !Number.isFinite(alpha)) return false
      const next = Math.min(1, Math.max(0, alpha))
      if (next === opacity) return true
      const entering = opacity === 0 && next > 0
      if (entering && !upload()) return false
      opacity = next
      imageStack.style.opacity = String(next)
      if (entering || next === 0) redraw()
      return true
    },
    dispose() {
      if (disposed) return
      disposed = true
      events.abort()
      cache.clear()
      roman?.dispose()
      if (romanFrame !== undefined) window?.cancelAnimationFrame(romanFrame)
      surface?.dispose()
      surface = undefined
      view = undefined
      placement = undefined
      source = undefined
      world.clear()
      group.remove()
    },
  }
}

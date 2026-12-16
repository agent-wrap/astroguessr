import type { Html } from "@effect/ui/html"
import type { BrowseImage } from "./apod-archive.js"
import type { GalleryItem } from "./gallery-data.js"
import { galleryDetail } from "./gallery-detail.js"
import { mosaicTiles, type MosaicRound, type MosaicTile } from "./mosaic.js"
import { planRomanDziTiles, romanDziSource } from "./roman-dzi.js"
import { actionButton } from "./ui-controls.js"

type Rect = MosaicRound["bounds"]
type Point = Readonly<{ x: number; y: number }>
type Tile = Omit<MosaicTile, "width" | "height"> & { readonly width?: number; readonly height?: number; readonly sourceRect?: Rect }
const whole: Rect = { x: 0, y: 0, width: 1, height: 1 }
const maxTiles = 24
const maxPending = 6
const zoomStep = 1.5
const size = new Intl.NumberFormat("en-US")
const pixels = (width: number, height: number) =>
  `${size.format(Math.round(width))} × ${size.format(Math.round(height))} px`

export function galleryOriginal<Msg>(h: Html.H<Msg>, { item, close }: {
  readonly item: GalleryItem
  readonly close: NoInfer<Msg>
}) {
  const { credit, license, source } = item.round.observation
  return originalDialog(h, { key: item.id, title: item.title, kicker: `Original · ${item.round.source}`, credit, license, source, close })
}

export function apodOriginal<Msg>(h: Html.H<Msg>, date: string, image: BrowseImage, close: NoInfer<Msg>) {
  if (image.kind === "catalog") {
    const { credit, license, source } = image.item.round.observation
    return originalDialog(h, { key: `apod:${date}`, title: image.title, kicker: "NASA APOD · Licensed release",
      credit, license, source, apodUrl: image.apodUrl, close })
  }
  return originalDialog(h, { key: `apod:${date}`, title: image.title, kicker: "NASA APOD · Image",
    credit: image.credit, license: image.license, source: image.releaseUrl, licenseUrl: image.licenseUrl,
    apodUrl: image.apodUrl, close })
}

function originalDialog<Msg>(h: Html.H<Msg>, { key, title, kicker, source, credit, license, licenseUrl, apodUrl, close }: {
  key: string; title: string; kicker: string; source: string; credit: string; license: string;
  licenseUrl?: string; apodUrl?: string; close: NoInfer<Msg>;
}) {
  const control = (label: string, text: string, action: string) => h.button.class("eu-btn gallery-original-control").attrs({
    type: "button", "data-variant": "secondary", "aria-label": label, title: label, "data-original-action": action,
  }).children(text)
  const credits = () => h.span.children(credit, " · ", licenseUrl && h.a.attrs({
    href: licenseUrl, target: "_blank", rel: "noopener noreferrer",
  }).children(license) || license)
  return h.dialog.key(key).class("gallery-original").attrs({
    "data-gallery-original": key, "aria-labelledby": "gallery-original-title",
    ...(apodUrl && { "data-apod-image": "" }),
  }).children(
    h.div.class("gallery-original-shell").children(
      h.header.class("gallery-original-head").children(
        h.div.children(
          h.p.class("gallery-original-kicker").children(kicker),
          h.h2.attr("id", "gallery-original-title").children(title),
        ),
        actionButton(h, close, { className: "gallery-original-close" })
          .attrs({ "data-original-close": "", autofocus: "" }).children(apodUrl && "Back to results" || "Close"),
      ),
      h.canvas.class("gallery-original-image").attrs({
        tabindex: "0", "aria-label": `Image of ${title}`, "aria-describedby": "gallery-original-help",
      }).children("The observation image needs Canvas 2D."),
      h.footer.class("gallery-original-foot").children(
        h.div.class("gallery-original-toolbar").attrs({ role: "group", "aria-label": "Image controls" }).children(
          control("Fit image", "Fit", "fit"), control("Zoom out", "−", "out"), control("Zoom in", "+", "in"),
          h.span.class("gallery-original-zoom").children("Fit"),
        ),
        h.div.class("gallery-original-meta").children(
          h.p.class("gallery-original-status").attrs({ role: "status" }).children(apodUrl && "Loading image…" || "Loading preview…"),
          h.div.class("gallery-original-credit").children(
            h.a.attrs({ href: source, target: "_blank", rel: "noopener noreferrer" }).children("Image source"),
            apodUrl && source !== apodUrl && h.span.children(" · ", h.a.attrs({
              href: apodUrl, target: "_blank", rel: "noopener noreferrer",
            }).children("NASA source")),
            h.span.class("gallery-original-credit-inline").children(" · ", credits()),
            !apodUrl && h.details.class("gallery-original-credit-compact").children(
              h.summary.children("Credits & license"),
              h.p.children(credits()),
            ),
          ),
        ),
        h.p.class("gallery-original-help").attr("id", "gallery-original-help")
          .children("Drag or use the arrow keys to pan. Scroll, pinch, or press plus or minus to zoom. Press 0 to fit."),
      ),
    ),
  )
}

function intersect(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  if (width > 1e-12 && height > 1e-12) return { x, y, width, height }
  return undefined
}

function originalSource(item: GalleryItem, base: string) {
  const { round } = item
  if (round.kind === "mosaic") {
    const { board } = round
    const crop = round.crop.bounds
    const dzi = romanDziSource(board)
    return {
      crop, aspect: (dzi?.height ?? board.height) / (dzi?.width ?? board.width), eagerDetail: false,
      width: dzi?.width ?? board.width, preview: board.imageUrl,
      plan(bounds: Rect, density: number): readonly Tile[] {
        if (dzi) return planRomanDziTiles(dzi, bounds, density)
        return mosaicTiles(board, bounds, density)
      },
    }
  }
  const detail = galleryDetail(round.observation, base)
  const highest = detail?.kind === "tiles" && detail.levels.at(-1) || undefined
  const full = detail?.kind === "image" && detail || undefined
  const dimensions = highest ?? full
  return {
    crop: whole, aspect: dimensions && dimensions.height / dimensions.width || 0, eagerDetail: detail?.kind !== "tiles",
    width: dimensions?.width ?? round.observation.imageWidth,
    preview: `${base}${round.observation.image.replace(".webp", "-960.webp")}`,
    plan(bounds: Rect, density: number): readonly Tile[] {
      if (full) return [{ id: full.src, url: full.src, bounds: whole, width: full.width, height: full.height }]
      if (detail?.kind !== "tiles") {
        const url = `${base}${round.observation.image}`
        return [{ id: url, url, bounds: whole }]
      }
      const requested = detail.levels.findIndex(level => level.width >= density)
      let index = requested
      if (index < 0) index = detail.levels.length - 1
      for (; index >= 0; index--) {
        const level = detail.levels[index]
        const visible = level?.tiles.filter(tile => intersect(bounds, tile.bounds)) ?? []
        if (visible.length <= maxTiles) return visible
      }
      return []
    },
  }
}

function apodSource(image: Extract<BrowseImage, { kind: "remote" }>): ReturnType<typeof originalSource> {
  return { crop: whole, aspect: 0, width: 0, preview: image.imageUrl, eagerDetail: false, plan: () => [] }
}

type LoadState = "loading" | "ready" | "failed"
type TileRequest = {
  readonly tile: Tile
  readonly image: HTMLImageElement
  state: LoadState
}

function present(dialog: HTMLDialogElement, source: ReturnType<typeof originalSource>, view: Window, external: boolean) {
  const imageCanvas = dialog.querySelector("canvas")
  const status = dialog.querySelector(".gallery-original-status")
  const zoom = dialog.querySelector(".gallery-original-zoom")
  const close = dialog.querySelector("[data-original-close]")
  if (!(imageCanvas instanceof HTMLCanvasElement) || !status || !zoom || !(close instanceof HTMLButtonElement)) {
    return () => {}
  }
  const canvas = imageCanvas
  const listeners = new AbortController(), { signal } = listeners
  const context = canvas.getContext("2d", { alpha: false })
  const { crop } = source
  const doc = dialog.ownerDocument
  const preview = doc.createElement("img")
  const requests = new Map<string, TileRequest>()
  const pointers = new Map<number, Point>()
  let plan: readonly Tile[] = [], frame = 0, settle = 0
  let previewState: LoadState = "loading"
  let aspect = source.aspect
  let nativeWidth = source.width
  let center = { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2 }
  let width = 0, height = 0, dpr = 1, fit = 1, scale = 0

  function limits() {
    fit = Math.min(width / crop.width, height / (crop.height * aspect))
    // Native tile coverage may require zooming beyond 1:1 on a large or high-DPI display.
    if (external) return Math.max(fit * 4, Math.min(fit * 8, nativeWidth / dpr))
    return Math.max(fit, nativeWidth / dpr * Math.max(1, width * dpr / 768, height * dpr / 768))
  }
  function within(value: number, low: number, high: number, half: number) {
    if (half * 2 >= high - low) return (low + high) / 2
    return Math.max(low + half, Math.min(high - half, value))
  }
  function clamp() {
    scale = Math.max(fit, Math.min(limits(), scale))
    center = {
      x: within(center.x, crop.x, crop.x + crop.width, width / scale / 2),
      y: within(center.y, crop.y, crop.y + crop.height, height / (scale * aspect) / 2),
    }
  }
  function viewport(): Rect | undefined {
    return intersect(crop, {
      x: center.x - width / scale / 2, y: center.y - height / (scale * aspect) / 2,
      width: width / scale, height: height / (scale * aspect),
    })
  }
  function cancel(image: HTMLImageElement) {
    image.onload = image.onerror = null
    image.removeAttribute("src")
  }
  function schedule() {
    if (!frame && !signal.aborted) frame = view.requestAnimationFrame(draw)
  }
  function pump() {
    let pending = 0
    for (const request of requests.values()) if (request.state === "loading") pending++
    for (const tile of plan) {
      if (pending >= maxPending || signal.aborted || !dialog.isConnected || !dialog.open) return
      if (requests.has(tile.id)) continue
      const image = doc.createElement("img")
      const request: TileRequest = { tile, image, state: "loading" }
      requests.set(tile.id, request)
      pending++
      image.decoding = "async"
      function receive(state: LoadState) {
        if (signal.aborted || requests.get(tile.id) !== request) return
        request.state = state
        image.onload = image.onerror = null
        if (state === "failed") image.removeAttribute("src")
        schedule()
        pump()
      }
      image.onload = () => {
        const valid = image.naturalWidth > 0 && image.naturalHeight > 0 &&
          (tile.width === undefined || image.naturalWidth === tile.width) &&
          (tile.height === undefined || image.naturalHeight === tile.height)
        if (valid && source.eagerDetail) {
          nativeWidth = image.naturalWidth
          aspect = image.naturalHeight / image.naturalWidth
          resize()
        }
        receive(valid && "ready" || "failed")
      }
      image.onerror = () => receive("failed")
      // Ordinary images can display the official JPEGs without CORS. Never read this canvas back.
      image.src = tile.url
    }
  }
  function refresh() {
    settle = 0
    if (!context || signal.aborted || previewState === "loading") return
    const bounds = scale && aspect && viewport() || source.eagerDetail && crop
    if (!bounds) return
    const density = scale * dpr
    plan = []
    if (source.eagerDetail || previewState === "failed" || density > preview.naturalWidth) plan = source.plan(bounds, density)
    if (!source.eagerDetail && previewState === "ready") {
      // The visible-tile cap can force a level coarser than the bitmap already on screen.
      plan = plan.filter(tile => (tile.sourceRect?.width ?? tile.width ?? 0) / tile.bounds.width >= preview.naturalWidth)
    }
    const current = new Set(plan.map(tile => tile.id))
    for (const [id, request] of requests) {
      if (current.has(id)) continue
      cancel(request.image)
      requests.delete(id)
    }
    pump()
    schedule()
  }
  function changed() {
    schedule()
    if (settle) view.clearTimeout(settle)
    settle = view.setTimeout(refresh, 100)
  }
  function resize() {
    const { width: nextWidth, height: nextHeight } = canvas.getBoundingClientRect()
    if (!nextWidth || !nextHeight) return
    const multiple = scale / fit || 1
    width = nextWidth
    height = nextHeight
    dpr = Math.min(3, view.devicePixelRatio || 1)
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
    if (aspect) {
      limits()
      scale = fit * multiple
      clamp()
    }
    changed()
  }
  function report(message: string) {
    if (status && status.textContent !== message) status.textContent = message
  }
  function draw() {
    frame = 0
    if (!context || signal.aborted || !dialog.isConnected || !dialog.open) return
    const ctx = context
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.fillStyle = "#09090b"
    ctx.fillRect(0, 0, canvas.width / dpr, canvas.height / dpr)
    const visible = aspect && scale && viewport()
    if (!visible) {
      if (previewState === "failed") report(external && "Image unavailable. Open the image source." || "Image unavailable")
      return
    }
    const yScale = scale * aspect
    const x = (u: number) => width / 2 + (u - center.x) * scale
    const y = (v: number) => height / 2 + (v - center.y) * yScale
    ctx.save()
    ctx.beginPath()
    ctx.rect(x(crop.x), y(crop.y), crop.width * scale, crop.height * yScale)
    ctx.clip()
    if (previewState === "ready") ctx.drawImage(preview, x(0), y(0), scale, yScale)
    let ready = 0, covered = 0, detailWidth = 0, detailHeight = 0
    for (const { image, tile, state } of requests.values()) {
      if (state !== "ready") continue
      const region = intersect(visible, tile.bounds)
      if (!region) continue
      const bounds = tile.bounds
      const rect = tile.sourceRect ?? { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight }
      ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height,
        x(bounds.x), y(bounds.y), bounds.width * scale, bounds.height * yScale)
      detailWidth = rect.width / bounds.width
      detailHeight = rect.height / bounds.height
      covered += region.width * region.height
      ready++
    }
    ctx.restore()
    const percent = Math.round(scale / fit * 100)
    if (zoom && zoom.textContent !== `${percent}%`) zoom.textContent = `${percent}%`
    const loading = settle || [...requests.values()].some(request => request.state === "loading") || requests.size < plan.length
    const failure = [...requests.values()].some(request => request.state === "failed")
    const complete = ready && covered >= visible.width * visible.height * (1 - 1e-7)
    const previewSize = pixels(preview.naturalWidth * crop.width, preview.naturalHeight * crop.height)
    const detailSize = pixels(detailWidth * crop.width, detailHeight * crop.height)
    if (complete) {
      report(`Detail · ${detailSize} across image frame`)
    } else if (ready) {
      report(`Partial detail · ${detailSize} in loaded regions${failure && " · some tiles unavailable" || ""}`)
    } else if (previewState === "ready") {
      if (external) report(previewSize)
      else report(`Preview · ${previewSize}${failure && " · detail unavailable" || loading && " · checking detail…" || ""}`)
    } else if (previewState === "loading" || loading) {
      report("Loading image…")
    } else {
      report("Image unavailable")
    }
  }
  function reset() {
    scale = fit
    clamp()
    changed()
  }
  function move(from: Point, to: Point, factor = 1) {
    if (!scale || !aspect) return
    const before = scale
    scale = Math.max(fit, Math.min(limits(), before * factor))
    center = {
      x: center.x + (from.x - width / 2) / before - (to.x - width / 2) / scale,
      y: center.y + ((from.y - height / 2) / before - (to.y - height / 2) / scale) / aspect,
    }
    clamp()
    changed()
  }
  function action(id: string) {
    if (!aspect || !scale) return
    if (id === "fit") reset()
    else if (id === "in" || id === "out") {
      const middle = { x: width / 2, y: height / 2 }
      move(middle, middle, id === "in" && zoomStep || 1 / zoomStep)
    }
  }
  function local(event: MouseEvent): Point {
    const { left, top } = canvas.getBoundingClientRect()
    return { x: event.clientX - left, y: event.clientY - top }
  }
  const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
  const distance = (a: Point, b: Point) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y))
  canvas.addEventListener("pointerdown", event => {
    if (event.button !== 0 || pointers.size >= 2) return
    canvas.focus({ preventScroll: true })
    canvas.setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, local(event))
    canvas.dataset["dragging"] = ""
  }, { signal })
  canvas.addEventListener("pointermove", event => {
    const previous = pointers.get(event.pointerId)
    if (!previous) return
    const next = local(event)
    pointers.set(event.pointerId, next)
    const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1]
    if (other) move(middle(previous, other), middle(next, other), distance(next, other) / distance(previous, other))
    else move(previous, next)
  }, { signal })
  const endPointer = ({ pointerId }: PointerEvent) => {
    pointers.delete(pointerId)
    if (!pointers.size) delete canvas.dataset["dragging"]
  }
  canvas.addEventListener("pointerup", endPointer, { signal })
  canvas.addEventListener("pointercancel", endPointer, { signal })
  canvas.addEventListener("lostpointercapture", endPointer, { signal })
  canvas.addEventListener("wheel", event => {
    event.preventDefault()
    let unit = 1
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) unit = 16
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) unit = height
    const point = local(event)
    move(point, point, Math.exp(Math.max(-1, Math.min(1, -event.deltaY * unit / 300))))
  }, { signal, passive: false })
  dialog.addEventListener("click", event => {
    if (event.target instanceof Element) action(event.target.closest("button")?.getAttribute("data-original-action") ?? "")
  }, { signal })
  const dismiss = (event: Event) => {
    event.preventDefault()
    close.click()
  }
  dialog.addEventListener("cancel", dismiss, { signal })
  view.addEventListener("keydown", event => {
    if (!(event.target instanceof Node) || !dialog.contains(event.target)) return
    // The app listens for sky shortcuts on window. Keep all modal keys local, including Tab.
    event.stopImmediatePropagation()
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    if (event.key === "Escape") {
      dismiss(event)
      return
    }
    const keyAction = new Map([["+", "in"], ["=", "in"], ["-", "out"], ["0", "fit"]]).get(event.key)
    const pan = new Map<string, Point>([
      ["ArrowLeft", { x: 72, y: 0 }], ["ArrowRight", { x: -72, y: 0 }],
      ["ArrowUp", { x: 0, y: 72 }], ["ArrowDown", { x: 0, y: -72 }],
    ]).get(event.key)
    if (!keyAction && !pan) return
    event.preventDefault()
    if (keyAction) action(keyAction)
    if (pan) move({ x: 0, y: 0 }, pan)
  }, { signal, capture: true })

  const layout = new ResizeObserver(resize)
  layout.observe(canvas)
  view.addEventListener("resize", resize, { signal })
  dialog.showModal()
  close.focus({ preventScroll: true })
  if (context) {
    preview.onload = () => {
      if (signal.aborted) return
      previewState = "ready"
      if (!aspect) aspect = preview.naturalHeight / preview.naturalWidth
      if (external) nativeWidth = preview.naturalWidth
      resize()
    }
    preview.onerror = () => {
      if (signal.aborted) return
      previewState = "failed"
      schedule()
      refresh()
    }
    preview.decoding = "async"
    if (external) preview.referrerPolicy = "no-referrer"
    preview.src = source.preview
  } else report("Image viewer unavailable")

  return () => {
    listeners.abort()
    layout.disconnect()
    view.cancelAnimationFrame(frame)
    view.clearTimeout(settle)
    for (const [id] of pointers) if (canvas.hasPointerCapture(id)) canvas.releasePointerCapture(id)
    pointers.clear()
    cancel(preview)
    for (const { image } of requests.values()) cancel(image)
    requests.clear()
    canvas.width = canvas.height = 0
    if (dialog.open) dialog.close()
  }
}

export function bindGalleryOriginal(root: HTMLElement, base: string, select: (id: string) => GalleryItem | undefined,
  apod: (date: string) => BrowseImage | undefined) {
  const view = root.ownerDocument.defaultView
  if (!view) return () => {}
  const triggerSelector = "[data-gallery-original-trigger]"
  let active: {
    dialog: HTMLDialogElement; id: string; dispose: () => void
  } | undefined
  function close(restoreFocus: boolean) {
    if (!active) return
    const { dispose, id } = active
    active = undefined
    dispose()
    if (!restoreFocus) return
    if (id.startsWith("apod:")) {
      for (const trigger of root.querySelectorAll<HTMLButtonElement>("[data-apod-original-trigger]")) {
        if (trigger.dataset["apodOriginalTrigger"] === id.slice(5)) trigger.focus({ preventScroll: true })
      }
      return
    }
    const current = root.querySelector(triggerSelector)
    // Rendering the blend controls can reuse the original button node for Peek.
    if (current instanceof HTMLButtonElement && !current.disabled &&
      current.getAttribute("data-gallery-original-trigger") === id) current.focus({ preventScroll: true })
  }
  function sync() {
    const dialog = root.querySelector("dialog[data-gallery-original]")
    if (dialog === active?.dialog) return
    close(!dialog)
    if (!(dialog instanceof HTMLDialogElement) || !view) return
    const id = dialog.dataset["galleryOriginal"] ?? ""
    if (id.startsWith("apod:")) {
      const image = apod(id.slice(5))
      if (image?.kind === "remote") active = { dialog, id, dispose: present(dialog, apodSource(image), view, true) }
      if (image?.kind === "catalog") {
        active = { dialog, id, dispose: present(dialog, originalSource(image.item, base), view, false) }
      }
    } else {
      const item = select(id)
      if (item) active = { dialog, id: item.id, dispose: present(dialog, originalSource(item, base), view, false) }
    }
  }
  const observer = new MutationObserver(sync)
  observer.observe(root, { childList: true, subtree: true })
  sync()
  return () => {
    observer.disconnect()
    close(false)
  }
}

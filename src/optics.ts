type ScreenPoint = readonly [number, number]
type Gesture = { center: ScreenPoint; span: number }

export const opticZoomStep = 1.3

export function drawOpticBackdrop(
  canvas: HTMLCanvasElement, image: HTMLImageElement,
  bounds = { x: 0, y: 0, width: 1, height: 1 },
) {
  const context = canvas.getContext("2d")
  if (!context) return
  const width = bounds.width * image.naturalWidth, height = bounds.height * image.naturalHeight
  const scale = Math.min(1, 256 / Math.max(width, height))
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  context.drawImage(image, bounds.x * image.naturalWidth, bounds.y * image.naturalHeight,
    width, height, 0, 0, canvas.width, canvas.height)
}

export type OpticalView = Readonly<{ w: number; h: number; width: number; height: number; left: number; top: number }>
type OpticalSource = Readonly<{
  width: () => number
  height: () => number
  draw: (view: OpticalView) => void
  ready?: EventTarget
}>

export function mountOptics(port: HTMLElement, source: OpticalSource) {
  let zoom = 1
  // Keep pan offsets in image pixels so the preview cannot change the main view.
  let x = 0, y = 0
  const pointers = new Map<number, ScreenPoint>()
  const lifecycle = new AbortController()
  const { signal } = lifecycle

  function ratios() {
    const width = source.width(), height = source.height()
    if (!width || !height || !port.clientWidth || !port.clientHeight) return { fit: 1, fill: 1 }
    const w = port.clientWidth / width, h = port.clientHeight / height
    return { fit: Math.min(w, h), fill: Math.max(w, h) }
  }
  const scale = () => ratios().fit * zoom

  function project() {
    const width = source.width(), height = source.height(), portW = port.clientWidth, portH = port.clientHeight
    if (!width || !height || !portW || !portH) return
    const factor = scale()
    const w = width * factor, h = height * factor
    port.toggleAttribute("data-exposure-framed", zoom === 1 && (w < portW - 1 || h < portH - 1))
    const clamp = (position: number, available: number) => Math.max(-available, Math.min(available, position))
    const limitX = Math.max(0, (w - portW) / 2)
    const limitY = Math.max(0, (h - portH) / 2)
    const shiftX = clamp(x * factor, limitX), shiftY = clamp(y * factor, limitY)
    if (port.closest("[data-primary='true']")) {
      x = shiftX / factor
      y = shiftY / factor
    }
    source.draw({ w: portW, h: portH, width: w, height: h, left: (portW - w) / 2 + shiftX, top: (portH - h) / 2 + shiftY })
  }

  function magnify(amount: number, origin: ScreenPoint = [0, 0]) {
    const before = scale()
    const limit = Math.max(8, zoom, 2 * fillZoom())
    zoom = Math.max(1, Math.min(limit, zoom * amount))
    const after = scale()
    x += origin[0] * (1 / after - 1 / before)
    y += origin[1] * (1 / after - 1 / before)
    project()
  }

  function pan(dx: number, dy: number) {
    const factor = scale()
    x += dx / factor
    y += dy / factor
    project()
  }

  const relative = (px: number, py: number): ScreenPoint => {
    const bounds = port.getBoundingClientRect()
    return [px - bounds.left - bounds.width / 2, py - bounds.top - bounds.height / 2]
  }

  function gesture(): Gesture | undefined {
    const [a, b] = pointers.values()
    if (!a) return undefined
    if (!b) return { center: a, span: 0 }
    return { center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], span: Math.hypot(a[0] - b[0], a[1] - b[1]) }
  }

  port.addEventListener("pointerdown", event => {
    if (event.button !== 0) return
    port.setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, relative(event.clientX, event.clientY))
    port.classList.add("dragging")
  }, { signal })
  port.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId)) return
    const before = gesture()
    pointers.set(event.pointerId, relative(event.clientX, event.clientY))
    const after = gesture()
    if (!before || !after) return
    if (before.span > 0 && after.span > 0) magnify(after.span / before.span, before.center)
    pan(after.center[0] - before.center[0], after.center[1] - before.center[1])
  }, { signal })
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    port.addEventListener(type, event => {
      if (event instanceof PointerEvent) pointers.delete(event.pointerId)
      if (pointers.size === 0) port.classList.remove("dragging")
    }, { signal })
  }
  port.addEventListener("wheel", event => {
    event.preventDefault()
    magnify(Math.exp(-event.deltaY * 0.002), relative(event.clientX, event.clientY))
  }, { signal, passive: false })
  port.addEventListener("keydown", event => {
    switch (event.key) {
      case "ArrowLeft": pan(35, 0); break
      case "ArrowRight": pan(-35, 0); break
      case "ArrowUp": pan(0, 35); break
      case "ArrowDown": pan(0, -35); break
      case "+": case "=": magnify(opticZoomStep); break
      case "-": magnify(1 / opticZoomStep); break
      case "0": fit(); break
      default: return
    }
    event.preventDefault()
  }, { signal })
  source.ready?.addEventListener("load", project, { signal })
  const observer = new ResizeObserver(project)
  observer.observe(port)

  function fillZoom() {
    const { fit, fill } = ratios()
    return fill / fit
  }
  function fit(fill = false) {
    zoom = 1
    if (fill) zoom = fillZoom()
    x = 0
    y = 0
    project()
  }
  function stop() {
    for (const id of pointers.keys()) {
      if (port.hasPointerCapture(id)) port.releasePointerCapture(id)
    }
    pointers.clear()
    port.classList.remove("dragging")
  }
  window.addEventListener("blur", stop, { signal })
  project()
  return {
    fit, magnify, stop,
    destroy() {
      stop()
      port.removeAttribute("data-exposure-framed")
      lifecycle.abort()
      observer.disconnect()
    },
  }
}

export function imageOpticalSource(image: HTMLImageElement): OpticalSource {
  return {
    width: () => image.naturalWidth, height: () => image.naturalHeight, ready: image,
    draw: ({ width, height, left, top }) => {
      image.style.width = `${width}px`
      image.style.height = `${height}px`
      image.style.transform = `translate(${left}px, ${top}px)`
    },
  }
}

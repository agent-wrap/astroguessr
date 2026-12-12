type ScreenPoint = readonly [number, number]
type Gesture = { center: ScreenPoint; span: number }
type Crop = readonly [left: number, top: number, right: number, bottom: number]

// These public mosaics have blank detector seams at the edges. The opening
// crop stays inside photographed sky; Fit still uses the original full frame.
const openingCrop = new Map<string, Crop>([
  ["64405c0691d6", [0.08, 0.07, 0.93, 0.94]],
  ["a875e8e469f9", [0.1, 0.13, 0.94, 0.82]],
  ["70a07c6e89ab", [0.19, 0.22, 0.83, 0.79]],
  ["9a65ff4969d3", [0.12, 0.19, 0.9, 0.81]],
])
const fullFrame: Crop = [0, 0, 1, 1]

export function mountOptics(port: HTMLElement, image: HTMLImageElement, frameId: string) {
  const [left, top, right, bottom] = openingCrop.get(frameId) ?? fullFrame
  let zoom = 1
  let x = 0, y = 0
  let fullScale = 1
  let fitted = false
  const pointers = new Map<number, ScreenPoint>()
  const lifecycle = new AbortController()
  const { signal } = lifecycle

  function scale() {
    if (!image.naturalWidth || !image.naturalHeight) return 1
    const aspect = port.clientWidth / image.naturalWidth
    const height = port.clientHeight / image.naturalHeight
    if (fitted) return Math.min(aspect, height) * zoom
    return Math.max(aspect / (right - left), height / (bottom - top)) * zoom
  }

  function project() {
    if (!image.naturalWidth || !port.clientWidth || !port.clientHeight) return
    const factor = scale()
    const w = image.naturalWidth * factor, h = image.naturalHeight * factor
    const clamp = (position: number, available: number) => Math.max(-available, Math.min(available, position))
    const primary = port.closest("[data-primary='true']")
    const limitX = Math.max(0, (w - port.clientWidth) / 2)
    const limitY = Math.max(0, (h - port.clientHeight) / 2)
    let centerX = 0, centerY = 0
    if (!fitted) {
      centerX = (1 - left - right) * w / 2
      centerY = (1 - top - bottom) * h / 2
    }
    let shiftX = clamp(centerX + x * factor / fullScale, limitX)
    let shiftY = clamp(centerY + y * factor / fullScale, limitY)
    if (primary) {
      fullScale = factor
      shiftX = clamp(centerX + x, limitX)
      shiftY = clamp(centerY + y, limitY)
      x = shiftX - centerX
      y = shiftY - centerY
    }
    image.style.width = `${w}px`
    image.style.height = `${h}px`
    image.style.transform = `translate(calc(-50% + ${shiftX}px), calc(-50% + ${shiftY}px))`
  }

  function magnify(amount: number, origin: ScreenPoint = [0, 0]) {
    const next = Math.max(1, Math.min(8, zoom * amount))
    const ratio = next / zoom
    x = origin[0] - (origin[0] - x) * ratio
    y = origin[1] - (origin[1] - y) * ratio
    zoom = next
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
    x += after.center[0] - before.center[0]
    y += after.center[1] - before.center[1]
    project()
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
      case "ArrowLeft": x += 35; break
      case "ArrowRight": x -= 35; break
      case "ArrowUp": y += 35; break
      case "ArrowDown": y -= 35; break
      case "+": case "=": magnify(1.3); break
      case "-": magnify(1 / 1.3); break
      case "0": fit(fitted); break
      default: return
    }
    event.preventDefault()
    project()
  }, { signal })
  image.addEventListener("load", project, { signal })
  const observer = new ResizeObserver(project)
  observer.observe(port)

  function fit(value: boolean) {
    fitted = value
    zoom = 1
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
      lifecycle.abort()
      observer.disconnect()
    },
  }
}

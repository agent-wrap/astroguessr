import type { MosaicRound } from "./mosaic.js"

type Point = readonly [number, number]
const clamp = (v: number, lower: number, upper: number) => Math.min(upper, Math.max(lower, v))
const step = 1.35

export function mountMosaicViewport(board: HTMLCanvasElement, clue: HTMLCanvasElement, image: HTMLImageElement, onPin: (point: Point) => void) {
  const lifecycle = new AbortController()
  const { signal } = lifecycle
  const pointers = new Map<number, Point>()
  let tap: { id: number; origin: Point } | undefined
  let zoom = 1, x = 0.5, y = 0.5
  let round: MosaicRound | undefined, guess: Point | undefined, revealed = false
  let frame = 0

  function surface(canvas: HTMLCanvasElement) {
    const { width: w, height: h } = canvas.getBoundingClientRect()
    if (!w || !h) return undefined
    const dpr = Math.min(2, window.devicePixelRatio)
    const width = Math.max(1, Math.round(w * dpr)), height = Math.max(1, Math.round(h * dpr))
    if (canvas.width !== width) canvas.width = width
    if (canvas.height !== height) canvas.height = height
    const ctx = canvas.getContext("2d")
    if (!ctx) return undefined
    ctx.setTransform(width / w, 0, 0, height / h, 0, 0)
    ctx.clearRect(0, 0, w, h)
    return { ctx, w, h }
  }
  function layout(w: number, h: number) {
    const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight) * zoom
    const iw = image.naturalWidth * scale, ih = image.naturalHeight * scale
    const limitX = Math.min(0.5, w / iw / 2), limitY = Math.min(0.5, h / ih / 2)
    return { left: w / 2 - clamp(x, limitX, 1 - limitX) * iw, top: h / 2 - clamp(y, limitY, 1 - limitY) * ih, iw, ih }
  }
  function drawBoard() {
    const view = surface(board)
    if (!view) return
    const { ctx, w, h } = view
    const { left, top, iw, ih } = layout(w, h)
    ctx.drawImage(image, left, top, iw, ih)
    if (round && revealed) {
      const box = round.bounds
      const bx = left + box.x * iw, by = top + box.y * ih
      ctx.strokeStyle = "#05090d"
      ctx.lineWidth = 5
      ctx.strokeRect(bx, by, box.width * iw, box.height * ih)
      ctx.strokeStyle = "#79ffcb"
      ctx.lineWidth = 2
      ctx.strokeRect(bx, by, box.width * iw, box.height * ih)
      if (guess) {
        ctx.beginPath()
        ctx.moveTo(left + guess[0] * iw, top + guess[1] * ih)
        ctx.lineTo(left + round.center[0] * iw, top + round.center[1] * ih)
        ctx.setLineDash([4, 4])
        ctx.stroke()
        ctx.setLineDash([])
      }
    }
    if (guess) {
      const px = left + guess[0] * iw, py = top + guess[1] * ih
      ctx.beginPath()
      ctx.moveTo(px, py - 7)
      ctx.lineTo(px + 7, py)
      ctx.lineTo(px, py + 7)
      ctx.lineTo(px - 7, py)
      ctx.closePath()
      ctx.fillStyle = "#111619"
      ctx.fill()
      ctx.strokeStyle = "#ffca82"
      ctx.lineWidth = 2
      ctx.stroke()
    }
  }
  function drawClue() {
    const view = surface(clue)
    if (!view || !round) return
    const { ctx, w, h } = view
    const crop = round.crop, factor = Math.min(w / crop.width, h / crop.height)
    const cw = crop.width * factor, ch = crop.height * factor
    ctx.drawImage(image, crop.x, crop.y, crop.width, crop.height, (w - cw) / 2, (h - ch) / 2, cw, ch)
  }
  function schedule() {
    if (frame) return
    frame = requestAnimationFrame(() => {
      frame = 0
      drawBoard()
      drawClue()
    })
  }
  function pan(dx: number, dy: number) {
    const { iw, ih, left, top } = layout(board.clientWidth, board.clientHeight)
    if (!iw || !ih) return
    x = (board.clientWidth / 2 - left - dx) / iw
    y = (board.clientHeight / 2 - top - dy) / ih
    normalize()
  }
  function normalize() {
    const w = board.clientWidth, h = board.clientHeight
    const { iw, ih, left, top } = layout(w, h)
    if (iw && ih) {
      x = (w / 2 - left) / iw
      y = (h / 2 - top) / ih
    }
    schedule()
  }
  function magnify(multiplier: number, origin: Point = [board.clientWidth / 2, board.clientHeight / 2]) {
    const w = board.clientWidth, h = board.clientHeight
    const { left, top, iw, ih } = layout(w, h)
    if (!iw || !ih) return
    const next = clamp(zoom * multiplier, 1, 12)
    const ratio = next / zoom
    x = (origin[0] - left + (w / 2 - origin[0]) / ratio) / iw
    y = (origin[1] - top + (h / 2 - origin[1]) / ratio) / ih
    zoom = next
    normalize()
  }
  function fit() {
    zoom = 1
    x = y = 0.5
    schedule()
  }
  function pin(at: Point) {
    if (revealed) return
    const { left, top, iw, ih } = layout(board.clientWidth, board.clientHeight)
    if (!iw || !ih) return
    const px = (at[0] - left) / iw, py = (at[1] - top) / ih
    if (px >= 0 && px <= 1 && py >= 0 && py <= 1) onPin([px, py])
  }
  const center = () => pin([board.clientWidth / 2, board.clientHeight / 2])
  const at = (event: MouseEvent): Point => {
    const rect = board.getBoundingClientRect()
    return [event.clientX - rect.left, event.clientY - rect.top]
  }
  function gesture(): { center: Point; span: number } | undefined {
    const [a, b] = pointers.values()
    if (!a) return undefined
    if (!b) return { center: a, span: 0 }
    return { center: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], span: Math.hypot(a[0] - b[0], a[1] - b[1]) }
  }
  const moved = (point: Point, origin: Point) => Math.hypot(point[0] - origin[0], point[1] - origin[1]) > 5

  board.addEventListener("pointerdown", event => {
    if (event.button !== 0) return
    const point = at(event)
    board.setPointerCapture(event.pointerId)
    pointers.set(event.pointerId, point)
    tap = undefined
    if (pointers.size === 1 && event.isPrimary) tap = { id: event.pointerId, origin: point }
  }, { signal })
  board.addEventListener("pointermove", event => {
    if (!pointers.has(event.pointerId)) return
    const point = at(event), before = gesture()
    const candidate = tap
    if (candidate?.id === event.pointerId) {
      if (!moved(point, candidate.origin) && !event.getCoalescedEvents?.().some(sample => moved(at(sample), candidate.origin))) return
      tap = undefined
    }
    pointers.set(event.pointerId, point)
    const after = gesture()
    if (!before || !after) return
    if (before.span > 0 && after.span > 0) magnify(after.span / before.span, before.center)
    const [ax, ay] = after.center, [bx, by] = before.center
    pan(ax - bx, ay - by)
  }, { signal })
  board.addEventListener("pointerup", event => {
    const point = at(event)
    if (tap?.id === event.pointerId && !moved(point, tap.origin)) pin(point)
    pointers.delete(event.pointerId)
    if (tap?.id === event.pointerId) tap = undefined
  }, { signal })
  const cancel = (event: PointerEvent) => {
    pointers.delete(event.pointerId)
    if (tap?.id === event.pointerId) tap = undefined
  }
  board.addEventListener("pointercancel", cancel, { signal })
  board.addEventListener("lostpointercapture", cancel, { signal })
  board.addEventListener("wheel", event => {
    event.preventDefault()
    tap = undefined
    magnify(Math.exp(-event.deltaY * 0.002), at(event))
  }, { signal, passive: false })
  board.addEventListener("keydown", event => {
    switch (event.key) {
      case "ArrowLeft": pan(35, 0); break
      case "ArrowRight": pan(-35, 0); break
      case "ArrowUp": pan(0, 35); break
      case "ArrowDown": pan(0, -35); break
      case "+": case "=": magnify(step); break
      case "-": magnify(1 / step); break
      case "0": fit(); break
      case "Enter": case " ": if (!event.repeat) center(); break
      default: return
    }
    event.preventDefault()
  }, { signal })
  const resize = new ResizeObserver(schedule)
  resize.observe(board)
  resize.observe(clue)
  schedule()

  return {
    center, fit, zoomIn: () => magnify(step), zoomOut: () => magnify(1 / step),
    update(nextRound: MosaicRound, nextGuess: Point | undefined, reveal: boolean) {
      if (round?.id !== nextRound.id || reveal && !revealed) fit()
      round = nextRound
      guess = nextGuess
      revealed = reveal
      schedule()
    },
    destroy() {
      lifecycle.abort()
      resize.disconnect()
      cancelAnimationFrame(frame)
    },
  }
}

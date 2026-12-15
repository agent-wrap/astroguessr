type Rect = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">
type Size = Pick<DOMRectReadOnly, "width" | "height">

const gap = 8
const clamp = (value: number, maximum: number) => Math.max(gap, Math.min(value, maximum - gap))
const overlaps = (a: Rect, b: Rect) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top

export function placeTourTip(target: Rect, tip: Size, viewport: Size, aim?: Rect) {
  const x = clamp((target.left + target.right - tip.width) / 2, viewport.width - tip.width)
  const y = clamp((target.top + target.bottom - tip.height) / 2, viewport.height - tip.height)
  const above = { left: x, top: target.top - tip.height - gap }
  const below = { left: x, top: target.bottom + gap }
  const left = { left: target.left - tip.width - gap, top: y }
  const right = { left: target.right + gap, top: y }
  const edgeX = viewport.width - tip.width - gap
  const edgeY = viewport.height - tip.height - gap
  const positions = [left, right, above, below]
  if (aim) positions.push({ left: gap, top: y }, { left: edgeX, top: y }, { left: x, top: gap }, { left: x, top: edgeY },
    { left: gap, top: gap }, { left: edgeX, top: gap }, { left: gap, top: edgeY }, { left: edgeX, top: edgeY })
  for (const position of positions) {
    const { left, top } = position
    if (left < gap || left > edgeX || top < gap || top > edgeY) continue
    const bounds = { left, top, right: left + tip.width, bottom: top + tip.height }
    if (overlaps(bounds, target) || aim && overlaps(bounds, aim)) continue
    return position
  }
  if (target.top > viewport.height - target.bottom) return { left: x, top: gap }
  return { left: x, top: clamp(below.top, viewport.height - tip.height) }
}

export function fitTourSky(frame: Rect, viewport: Size, obstacles: readonly Rect[]) {
  const x = (frame.left + frame.right) / 2, y = (frame.top + frame.bottom) / 2
  const dx = Math.max(48, viewport.width * .17), dy = Math.max(48, viewport.height * .14)
  const sky = { left: x - dx, top: y - dy, right: x + dx, bottom: y + dy }
  return obstacles.reduce<Rect[]>((pieces, obstacle) => pieces.flatMap(piece => {
    if (!overlaps(piece, obstacle)) return [piece]
    const left = Math.max(piece.left, obstacle.left), right = Math.min(piece.right, obstacle.right)
    return [
      { ...piece, right: left }, { ...piece, left: right },
      { left, right, top: piece.top, bottom: Math.max(piece.top, obstacle.top) },
      { left, right, top: Math.min(piece.bottom, obstacle.bottom), bottom: piece.bottom },
    ].filter(r => r.left < r.right && r.top < r.bottom)
  }), [sky])
}

export function bindTourSpotlight(app: HTMLElement) {
  const inert = new Set<HTMLElement>()
  const observer = new ResizeObserver(layout)
  let pane: HTMLElement | undefined, tip: HTMLElement | undefined, mask: HTMLElement | undefined
  let aim: HTMLElement | undefined, atlas: HTMLElement | undefined

  function layout() {
    if (!pane || !tip || !mask) return
    const bounds = pane.getBoundingClientRect()
    const viewport = { width: window.innerWidth, height: window.innerHeight }
    const l = Math.max(0, bounds.left), t = Math.max(0, bounds.top)
    const r = Math.min(viewport.width, bounds.right), b = Math.min(viewport.height, bounds.bottom)
    const target = { left: l, top: t, right: r, bottom: b }
    const frame = aim?.getBoundingClientRect()
    const keepClear = frame && {
      left: frame.left - 17, top: frame.top - 17, right: frame.right + 17, bottom: frame.bottom + 17,
    }
    const size = tip.getBoundingClientRect()
    let left = size.left, top = size.top
    if (!tip.closest("[data-phone]")) {
      ({ left, top } = placeTourTip(target, size, viewport, keepClear))
      tip.style.left = `${left}px`
      tip.style.top = `${top}px`
    }
    const holes = [target]
    if (frame) {
      const hud = app.querySelectorAll(".phone-top, .phone-bottom, .lock-console, .coordinate-ribbon, .utility, .help-tools, .pip-hit, .flight-frame-control[data-positioned]")
      holes.push(...fitTourSky(frame, viewport, [target, { left, top, right: left + size.width, bottom: top + size.height },
        ...Array.from(hud, item => item.getBoundingClientRect()).filter(rect => rect.width > 0 && rect.height > 0)]))
    }
    const ring = ({ left, top, right, bottom }: Rect) =>
      `${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px ${top}px`
    // Returning to the outer origin between holes keeps the connecting edges from filling.
    mask.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, ${holes.map(hole => `0 0, ${ring(hole)}`).join(", ")})`
  }

  function release(node: HTMLElement) {
    node.inert = false
    inert.delete(node)
  }

  function sync() {
    const ending = tip !== undefined
    const previouslyFocusedPane = pane?.contains(document.activeElement)
    const nextTip = app.querySelector<HTMLElement>(".tour-tip") ?? undefined
    if (!ending && !nextTip) return
    const nextPane = app.querySelector<HTMLElement>("[data-tour-target]") ?? undefined
    const nextMask = app.querySelector<HTMLElement>(".tour-mask") ?? undefined
    const nextAim = app.querySelector<HTMLElement>("[data-tour-aim]") ?? undefined
    atlas = app.querySelector<HTMLElement>("[data-tour-atlas]") ?? undefined
    if (pane !== nextPane || tip !== nextTip || mask !== nextMask || aim !== nextAim) {
      observer.disconnect()
      pane = nextPane
      tip = nextTip
      mask = nextMask
      aim = nextAim
      if (pane && tip && mask) {
        observer.observe(pane)
        observer.observe(tip)
      }
    }
    const blocked = new Set<HTMLElement>()
    if (pane && tip && mask) {
      const allowed = [pane, tip, mask]
      const frameControl = app.querySelector<HTMLElement>("[data-tour-frame-control]")
      if (atlas) allowed.push(atlas)
      if (frameControl) allowed.push(frameControl)
      function visit(parent: HTMLElement) {
        for (const node of parent.children) {
          if (!(node instanceof HTMLElement) || allowed.includes(node)) continue
          if (allowed.some(item => node.contains(item))) visit(node)
          else blocked.add(node)
        }
      }
      visit(app)
    }
    for (const node of inert) if (!blocked.has(node)) release(node)
    for (const node of blocked) {
      if (node.inert) continue
      node.inert = true
      inert.add(node)
    }
    layout()
    if (pane && tip && !pane.contains(document.activeElement) && !tip.contains(document.activeElement) &&
        !atlas?.contains(document.activeElement) && !document.activeElement?.closest("[data-tour-frame-control]")) {
      tip.querySelector<HTMLElement>("[data-tour-next]")?.focus({ preventScroll: true })
    }
    if (ending && !tip && (previouslyFocusedPane || document.activeElement === document.body)) {
      app.querySelector<HTMLElement>("[data-tour-launcher]")?.focus({ preventScroll: true })
    }
  }

  const changes = new MutationObserver(sync)
  changes.observe(app, { childList: true, subtree: true, attributes: true,
    attributeFilter: ["data-tour-target", "data-tour-aim", "data-tour-atlas", "data-tour-frame-control", "data-positioned"] })
  window.addEventListener("resize", layout)
  sync()
  return () => {
    observer.disconnect()
    changes.disconnect()
    window.removeEventListener("resize", layout)
    for (const node of inert) release(node)
  }
}

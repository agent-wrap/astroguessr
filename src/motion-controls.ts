import { type SkyMotion } from "./atlas.js"

interface CameraMotion {
  beginMotion(source: string, motion: SkyMotion, fine?: boolean): void
  endMotion(source: string): void
  stopMotion(): void
  stepMotion(motion: SkyMotion, fine?: boolean): void
}

const motions: readonly SkyMotion[] = [
  "pan-left", "pan-right", "pan-up", "pan-down", "roll-left", "roll-right", "zoom-in", "zoom-out",
]

export function bindMotionControls(root: HTMLElement, camera: () => CameraMotion | undefined) {
  const active = new Map<string, HTMLButtonElement>()
  const lifecycle = new AbortController()
  const options = { signal: lifecycle.signal }

  function target(event: Event) {
    if (!(event.target instanceof Element)) return undefined
    const button = event.target.closest("button[data-sky-motion]")
    if (!(button instanceof HTMLButtonElement) || button.disabled || !root.contains(button)) return undefined
    const motion = motions.find(value => value === button.dataset["skyMotion"])
    if (motion) return { button, motion }
    return undefined
  }
  function begin(source: string, button: HTMLButtonElement, motion: SkyMotion, fine: boolean) {
    const atlas = camera()
    if (!atlas || active.has(source)) return
    active.set(source, button)
    button.dataset["held"] = ""
    atlas.beginMotion(source, motion, fine)
  }
  function end(source: string) {
    const button = active.get(source)
    if (!button) return
    active.delete(source)
    if (![...active.values()].includes(button)) delete button.dataset["held"]
    camera()?.endMotion(source)
  }
  function stop() {
    for (const [source, button] of active) {
      delete button.dataset["held"]
      if (!source.startsWith("pointer:")) continue
      const pointer = Number(source.slice("pointer:".length))
      if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer)
    }
    active.clear()
    camera()?.stopMotion()
  }

  root.addEventListener("pointerdown", event => {
    const press = target(event)
    if (!press || event.button !== 0) return
    press.button.setPointerCapture(event.pointerId)
    begin(`pointer:${event.pointerId}`, press.button, press.motion, event.shiftKey)
  }, options)
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    root.addEventListener(type, event => {
      if (event instanceof PointerEvent) end(`pointer:${event.pointerId}`)
    }, options)
  }
  const activation = (event: KeyboardEvent) => event.key === " " || event.key === "Enter"
  root.addEventListener("keydown", event => {
    const press = target(event)
    if (!press || !activation(event) || event.altKey || event.metaKey || event.ctrlKey) return
    event.preventDefault()
    if (!event.repeat) begin(`key:${event.code}`, press.button, press.motion, event.shiftKey)
  }, options)
  window.addEventListener("keyup", event => {
    if (!activation(event)) return
    if (target(event)) event.preventDefault()
    end(`key:${event.code}`)
  }, options)
  root.addEventListener("focusout", event => {
    for (const [source, button] of active) {
      if (source.startsWith("key:") && event.target === button) end(source)
    }
  }, options)
  root.addEventListener("click", event => {
    const press = target(event)
    // Pointer and keyboard presses already stepped on down. A virtual click
    // without a preceding press still works for assistive technology.
    if (press && event.detail === 0 && !(event instanceof PointerEvent && event.pointerType)) {
      camera()?.stepMotion(press.motion, event.shiftKey)
    }
  }, options)
  window.addEventListener("blur", stop, options)
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop()
  }, options)
  return {
    stop,
    destroy() {
      stop()
      lifecycle.abort()
    },
  }
}

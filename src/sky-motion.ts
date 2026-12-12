export type SkyMotion =
  | "pan-left" | "pan-right" | "pan-up" | "pan-down"
  | "roll-left" | "roll-right" | "zoom-in" | "zoom-out"

const axes: Record<SkyMotion, readonly [axis: 0 | 1 | 2 | 3, sign: -1 | 1]> = {
  "pan-left": [0, -1], "pan-right": [0, 1], "pan-up": [1, -1], "pan-down": [1, 1],
  "roll-left": [2, -1], "roll-right": [2, 1], "zoom-in": [3, -1], "zoom-out": [3, 1],
}
type Travel = [horizontal: number, vertical: number, degrees: number, logScale: number]
type Move = (horizontal: number, vertical: number, degrees: number, logScale: number) => void
const speed: Travel = [0.42, 0.42, 70, 1.55]
const tap: Travel = [0.025, 0.025, 3, 0.096]
const delay = 130
const ramp = 200

// Integral of the linear speed ramp, in milliseconds at full speed.
function distance(age: number) {
  const elapsed = Math.max(0, age - delay)
  if (elapsed < ramp) return elapsed ** 2 / (2 * ramp)
  return elapsed - ramp / 2
}

export function cameraMotion(move: Move) {
  const held = new Map<string, { motion: SkyMotion; fine: boolean; since: number }>()
  let previous = 0

  function step(motion: SkyMotion, fine = false) {
    const [axis, sign] = axes[motion]
    const delta: Travel = [0, 0, 0, 0]
    let amount = tap[axis]
    if (fine) amount *= 0.24
    delta[axis] = amount * sign
    move(...delta)
  }

  return {
    step,
    begin(source: string, motion: SkyMotion, fine: boolean, now: number) {
      if (held.has(source)) return
      if (!held.size) previous = now
      held.set(source, { motion, fine, since: now })
      step(motion, fine)
    },
    end(source: string) { held.delete(source) },
    stop() { held.clear() },
    active() { return held.size > 0 },
    advance(now: number) {
      if (!held.size) return
      const from = Math.max(previous, now - 40)
      previous = now
      const positive: Travel = [0, 0, 0, 0]
      const negative: Travel = [0, 0, 0, 0]
      for (const { motion, fine, since } of held.values()) {
        const [axis, sign] = axes[motion]
        let travel = speed[axis] * (distance(now - since) - distance(from - since)) / 1000
        if (fine) travel *= 0.24
        if (sign > 0) positive[axis] = Math.max(positive[axis], travel)
        else negative[axis] = Math.max(negative[axis], travel)
      }
      const x = positive[0] - negative[0], y = positive[1] - negative[1]
      const angle = positive[2] - negative[2], zoom = positive[3] - negative[3]
      if (x || y || angle || zoom) move(x, y, angle, zoom)
    },
  }
}

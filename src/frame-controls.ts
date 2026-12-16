import type { Point } from "./catalog.js"

export type FrameBounds = readonly [left: number, top: number, right: number, bottom: number]

export function frameBounds(points: Iterable<Point | undefined>): FrameBounds | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
  for (const point of points) {
    if (!point) continue
    left = Math.min(left, point[0])
    top = Math.min(top, point[1])
    right = Math.max(right, point[0])
    bottom = Math.max(bottom, point[1])
  }
  if (left <= right && top <= bottom) return [left, top, right, bottom]
  return undefined
}

export function projectedFrame(project: (point: Point) => Point | undefined, placement: (u: number, v: number) => Point | undefined) {
  const points: Array<Point | undefined> = []
  for (let i = 0; i <= 8; i++) {
    const t = i / 8
    const edge: readonly Point[] = [[t, 0], [1, t], [1 - t, 1], [0, 1 - t]]
    for (const [u, v] of edge) {
      const point = placement(u, v)
      points.push(point && project(point))
    }
  }
  return frameBounds(points)
}

const intersects = (a: FrameBounds, b: FrameBounds) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1]
export const frameControlGap = 8
export const maxFrameControlWidth = 232

export function frameControlWidth(viewWidth: number, shown: boolean, frame?: FrameBounds): number | undefined {
  if (!frame) return undefined
  const visibleWidth = Math.min(viewWidth, frame[2]) - Math.max(0, frame[0])
  const width = Math.floor(Math.min(maxFrameControlWidth, viewWidth - 2 * frameControlGap, visibleWidth))
  // The compact plate needs room for a 44px input, the percent, and its edges.
  if (width >= 80 + (!shown && 4 || 0)) return width
  return undefined
}

export function positionFrameControl(
  width: number, height: number, box: Point, blocks: readonly FrameBounds[], frame?: FrameBounds,
): { position: Point; attached: boolean } | undefined {
  const gap = frameControlGap
  const maxX = width - box[0] - gap, maxY = height - box[1] - gap
  if (maxX < gap || maxY < gap) return
  let mid = width / 2, preferredY = maxY, onScreen: FrameBounds | undefined
  if (frame && intersects(frame, [0, 0, width, height])) {
    onScreen = frame
    mid = (frame[0] + frame[2]) / 2
    preferredY = frame[3] + gap
  }
  const x = Math.max(gap, Math.min(maxX, mid - box[0] / 2))
  const valid = (left: number, top: number, avoid: readonly FrameBounds[]) =>
    left >= gap && left <= maxX && top >= gap && top <= maxY &&
    !avoid.some(block => intersects([left, top, left + box[0], top + box[1]], block))
  if (onScreen && valid(x, preferredY, blocks)) return { position: [x, preferredY], attached: true }

  const find = (avoid: readonly FrameBounds[]) => {
    let best: Point | undefined, distance = Infinity
    const xs = [x, gap, maxX], ys = [gap, maxY, Math.min(maxY, Math.max(gap, preferredY))]
    for (const [left, top, right, bottom] of avoid) {
      xs.push(left - box[0] - gap, right + gap)
      ys.push(top - box[1] - gap, bottom + gap)
    }
    for (const left of xs) for (const top of ys) {
      if (!valid(left, top, avoid)) continue
      const next = Math.abs(left - x) + Math.abs(top - preferredY)
      if (next < distance) { best = [left, top]; distance = next }
    }
    return best
  }
  // A close zoom can fill the viewport. Prefer open sky, but keep the control reachable.
  const position = onScreen && find([...blocks, onScreen]) || find(blocks)
  if (position) return { position, attached: false }
  return undefined
}

export const defaultRevealOpacity = 50
export function observationOpacityInput(value: number, previous: number, committed: boolean) {
  return { blendOpacity: value, lastBlendOpacity: value || previous, observationOn: !committed || value > 0 }
}

export function nextObservationOpacity(on: boolean, previous: number) {
  if (on) return 0
  return previous || defaultRevealOpacity
}

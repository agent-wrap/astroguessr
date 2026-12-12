const rad = Math.PI / 180
const deg = 1 / rad
const vector = ([a, d]) => [Math.cos(a * rad) * Math.cos(d * rad), Math.sin(a * rad) * Math.cos(d * rad), Math.sin(d * rad)]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
export const wrap = x => (x % 360 + 360) % 360

export function separation(a, b) {
  const dl = (b[0] - a[0]) * rad / 2
  const db = (b[1] - a[1]) * rad / 2
  const h = Math.sin(db) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dl) ** 2
  return 2 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h)))) * deg
}

// Gnomonic projection makes the small field's great-circle edges straight, including across RA=0.
export function fieldContains(point, center, footprint) {
  const c = vector(center)
  const e = [-Math.sin(center[0] * rad), Math.cos(center[0] * rad), 0]
  const n = cross(c, e)
  const project = p => {
    const v = vector(p), z = dot(c, v)
    return z > 0 ? [dot(v, e) / z, dot(v, n) / z] : null
  }
  const p = project(point), ring = footprint.map(project)
  if (!p || ring.some(q => !q)) return false
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j], [bx, by] = ring[i], [x, y] = p
    const dx = bx - ax, dy = by - ay
    if (Math.abs(dx * (y - ay) - dy * (x - ax)) <= 1e-12 * Math.hypot(dx, dy)
      && (x - ax) * (x - bx) + (y - ay) * (y - by) <= 1e-24) return true
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside
  }
  return inside
}

export function score(round, pin, distance) {
  const angle = separation(pin, round.center)
  const within = fieldContains(pin, round.center, round.footprint)
  const error = Math.abs(Math.log10(distance / round.distanceLy))
  return {
    angle, within, error,
    direction: within ? 5000 : Math.min(4999, Math.round(5000 * Math.exp(-angle / round.difficultyDeg))),
    distance: Math.round(5000 * Math.exp(-error / 1.3)),
  }
}

export function dailyRounds(rounds, day) {
  let state = 2166136261
  for (const c of day) state = Math.imul(state ^ c.charCodeAt(0), 16777619)
  const list = [...rounds].sort((a, b) => a.id.localeCompare(b.id, "en"))
  for (let i = list.length - 1; i > 0; i--) {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    const j = (state >>> 0) % (i + 1)
    ;[list[i], list[j]] = [list[j], list[i]]
  }
  return list.slice(0, 5)
}

const galacticBasis = [
  [-0.0548755604, -0.8734370902, -0.4838350155],
  [0.4941094279, -0.4448296300, 0.7469822445],
  [-0.8676661490, -0.1980763734, 0.4559837762],
]
export function galactic(point) {
  const [x, y, z] = galacticBasis.map(axis => dot(axis, vector(point)))
  return [wrap(Math.atan2(y, x) * deg), Math.atan2(z, Math.hypot(x, y)) * deg]
}

export function offset(center, east, north) {
  const [a, d] = center.map(x => x * rad)
  const p = vector(center)
  const e = [-Math.sin(a), Math.cos(a), 0]
  const n = [-Math.cos(a) * Math.sin(d), -Math.sin(a) * Math.sin(d), Math.cos(d)]
  const [x, y, z] = p.map((v, i) => v + e[i] * Math.tan(east * rad) + n[i] * Math.tan(north * rad))
  return [wrap(Math.atan2(y, x) * deg), Math.atan2(z, Math.hypot(x, y)) * deg]
}

export const minLog = Math.log10(384400 / 9.46073047258e12)
export const maxLog = Math.log10(46.3e9)
export const landmarks = [
  ["Moon", 10 ** minLog], ["Sun", 1 / 63241.077], ["Proxima", 4.246],
  ["Galactic center", 26700], ["Andromeda", 2.54e6], ["Virgo cluster", 54e6],
  ["z ≈ 1", 11.1e9], ["CMB", 10 ** maxLog],
]
export function formatDistance(ly) {
  if (ly < 1e-6) return `${Math.round(ly * 9.46073047258e12).toLocaleString("en")} km`
  if (ly < 1) return `${Number((ly * 63241.077).toPrecision(3))} AU`
  if (ly < 1000) return `${Number(ly.toPrecision(3))} ly`
  const [factor, unit] = ly >= 1e9 ? [1e9, "B"] : ly >= 1e6 ? [1e6, "M"] : [1e3, "k"]
  return `${Number((ly / factor).toPrecision(3))} ${unit}ly`
}

export function sexagesimal(point) {
  const format = (x, unit, min, sec, cycle) => {
    const total = Math.round(Math.abs(x) * 3600) % cycle
    const pad = n => String(n).padStart(2, "0")
    return `${pad(Math.floor(total / 3600))}${unit}${pad(Math.floor(total / 60) % 60)}${min}${pad(total % 60)}${sec}`
  }
  return [format(wrap(point[0]) / 15, "h ", "m ", "s", 86400),
    `${point[1] < 0 ? "−" : "+"}${format(point[1], "° ", "′ ", "″", Infinity)}`]
}

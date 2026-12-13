import type { Html } from "@effect/ui/html"
import { Result } from "effect"
import { sexagesimal } from "./astro.js"
import type { Point } from "./catalog.js"
import { formatSeparation, greatCircle } from "./sky-geometry.js"

type Sighting = { readonly point: Point; readonly rangeLy: number }

export interface RevealComparisonInput {
  readonly guess: Sighting
  readonly target: Sighting
  readonly angleDeg: number
  readonly skyPoints: number
  readonly rangePoints: number
}

const number = new Intl.NumberFormat("en-US")
const kilometresPerLy = 9.46073047258e12
const observer = [140, 75] satisfies Point
const plotRadius = 57
const guessInk = "#ffca82"
const targetInk = "#79ffcb"
const background = "#07151b"
const muted = "#aebfc7"

function significant(value: number, digits: number) {
  const rounded = Number(value.toPrecision(digits))
  if (rounded < 0.001 || rounded >= 1e15) return rounded.toExponential().replace("e+", "e")
  return new Intl.NumberFormat("en-US", { maximumSignificantDigits: digits }).format(rounded)
}

function readableRange(ly: number, digits: number) {
  if (ly === 0) return "0 ly"
  if (ly >= 1e9) return `${significant(ly / 1e9, digits)} Bly`
  if (ly >= 1e6) return `${significant(ly / 1e6, digits)} Mly`
  if (ly >= 1e3) return `${significant(ly / 1e3, digits)} kly`
  if (ly >= 1) return `${significant(ly, digits)} ly`
  if (ly >= 1e-6) return `${significant(ly * 63_241.077, digits)} AU`
  const km = ly * kilometresPerLy
  if (km >= 1) return `${significant(km, digits)} km`
  return `${significant(km * 1000, digits)} m`
}

function sightingText(sighting: Sighting, digits: number) {
  const [ra, dec] = sexagesimal(sighting.point)
  return { ra, dec, range: readableRange(sighting.rangeLy, digits), rangeLy: sighting.rangeLy }
}

function rayPoint(radians: number, radius: number): Point {
  return [observer[0] + radius * Math.sin(radians), observer[1] - radius * Math.cos(radians)]
}

export function calculateRangeDiagram(guess: Sighting, target: Sighting) {
  if (!Number.isFinite(guess.rangeLy) || !Number.isFinite(target.rangeLy) || guess.rangeLy <= 0 || target.rangeLy <= 0) {
    return Result.fail(new RangeError("The diagram needs positive, finite ranges"))
  }
  const farLog = Math.log(Math.max(guess.rangeLy, target.rangeLy))
  const nearLog = Math.log(Math.min(guess.rangeLy, target.rangeLy))
  const logRatio = farLog - nearLog
  // Both rays use the same radial power curve. When linear would collapse
  // the nearer endpoint into the observer, choose a curve that keeps it visible.
  let exponent = 1
  if (logRatio > -Math.log(0.28)) exponent = -Math.log(0.28) / logRatio
  const radius = (rangeLy: number) => plotRadius * Math.exp((Math.log(rangeLy) - farLog) * exponent)
  const angleDeg = greatCircle(guess.point, target.point).angle
  const half = angleDeg * Math.PI / 360
  const guessEnd = rayPoint(-half, radius(guess.rangeLy))
  const targetEnd = rayPoint(half, radius(target.rangeLy))
  return Result.succeed({ observer, guessEnd, targetEnd, angleDeg, half, exponent })
}

export function compareReveal(input: RevealComparisonInput) {
  const { guess, target, skyPoints, rangePoints, angleDeg } = input
  const calculated = calculateRangeDiagram(guess, target)
  if (Result.isFailure(calculated)) return Result.fail(calculated.failure)
  const diagram = calculated.success
  const rangeDeltaLy = guess.rangeLy - target.rangeLy
  const ratio = guess.rangeLy / target.rangeLy
  const factor = Math.max(guess.rangeLy, target.rangeLy) / Math.min(guess.rangeLy, target.rangeLy)
  let digits = 6
  if (rangeDeltaLy && Number.isFinite(factor)) {
    digits = Math.min(17, Math.max(digits, 2 - Math.floor(Math.log10(Math.abs(rangeDeltaLy) / target.rangeLy))))
  }
  let rangeMiss = "Exact match"
  let rangeFactor = "Same range (1×)"
  if (rangeDeltaLy) {
    const amount = readableRange(Math.abs(rangeDeltaLy), 6)
    const factorLabel = `${significant(factor, digits)}×`
    if (rangeDeltaLy > 0) {
      rangeMiss = `${amount} farther than target`
      rangeFactor = `Guess is ${factorLabel} the target range`
    } else {
      rangeMiss = `${amount} nearer than target`
      rangeFactor = `Target is ${factorLabel} your guessed range`
    }
  }
  let scale = "Linear ranges"
  if (diagram.exponent < 1) scale = "Compressed ranges"
  let angularMiss = formatSeparation(angleDeg)
  if (angleDeg === 0) angularMiss = "0°"
  return Result.succeed({
    guess: sightingText(guess, digits),
    target: sightingText(target, digits),
    angleDeg, angularMiss, rangeDeltaLy, ratio, factor, rangeMiss, rangeFactor, scale, diagram,
    points: `Sky ${number.format(skyPoints)} / 5,000 · Range ${number.format(rangePoints)} / 5,000`,
    rangeExplanation: "Range runs from the observer along your chosen direction. Equal moves on the range slider multiply the distance. Points depend on the ratio to the target range, not the difference in light-years.",
  })
}

type Comparison = Result.Result.Success<ReturnType<typeof compareReveal>>

export function renderRangeDiagram<Msg>(h: Html.H<Msg>, comparison: Comparison) {
  const { diagram, angularMiss, scale, rangeMiss, rangeFactor } = comparison
  const { guessEnd, targetEnd, half } = diagram
  const [ox, oy] = observer
  const line = (start: Point, end: Point, stroke: string, width: string, dash?: string) => h.line.attrs({
    x1: String(start[0]), y1: String(start[1]), x2: String(end[0]), y2: String(end[1]),
    stroke, "stroke-width": width, "stroke-dasharray": dash, "stroke-linecap": "round",
  })
  const ring = ([x, y]: Point, r: number, stroke: string, fill: string) => h.circle.attrs({
    cx: String(x), cy: String(y), r: String(r), stroke, fill, "stroke-width": "1.4",
  })
  const diamond = ([x, y]: Point, r: number) => h.polygon.attrs({
    points: `${x},${y - r} ${x + r},${y} ${x},${y + r} ${x - r},${y}`,
    stroke: guessInk, fill: background, "stroke-width": "1.4", "stroke-linejoin": "round",
  })
  const label = (text: string, x: number, y: number, color: string, align: string) => h.svgText.attrs({
    x: String(x), y: String(y), fill: color, "text-anchor": align,
  }).children(text)
  const arcStart = rayPoint(-half, 12)
  const arcEnd = rayPoint(half, 12)
  const description = `You guessed ${comparison.guess.range}; target ${comparison.target.range}. ` +
    `Angular miss ${angularMiss}. ${rangeMiss}. ${rangeFactor}. ` +
    `Face-on view of both sightlines. ${scale}; both rays use the same radial scale.`
  return h.svg.attrs({
    width: "280", height: "124", viewBox: "0 0 280 124", role: "img",
    "aria-label": description, "data-range-diagram": "",
    style: "display:block;width:100%;max-width:320px;height:auto;margin-inline:auto",
  }).children(
    h.g.attrs({ "aria-hidden": "true", "font-family": "ui-monospace,monospace", "font-size": "10" }).children(
      ...[19, 38, 57].map(r => h.path.attrs({
        d: `M ${ox - r} ${oy} A ${r} ${r} 0 0 1 ${ox + r} ${oy}`,
        fill: "none", stroke: muted, "stroke-opacity": ".26", "stroke-dasharray": "1 3",
      })),
      h.path.attrs({ d: `M ${ox - 70} ${oy} H ${ox + 70}`, fill: "none", stroke: muted, "stroke-opacity": ".27" }),
      line(observer, targetEnd, targetInk, "1.6"),
      line(observer, guessEnd, guessInk, "1.6", "3 3"),
      half > 0 && h.path.attrs({
        d: `M ${arcStart.join(" ")} A 12 12 0 0 1 ${arcEnd.join(" ")}`,
        fill: "none", stroke: muted, "stroke-width": ".9",
      }),
      ring(targetEnd, 8, targetInk, "none"),
      diamond(guessEnd, 4),
      ring(observer, 2.4, muted, background),
      diamond([16, 95], 4),
      label("Your guess", 25, 98, guessInk, "start"),
      ring([231, 95], 4, targetInk, "none"),
      label("Target", 269, 98, targetInk, "end"),
      label("Observer", ox, 92, muted, "middle"),
      label(`${scale} · face-on ray plane`, ox, 115, muted, "middle"),
    ),
  )
}

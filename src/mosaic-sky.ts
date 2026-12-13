import { Result } from "effect"
import { offset, separation } from "./astro.js"
import type { Observation, Point } from "./catalog.js"
import type { MosaicBoard, MosaicRound } from "./mosaic.js"

type Release = Readonly<{
  referenceSize: Point
  referencePixel: Point
  referenceSky: Point
  cd: readonly [Point, Point]
  context: Pick<Observation, "distanceLy" | "uncertaintyLy" | "distanceSource" | "distanceCitation" |
    "difficultyDeg" | "filters" | "colors" | "hint" | "constellation" | "explanation">
}>

// FITS-style AVM ICRS TAN headers from the official uncropped release JPEGs.
const releases: ReadonlyMap<string, Release> = new Map<string, Release>([
  ["large-magellanic-cloud", {
    referenceSize: [52205, 31171], referencePixel: [27988, 13338], referenceSky: [80.1214985384, -69.4588501401],
    cd: [[-4.070116412649e-6, 3.028326481237e-5], [3.028326481237e-5, 4.070116412649e-6]],
    context: {
      distanceLy: 162000, uncertaintyLy: 3500, difficultyDeg: 20,
      distanceSource: "https://doi.org/10.1038/s41586-019-0999-4",
      distanceCitation: "Parent-system range to the Large Magellanic Cloud, rounded from detached eclipsing binaries (Pietrzyński et al., 2019). The game uses a conservative uncertainty; this is not the distance to each star in the crop.",
      filters: ["F062", "F087", "F106", "F146", "F158", "F184", "F213"],
      colors: ["Blue: F062", "Cyan: F087 + F106", "Green: F146 + F158", "Orange: F184", "Red: F213"],
      hint: "Look well south of the Milky Way plane for the crowded bar of a nearby satellite galaxy. Match the pattern and orientation of the stars, not just their colors.",
      constellation: "Dorado / Mensa region",
      explanation: "This crop is part of Roman’s calibration mosaic of the Large Magellanic Cloud. Its range is the distance to the parent galaxy, not to individual foreground or background objects.",
    },
  }],
  ["galactic-center", {
    referenceSize: [97501, 107819], referencePixel: [91817, 95802], referenceSky: [269.012781144, -28.4497401326],
    cd: [[1.507574706920e-5, 2.657750600817e-5], [2.657750600817e-5, -1.507574706920e-5]],
    context: {
      distanceLy: 26670, uncertaintyLy: 320, difficultyDeg: 31,
      distanceSource: "https://doi.org/10.1051/0004-6361/201935656",
      distanceCitation: "Parent-region range to the Galactic Center, rounded from the geometric S2 orbit around Sgr A* (GRAVITY Collaboration, 2019). The game uses a conservative uncertainty; this is not the distance to each star or dust cloud in the crop.",
      filters: ["F062", "F106", "F158", "F184", "F213"],
      colors: ["Blue: F062 + F106", "Green: F158", "Red: F184 + F213"],
      hint: "Look along the bright, dusty inner Milky Way. Structures in Roman’s infrared crop may look different in an optical survey; use their positions and neighboring stars.",
      constellation: "Sagittarius region",
      explanation: "This crop is part of Roman’s commissioning mosaic toward the inner Milky Way. Its benchmark range is to the Galactic Center; the photographed field also contains material at other distances.",
    },
  }],
])

const rad = Math.PI / 180

function positionAngle([ra, dec]: Point, [toRa, toDec]: Point) {
  const deltaRa = (toRa - ra) * rad
  const d = dec * rad, toD = toDec * rad
  const east = Math.sin(deltaRa) * Math.cos(toD)
  const north = Math.cos(d) * Math.sin(toD) - Math.sin(d) * Math.cos(toD) * Math.cos(deltaRa)
  return (Math.atan2(east, north) / rad + 360) % 360
}

function skyAt(release: Release, x: number, y: number): Point {
  // Normalized image edges map to FITS pixel edges at 0.5 and N+0.5, with Y reversed.
  const dx = x * release.referenceSize[0] + .5 - release.referencePixel[0]
  const dy = (1 - y) * release.referenceSize[1] + .5 - release.referencePixel[1]
  const [east, north] = release.cd
  return offset(release.referenceSky, Math.atan((east[0] * dx + east[1] * dy) * rad) / rad,
    Math.atan((north[0] * dx + north[1] * dy) * rad) / rad)
}

export function mosaicSkyObservation(
  board: MosaicBoard & { readonly overview?: { readonly width: number } },
  round: MosaicRound,
): Result.Result<Observation, Error> {
  const release = releases.get(board.id)
  if (!release || board.source !== `https://science.nasa.gov/asset/roman/${board.id}/`) {
    return Result.fail(new Error("No verified astrometry is available for this mosaic."))
  }
  const { x, y, width, height } = round.crop
  const [roundWidth, roundHeight] = round.imageSize
  if (round.boardId !== board.id || roundWidth !== board.width || roundHeight !== board.height ||
    ![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width <= 0 || height <= 0 ||
    x + width > board.width || y + height > board.height) {
    return Result.fail(new Error("The mosaic crop does not match its source raster."))
  }
  const left = x / board.width, right = (x + width) / board.width
  const top = y / board.height, bottom = (y + height) / board.height
  const midX = (left + right) / 2, midY = (top + bottom) / 2
  const center = skyAt(release, midX, midY)
  const up = positionAngle(center, skyAt(release, midX, top))
  const leftOfCenter = positionAngle(center, skyAt(release, left, midY))
  let imageAxes: Pick<Observation, "imageUpPositionAngleDeg"> = {}
  if (Math.sin((leftOfCenter - up) * rad) > 0) imageAxes = { imageUpPositionAngleDeg: up }
  const footprint = [skyAt(release, left, top), skyAt(release, right, top),
    skyAt(release, right, bottom), skyAt(release, left, bottom)]
  const fovDeg: Point = [separation(skyAt(release, left, midY), skyAt(release, right, midY)),
    separation(skyAt(release, midX, top), skyAt(release, midX, bottom))]
  const overviewWidth = board.overview?.width ?? board.width
  return Result.succeed({
    ...release.context,
    ...imageAxes,
    id: round.id, name: `${board.title} · Roman crop`, image: board.imagePath,
    imageWidth: overviewWidth, compactWidth: overviewWidth, telescope: "Roman", instrument: "Wide Field Instrument",
    center, footprint, fovDeg, source: board.source, credit: board.credit, license: board.license,
    astrometry: "Official release AVM, ICRS TAN; independently cross-checked against Gaia DR3 star positions.",
  })
}

import type { Observation } from "./catalog.js"
import type { MosaicBoard } from "./mosaic.js"
import type { Difficulty } from "./sky-difficulty.js"

// Judge the actual clue at Fit scale, not the target name or the number of stars.
const hardCatalogClues = new Set([
  "euclid-ic342", // The very faint spiral is lost among foreground stars at Fit scale.
])

// Exact manifest windows, not array offsets. Only admit landmarks that remain
// visible when the sampler shrinks and shifts the crop within the window.
const landmarkWindows = new Map<string, ReadonlySet<string>>([
  ["large-magellanic-cloud", new Set([
    // Blue emission knots and large nebular arcs.
    "6028:315:1400:1050", "2167:1099:1552:1164", "3161:1214:1248:936",
    "4423:2055:1248:936", "5187:1998:1400:1050", "3084:2839:1400:1050", "4346:3680:1400:1050",
    "8055:4464:1552:1164", "4270:5305:1552:1164", "5264:5419:1248:936",
    "7787:5419:1248:936", "8552:5362:1400:1050",
  ])],
  ["galactic-center", new Set([
    // High contrast, structured dust filaments against the star field.
    "3665:3375:1668:1251", "4575:3308:1848:1386", "2165:4375:1668:1251", "3075:4308:1848:1386",
    "4260:4445:1480:1110", "575:5308:1848:1386", "1760:5445:1480:1110", "2665:5375:1668:1251",
    "3575:5308:1848:1386", "4760:5445:1480:1110", "5665:5375:1668:1251", "6575:5308:1848:1386",
    "1165:6375:1668:1251", "2075:6308:1848:1386", "3260:6445:1480:1110",
    "6260:6445:1480:1110", "7165:6375:1668:1251",
  ])],
])

export function eligibleClues(catalog: readonly Observation[], boards: readonly MosaicBoard[], difficulty?: Difficulty) {
  // Checkpoint v1 uses the original unfiltered sequence. New flights pass a difficulty.
  if (difficulty !== "Guided" && difficulty !== "Easy") return { catalog, boards }
  return {
    catalog: catalog.filter(observation => !hardCatalogClues.has(observation.id)),
    boards: boards.flatMap(board => {
      const landmarks = landmarkWindows.get(board.id)
      const crops = board.crops.filter(crop => landmarks?.has(crop.join(":")))
      return crops.length && [{ ...board, crops }] || []
    }),
  }
}

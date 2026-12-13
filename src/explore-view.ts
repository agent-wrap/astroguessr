import { Schema } from "effect"
import { wrap } from "./astro.js"
import type { Point } from "./catalog.js"
import { projectionFov, signedRoll } from "./sky-geometry.js"
import { defaults, OverlayPreferences, ProjectionId, SurveyId } from "./sky-preferences.js"
import { defaultSurveyFilters, SurveyFilters } from "./survey-filters.js"

const point = Schema.Tuple([Schema.Finite, Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 }))])
const camera = Schema.Struct({
  center: point, horizontalFov: Schema.Finite.check(Schema.isBetween({ minimum: 0.00015, maximum: 360 })),
  roll: Schema.Finite, projection: ProjectionId,
})
const view = Schema.Struct({
  camera, overlays: OverlayPreferences, solo: Schema.NullOr(SurveyId), marker: Schema.NullOr(point),
  inspector: Schema.NullOr(Schema.Literals(["surveys", "overlays", "projection"])),
  expandedSurveys: Schema.Array(SurveyId), cameraOpen: Schema.Boolean,
  filters: Schema.optionalKey(SurveyFilters),
})
export type ExploreCamera = typeof camera.Type
export type ExploreView = Omit<typeof view.Type, "filters"> & { readonly filters: SurveyFilters }

export const defaultExploreView: ExploreView = {
  camera: { center: [0, 0], horizontalFov: 180, roll: 0, projection: defaults.projection },
  overlays: defaults, solo: null, marker: null, inspector: null, expandedSurveys: [], cameraOpen: false,
  filters: defaultSurveyFilters,
}

const digits = (value: number) => Number(value.toFixed(10)) || 0

function shareablePoint([ra, dec]: Point): Point {
  const longitude = digits(wrap(ra))
  return [longitude % 360, digits(dec)]
}

export function normalizeExploreCamera(value: ExploreCamera): ExploreCamera {
  const roll = digits(signedRoll(value.roll))
  return {
    center: shareablePoint(value.center),
    horizontalFov: digits(projectionFov(value.projection, value.horizontalFov)),
    roll: roll === 180 && -180 || roll,
    projection: value.projection,
  }
}

const readView = Schema.decodeUnknownOption(Schema.fromJsonString(view))

export function decodeExploreView(search: string): ExploreView | undefined {
  if (search.length > 4096) return undefined
  const params = new URLSearchParams(search)
  if (params.size !== 2 || params.get("v") !== "1") return undefined
  const found = readView(params.get("s"), { onExcessProperty: "error" })
  if (found._tag !== "Some") return undefined
  const value = found.value
  if (value.camera.projection !== value.overlays.projection ||
      value.camera.horizontalFov > projectionFov(value.camera.projection, value.camera.horizontalFov) ||
      new Set(value.overlays.surveys.map(({ id }) => id)).size !== value.overlays.surveys.length ||
      new Set(value.expandedSurveys).size !== value.expandedSurveys.length) return undefined
  return {
    ...value, camera: normalizeExploreCamera(value.camera), marker: value.marker && shareablePoint(value.marker),
    filters: value.filters ?? defaultSurveyFilters,
  }
}

export function encodeExploreView(value: ExploreView): string {
  const { surveys, layers, gridOpacity } = value.overlays
  const { stars, constellations, galaxies, simbad, grid } = layers
  const camera = normalizeExploreCamera(value.camera)
  const { wavelength, coverage, detail } = value.filters
  const canonical: typeof view.Type = {
    camera,
    overlays: {
      surveys: surveys.map(({ id, enabled, opacity }) => ({ id, enabled, opacity })),
      layers: { stars, constellations, galaxies, simbad, grid },
      gridOpacity,
      projection: camera.projection,
    },
    solo: value.solo,
    marker: value.marker && shareablePoint(value.marker),
    inspector: value.inspector,
    expandedSurveys: value.expandedSurveys,
    cameraOpen: value.cameraOpen,
    ...(wavelength !== "all" || coverage !== "all" || detail !== "all") && { filters: { wavelength, coverage, detail } },
  }
  return new URLSearchParams({ v: "1", s: JSON.stringify(canonical) }).toString()
}

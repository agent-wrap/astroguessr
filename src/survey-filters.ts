import { Schema } from "effect"
import type { SkySurveyId } from "./imagery-layers.js"
import { nativeSurveyFov, type SurveySampling } from "./survey.js"

export const SurveyWavelength = Schema.Literals(["all", "optical", "infrared", "ultraviolet", "x-ray", "gamma-ray"])
export const SurveyCoverage = Schema.Literals(["all", "all-sky", "partial"])
export const SurveyDetail = Schema.Literals(["all", "fine", "medium", "coarse"])
export const SurveyFilters = Schema.Struct({
  wavelength: SurveyWavelength, coverage: SurveyCoverage, detail: SurveyDetail,
})
export type SurveyFilters = typeof SurveyFilters.Type
export const defaultSurveyFilters: SurveyFilters = { wavelength: "all", coverage: "all", detail: "all" }

type FilterMetadata = SurveySampling & {
  readonly wavelengths: readonly Exclude<SurveyFilters["wavelength"], "all">[]
  readonly coverage: Exclude<SurveyFilters["coverage"], "all">
}

export const surveyFilterMetadata: Readonly<Record<SkySurveyId, FilterMetadata>> = {
  dss2: { wavelengths: ["optical"], coverage: "all-sky", maxOrder: 9, tileSize: 512 },
  panstarrs: { wavelengths: ["optical"], coverage: "partial", maxOrder: 11, tileSize: 512 },
  sdss9: { wavelengths: ["optical"], coverage: "partial", maxOrder: 10, tileSize: 512 },
  "2mass": { wavelengths: ["infrared"], coverage: "all-sky", maxOrder: 9, tileSize: 512 },
  allwise: { wavelengths: ["infrared"], coverage: "all-sky", maxOrder: 8, tileSize: 512 },
  galex: { wavelengths: ["ultraviolet"], coverage: "partial", maxOrder: 8, tileSize: 512 },
  erosita: { wavelengths: ["x-ray"], coverage: "partial", maxOrder: 6, tileSize: 512 },
  xmm: { wavelengths: ["x-ray"], coverage: "partial", maxOrder: 7, tileSize: 512 },
  chandra: { wavelengths: ["x-ray"], coverage: "partial", maxOrder: 11, tileSize: 512 },
  fermi: { wavelengths: ["gamma-ray"], coverage: "all-sky", maxOrder: 3, tileSize: 512 },
}

export function surveyMatchesFilters(id: SkySurveyId, { wavelength, coverage, detail }: SurveyFilters): boolean {
  const metadata = surveyFilterMetadata[id]
  if (wavelength !== "all" && !metadata.wavelengths.includes(wavelength)) return false
  if (coverage !== "all" && metadata.coverage !== coverage) return false
  if (detail === "all") return true
  const arcseconds = nativeSurveyFov(1, metadata) * 3600
  if (detail === "fine") return arcseconds <= 1
  if (detail === "medium") return arcseconds > 1 && arcseconds <= 5
  return arcseconds > 5
}

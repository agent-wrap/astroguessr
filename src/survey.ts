const irsa = "https://irsa.ipac.caltech.edu/data/hips/CDS/DSS2/color"
const cds = "https://alasky.cds.unistra.fr/DSS/DSSColor"
const maxOrder = 9
const tileSize = 512
const creatorDid = "ivo://CDS/P/DSS2/color"
export const dssMetadata = {
  name: "DSS2 Color", maxOrder, tileSize, creatorDid, skyFraction: 1, cooFrame: "equatorial", imgFormat: "jpeg",
} as const

const nativePitch = (180 / Math.PI) * Math.sqrt(Math.PI / 3) / (2 ** maxOrder * tileSize)

export function nativeSurveyFov(width: number) {
  return width * nativePitch
}

export function surveyOrder(fov: number, width: number) {
  return Math.max(0, Math.min(maxOrder, maxOrder + Math.ceil(Math.log2(nativeSurveyFov(width) / fov))))
}

export function fieldFraming(field: readonly [number, number], width: number, height: number) {
  const context = Math.hypot(...field) * 3 * Math.max(1, width / Math.max(1, height))
  return Math.min(360, Math.max(context, nativeSurveyFov(width)))
}

export async function selectDssSurvey(probe: (root: string) => Promise<boolean>) {
  for (const root of [irsa, cds]) {
    if (await probe(root)) return root
  }
  throw new Error("Neither DSS2 mirror is available.")
}

let warmed: Promise<string> | undefined
export function prepareSurvey() {
  warmed ??= selectDssSurvey(async root => {
    try {
      const response = await fetch(`${root}/properties`, { signal: AbortSignal.timeout(2200) })
      if (!response.ok) return false
      const properties = await response.text()
      return /^creator_did\s*=\s*ivo:\/\/CDS\/P\/DSS2\/color\s*$/m.test(properties) &&
        /^hips_order\s*=\s*9\s*$/m.test(properties) && /^hips_tile_width\s*=\s*512\s*$/m.test(properties)
    } catch {
      return false
    }
  }).catch((error: unknown) => {
    warmed = undefined
    throw error
  })
  return warmed
}

export function prefetchSurvey() {
  void prepareSurvey().catch(() => undefined)
}

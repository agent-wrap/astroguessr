export const dssSurvey = "https://alasky.cds.unistra.fr/DSS/DSSColor"

const initialSurveyFiles = ["properties", "Norder3/Allsky.jpg"]
let warmed = false

export function prefetchSurvey() {
  if (warmed) return
  warmed = true
  for (const path of initialSurveyFiles) {
    const hint = document.createElement("link")
    hint.rel = "prefetch"
    hint.crossOrigin = "anonymous"
    hint.href = `${dssSurvey}/${path}`
    document.head.append(hint)
  }
}

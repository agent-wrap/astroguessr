import type A from "aladin-lite"
import type { Aladin, HiPSLayer, HiPSMetadata } from "aladin-lite"
import { dssMetadata, prepareSurvey } from "./survey.js"

const cds = "https://alasky.cds.unistra.fr"
export type SkySurveyId = "dss2" | "panstarrs" | "sdss9" | "2mass" | "allwise" | "fermi" | "erosita" | "chandra" | "xmm" | "galex"
interface Survey {
  readonly id: SkySurveyId
  readonly label: string
  readonly band: string
  readonly coverage: string
  readonly fraction: number
  readonly url: string
  readonly fallback?: string
  readonly credit: string
  readonly creditUrl: string
}
export const skySurveys = [
  { id: "dss2", label: "DSS2 color", band: "Optical", coverage: "All sky", fraction: 1, url: `${cds}/DSS/DSSColor`, credit: "STScI/NASA; color HiPS by CDS", creditUrl: "https://archive.stsci.edu/dss/" },
  { id: "panstarrs", label: "PanSTARRS irg", band: "Optical / near-infrared", coverage: "About 76% of the sky", fraction: .764, url: `${cds}/Pan-STARRS/DR1/color-i-r-g`, credit: "Pan-STARRS1; HiPS by CDS", creditUrl: "https://outerspace.stsci.edu/display/PANSTARRS" },
  { id: "sdss9", label: "SDSS9 color", band: "Optical", coverage: "About 36% of the sky", fraction: .356, url: `${cds}/SDSS/DR9/color`, credit: "Sloan Digital Sky Survey; HiPS by CDS", creditUrl: "https://www.sdss.org/dr9/" },
  { id: "2mass", label: "2MASS color", band: "Near-infrared", coverage: "All sky", fraction: 1, url: `${cds}/2MASS/Color`, credit: "2MASS / IPAC; HiPS by CDS", creditUrl: "https://irsa.ipac.caltech.edu/Missions/2mass.html" },
  { id: "allwise", label: "AllWISE color", band: "Infrared", coverage: "All sky", fraction: 1, url: `${cds}/AllWISE/RGB-W4-W2-W1`, credit: "NASA/IPAC AllWISE; HiPS by CDS", creditUrl: "https://irsa.ipac.caltech.edu/Missions/wise.html" },
  { id: "fermi", label: "Fermi color", band: "Gamma ray", coverage: "All sky, coarse resolution", fraction: 1, url: `${cds}/Fermi/Color`, credit: "Fermi / HEASARC SkyView; HiPS by CDS", creditUrl: "https://fermi.gsfc.nasa.gov/" },
  { id: "erosita", label: "eROSITA DR1 RGB", band: "X-ray", coverage: "About half the sky", fraction: .5052, url: `${cds}/erosita/erosita_P_dr1_rate_rgb`, credit: "eROSITA / MPE and the German eROSITA consortium", creditUrl: "https://erosita.mpe.mpg.de/dr1/" },
  { id: "chandra", label: "Chandra color", band: "X-ray", coverage: "Sparse, pointed observations", fraction: .022, url: "https://cdaftp.cfa.harvard.edu/cxc-hips", fallback: `${cds}/CHANDRA/cxc.harvard.edu_P_cda_hips_allsky_rgb`, credit: "NASA/CXC/SAO Chandra Data Archive", creditUrl: "https://cxc.cfa.harvard.edu/cda/cda_moc.html" },
  { id: "xmm", label: "XMM EPIC RGB", band: "X-ray", coverage: "Sparse, pointed observations", fraction: .132, url: "https://esdchips.esac.esa.int/XMM-Newton/EPIC-RGB", credit: "ESA/XMM-Newton Science Archive", creditUrl: "https://www.cosmos.esa.int/web/esdc/esasky-skies#XMM" },
  { id: "galex", label: "GALEX GR6 AIS", band: "Ultraviolet", coverage: "About 80% of the sky; varies by band", fraction: .798, url: `${cds}/GALEX/GR6-03-2014/AIS-Color`, credit: "NASA GALEX / MAST; HiPS by CDS", creditUrl: "https://archive.stsci.edu/missions-and-data/galex" },
] satisfies readonly Survey[]
export interface SkyImageryLayer {
  readonly id: SkySurveyId
  readonly opacity: number
}
type LayerStatus = "loading" | "ready" | "unavailable"
export type SkyImageryLayersStatus = Readonly<Partial<Record<SkySurveyId, LayerStatus>>>
type LayerEntry = {
  state: LayerStatus
  source?: { readonly url: string; readonly metadata: HiPSMetadata }
  layer?: HiPSLayer
  probe?: AbortController
}

export function layerOpacity(value: number) {
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value))
}

export function parseHiPSProperties(text: string, name: string, fraction: number): HiPSMetadata {
  const properties = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const match = /^([^#=\s]+)\s*=\s*(.+?)\s*$/.exec(line)
    if (match?.[1] && match[2]) properties.set(match[1], match[2])
  }
  const creatorDid = properties.get("creator_did") ?? properties.get("publisher_did")
  const maxOrder = Number(properties.get("hips_order"))
  const tileSize = Number(properties.get("hips_tile_width") ?? 512)
  const cooFrame = properties.get("hips_frame")
  const formats = properties.get("hips_tile_format")?.toLowerCase().split(/\s+/) ?? []
  let imgFormat: HiPSMetadata["imgFormat"] | undefined
  if (fraction < 1 && formats.includes("png")) imgFormat = "png"
  else if (formats.includes("jpeg") || formats.includes("jpg")) imgFormat = "jpeg"
  else if (formats.includes("png")) imgFormat = "png"
  else if (formats.includes("webp")) imgFormat = "webp"
  if (!creatorDid?.startsWith("ivo://") || !imgFormat || (cooFrame !== "equatorial" && cooFrame !== "galactic") ||
      !Number.isInteger(maxOrder) || maxOrder < 1 || maxOrder > 29 || ![64, 128, 256, 512, 1024].includes(tileSize)) {
    throw new Error(`Unsupported HiPS properties for ${name}.`)
  }
  return { name, creatorDid, maxOrder, tileSize, skyFraction: fraction, cooFrame, imgFormat }
}

export function imageryLayers(api: Pick<typeof A, "HiPS">, viewer: Aladin, host: HTMLElement) {
  const entries = new Map<SkySurveyId, LayerEntry>()
  const listeners = new Set<(status: SkyImageryLayersStatus) => void>()
  const events = new AbortController()
  let wanted: readonly SkyImageryLayer[] = [{ id: "dss2", opacity: 1 }]
  let current: SkyImageryLayersStatus = { dss2: "loading" }
  let frame = 0
  let probes = 0
  let disposed = false

  function publish() {
    const next: Partial<Record<SkySurveyId, LayerStatus>> = {}
    for (const { id } of wanted) next[id] = entries.get(id)?.state ?? "loading"
    if (skySurveys.every(({ id }) => next[id] === current[id])) return
    current = next
    for (const listener of listeners) listener(current)
  }

  function schedule() {
    if (!frame && !disposed) frame = requestAnimationFrame(reconcile)
  }

  function startProbe(survey: Survey, entry: LayerEntry) {
    const probe = new AbortController()
    entry.probe = probe
    probes++
    const roots: string[] = [survey.url]
    if (survey.fallback) roots.push(survey.fallback)
    async function load() {
      if (survey.id === "dss2") {
        try {
          const url = await prepareSurvey()
          if (!probe.signal.aborted) entry.source = { url, metadata: dssMetadata }
        } catch {
          if (!probe.signal.aborted) entry.state = "unavailable"
        }
        return
      }
      for (const url of roots) {
        if (probe.signal.aborted) return
        try {
          const response = await fetch(`${url}/properties`, { signal: AbortSignal.any([probe.signal, AbortSignal.timeout(5000)]) })
          if (!response.ok) continue
          const metadata = parseHiPSProperties(await response.text(), survey.label, survey.fraction)
          if (!probe.signal.aborted) entry.source = { url, metadata }
          return
        } catch {
          if (probe.signal.aborted) return
        }
      }
      entry.state = "unavailable"
    }
    void load().finally(() => {
      delete entry.probe
      probes--
      schedule()
    })
  }

  function reconcile() {
    frame = 0
    const desired = new Map(wanted.map(({ id, opacity }) => [id, opacity]))
    for (const [id, entry] of entries) {
      if (desired.has(id)) continue
      entry.probe?.abort()
      if (entry.layer && entry.state === "loading") continue
      if (entry.layer && entry.state === "ready") viewer.removeImageLayer(entry.layer.layer)
      entries.delete(id)
    }
    const order: string[] = []
    for (const { id, opacity } of wanted) {
      const survey = skySurveys.find(candidate => candidate.id === id)
      if (!survey) continue
      let entry = entries.get(id)
      if (!entry) {
        entry = { state: "loading" }
        entries.set(id, entry)
      }
      if (entry.state === "unavailable") continue
      const source = entry.source
      if (!source) {
        if (!entry.probe && probes < 2) startProbe(survey, entry)
        continue
      }
      const { url, metadata } = source
      let alpha = opacity
      // Aladin otherwise treats an opaque JPEG as covering the entire frame,
      // even when a sparse survey has no tiles at the current pointing.
      if (metadata.skyFraction < 1 && metadata.imgFormat === "jpeg" && alpha === 1) alpha = 0.999
      if (!entry.layer) {
        const failed = () => {
          entry.state = "unavailable"
          delete entry.layer
          if (disposed && [...entries.values()].every(candidate => candidate.state !== "loading")) events.abort()
          else schedule()
        }
        try {
          const layer = api.HiPS(url, { ...metadata, opacity: alpha, errorCallback: failed })
          layer.setOpacity(alpha)
          entry.layer = layer
          viewer.setOverlayImageLayer(layer, `astra-${id}`)
        } catch {
          failed()
        }
      } else if (entry.state === "ready") {
        if (entry.layer.getOpacity() !== alpha) entry.layer.setOpacity(alpha)
        order.push(entry.layer.layer)
      }
    }
    const nativeOrder = [...viewer.getStackLayers()]
    for (const [index, layer] of order.entries()) {
      const previous = nativeOrder[index]
      if (previous && previous !== layer) {
        const other = nativeOrder.indexOf(layer, index + 1)
        if (other < 0) continue
        // Aladin 3.9.5's own stack uses View.swapLayers; the viewer has no public equivalent.
        viewer.view.swapLayers(previous, layer)
        nativeOrder[other] = previous
        nativeOrder[index] = layer
      }
    }
    publish()
  }

  host.addEventListener("AL:Layer.added", event => {
    if (!("detail" in event) || !event.detail || typeof event.detail !== "object" || !("layer" in event.detail)) return
    for (const [id, entry] of entries) {
      if (entry.layer !== event.detail.layer) continue
      entry.state = "ready"
      if ((disposed || !wanted.some(layer => layer.id === id)) && entry.layer) {
        viewer.removeImageLayer(entry.layer.layer)
        entries.delete(id)
        if (disposed && [...entries.values()].every(candidate => candidate.state !== "loading")) events.abort()
      }
      schedule()
      break
    }
  }, { signal: events.signal })
  schedule()

  return {
    set(layers: readonly SkyImageryLayer[]) {
      if (disposed) return
      const unique = new Map(layers.map(({ id, opacity }) => [id, { id, opacity: layerOpacity(opacity) }]))
      wanted = [...unique.values()]
      schedule()
    },
    subscribe(listener: (status: SkyImageryLayersStatus) => void) {
      if (disposed) return () => {}
      listeners.add(listener)
      listener(current)
      return () => { listeners.delete(listener) }
    },
    sampling() {
      let finest: HiPSMetadata | undefined
      let resolution = 0
      for (const { id, opacity } of wanted) {
        const source = entries.get(id)?.source
        if (!source || opacity <= 0) continue
        const metadata = source.metadata
        const scale = 2 ** metadata.maxOrder * metadata.tileSize
        if (scale > resolution) {
          finest = metadata
          resolution = scale
        }
      }
      return finest
    },
    dispose() {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      wanted = []
      for (const [id, entry] of entries) {
        entry.probe?.abort()
        if (entry.layer && entry.state === "loading") continue
        if (entry.layer && entry.state === "ready") viewer.removeImageLayer(entry.layer.layer)
        entries.delete(id)
      }
      if (entries.size === 0) events.abort()
      publish()
      listeners.clear()
    },
  }
}

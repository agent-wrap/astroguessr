import type A from "aladin-lite"
import type { Aladin, HiPSLayer, HiPSMetadata } from "aladin-lite"
import { Result } from "effect"
import type { Point } from "./catalog.js"
import { dssMetadata, nativeSurveyFov, surveyReader, type SurveyReader } from "./survey.js"
import { loadXmmCoverage, xmmOutside } from "./xmm-coverage.js"

const cds = "https://alasky.cds.unistra.fr"
export type SkySurveyId = "dss2" | "panstarrs" | "sdss9" | "2mass" | "allwise" | "fermi" | "erosita" | "chandra" | "xmm" | "galex"
interface Survey {
  readonly id: SkySurveyId
  readonly label: string
  readonly band: string
  readonly coverage: string
  readonly fraction: number
  readonly url: string
  readonly credit: string
  readonly creditUrl: string
}
export const skySurveys = [
  { id: "dss2", label: "DSS2 color", band: "Optical", coverage: "All sky", fraction: 1, url: `${cds}/DSS/DSSColor`, credit: "STScI/NASA; color HiPS by CDS", creditUrl: "https://archive.stsci.edu/dss/" },
  { id: "panstarrs", label: "PanSTARRS irg", band: "Optical (i/r/g)", coverage: "About 76% of the sky", fraction: .764, url: `${cds}/Pan-STARRS/DR1/color-i-r-g`, credit: "Pan-STARRS1; HiPS by CDS", creditUrl: "https://outerspace.stsci.edu/display/PANSTARRS" },
  { id: "sdss9", label: "SDSS9 color (CDS)", band: "Optical", coverage: "About 36% of the sky", fraction: .356, url: `${cds}/SDSS/DR9/color-alt`, credit: "Sloan Digital Sky Survey; g/r/i color composite and HiPS by CDS", creditUrl: "https://www.sdss.org/dr9/" },
  { id: "2mass", label: "2MASS color", band: "Near-infrared", coverage: "All sky", fraction: 1, url: `${cds}/2MASS/Color`, credit: "2MASS / IPAC; HiPS by CDS", creditUrl: "https://irsa.ipac.caltech.edu/Missions/2mass.html" },
  { id: "allwise", label: "AllWISE color", band: "Infrared", coverage: "All sky", fraction: 1, url: `${cds}/AllWISE/RGB-W4-W2-W1`, credit: "NASA/IPAC AllWISE; HiPS by CDS", creditUrl: "https://irsa.ipac.caltech.edu/Missions/wise.html" },
  { id: "fermi", label: "Fermi color", band: "Gamma ray", coverage: "All sky, coarse resolution", fraction: 1, url: `${cds}/Fermi/Color`, credit: "Fermi / HEASARC SkyView; HiPS by CDS", creditUrl: "https://fermi.gsfc.nasa.gov/" },
  { id: "erosita", label: "eROSITA DR1 RGB", band: "X-ray", coverage: "About half the sky", fraction: .5052, url: `${cds}/erosita/erosita_P_dr1_rate_rgb`, credit: "eROSITA / MPE and the German eROSITA consortium", creditUrl: "https://erosita.mpe.mpg.de/dr1/" },
  { id: "chandra", label: "Chandra color", band: "X-ray", coverage: "Sparse, pointed observations", fraction: .022, url: `${cds}/CHANDRA/cxc.harvard.edu_P_cda_hips_allsky_rgb`, credit: "NASA/CXC/SAO Chandra Data Archive; HiPS mirror by CDS", creditUrl: "https://cxc.cfa.harvard.edu/cda/cda_moc.html" },
  { id: "xmm", label: "XMM EPIC RGB", band: "X-ray", coverage: "Sparse, pointed observations", fraction: .132, url: "https://esdchips.esac.esa.int/XMM-Newton/EPIC-RGB", credit: "ESA/XMM-Newton Science Archive", creditUrl: "https://www.cosmos.esa.int/web/esdc/esasky-skies#XMM" },
  { id: "galex", label: "GALEX GR6 AIS", band: "Ultraviolet", coverage: "About 80% of the sky; varies by band", fraction: .798, url: `${cds}/GALEX/GR6-03-2014/AIS-Color`, credit: "NASA GALEX / MAST; HiPS by CDS", creditUrl: "https://archive.stsci.edu/missions-and-data/galex" },
] satisfies readonly Survey[]
export const defaultSurveyOrder: readonly SkySurveyId[] = [
  "dss2", "panstarrs", "2mass", "sdss9", "allwise", "galex", "erosita", "xmm", "chandra", "fermi",
]
export interface SkyImageryLayer {
  readonly id: SkySurveyId
  readonly opacity: number
}
type LayerStatus = "loading" | "ready" | "unavailable"
export type SkyImageryBackdropStatus = "off" | LayerStatus
export type SkyImageryLayersStatus = Readonly<Partial<Record<SkySurveyId, LayerStatus>>>
type SurveyHint = "outside-coverage" | "native-detail-limit"
export type SkySurveyHints = Readonly<Partial<Record<SkySurveyId, SurveyHint>>>
type LayerEntry = {
  state: LayerStatus
  fresh?: boolean
  source?: { readonly url: string; readonly metadata: HiPSMetadata }
  layer?: HiPSLayer
  probe?: AbortController
}

export function layerOpacity(value: number) {
  if (!Number.isFinite(value)) return 1
  return Math.max(0, Math.min(1, value))
}

export function parseHiPSProperties(text: string, name: string, fraction: number): Result.Result<HiPSMetadata, Error> {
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
    return Result.fail(new Error(`Unsupported HiPS properties for ${name}.`))
  }
  return Result.succeed({ name, creatorDid, maxOrder, tileSize, skyFraction: fraction, cooFrame, imgFormat })
}

type ImageryViewer = Pick<Aladin, "removeImageLayer" | "setOverlayImageLayer" | "getStackLayers" | "view">
export function imageryLayers(
  api: Pick<typeof A, "HiPS">, viewer: ImageryViewer, host: EventTarget,
  frames = { request: (callback: FrameRequestCallback) => requestAnimationFrame(callback), cancel: (id: number) => cancelAnimationFrame(id) },
  surveys: SurveyReader["Service"] = surveyReader(),
) {
  const entries = new Map<SkySurveyId, LayerEntry>()
  const listeners = new Set<(status: SkyImageryLayersStatus) => void>()
  const backdropListeners = new Set<(status: SkyImageryBackdropStatus) => void>()
  const hintListeners = new Set<(hints: SkySurveyHints) => void>()
  const events = new AbortController()
  let wanted: readonly SkyImageryLayer[] = []
  let current: SkyImageryLayersStatus = {}
  let backdropStatus: SkyImageryBackdropStatus = "off"
  let hints: SkySurveyHints = {}
  let viewWidth = 0
  let viewFov = 0
  let frame = 0
  let probes = 0
  let disposed = false
  let xmmCoverage: Uint8Array | undefined
  let xmmCoverageRequested = false
  let xmmCoverageLoading = false
  let xmmHidden = false
  let viewport: { readonly center: Point; readonly radius: number } | undefined

  function applyCoverage() {
    const hidden = !!(xmmCoverage && viewport && xmmOutside(xmmCoverage, viewport.center, viewport.radius))
    if (hidden !== xmmHidden) {
      xmmHidden = hidden
      schedule()
    }
  }

  function probeXmmCoverage(url: string) {
    if (xmmCoverageRequested) return
    xmmCoverageRequested = true
    xmmCoverageLoading = true
    const signal = AbortSignal.any([events.signal, AbortSignal.timeout(6000)])
    loadXmmCoverage(surveys.fetch, url, `${import.meta.env.BASE_URL}xmm-coverage.bin`, signal).then(coverage => {
      xmmCoverageLoading = false
      if (!disposed) {
        xmmCoverage = coverage
        applyCoverage()
        schedule()
      }
    }).catch((error: unknown) => { console.error("Unexpected XMM coverage update failure", error) })
  }

  function needsBackdrop() {
    if (disposed || !wanted.length || wanted.some(({ id }) => id === "dss2")) return false
    return !wanted.some(({ id }) => entries.get(id)?.state === "ready" &&
      entries.get(id)?.source?.metadata.skyFraction === 1)
  }

  function effectiveLayers(): readonly SkyImageryLayer[] {
    if (needsBackdrop()) return [{ id: "dss2", opacity: 1 }, ...wanted.filter(({ id }) => id !== "dss2")]
    return wanted
  }

  function removeNativeFallback() {
    for (const layer of viewer.getStackLayers()) {
      if (![...entries.values()].some(entry => entry.layer?.layer === layer)) viewer.removeImageLayer(layer)
    }
  }

  function publishSurveyHints() {
    const next: Partial<Record<SkySurveyId, SurveyHint>> = {}
    if (viewWidth > 0 && viewFov > 0) {
      for (const { id } of wanted) {
        if (current[id] !== "ready") continue
        const metadata = entries.get(id)?.source?.metadata
        if (id === "xmm" && xmmHidden) next[id] = "outside-coverage"
        else if (metadata && viewFov < nativeSurveyFov(viewWidth, metadata) * .995) next[id] = "native-detail-limit"
      }
    }
    if (skySurveys.some(({ id }) => next[id] !== hints[id])) {
      hints = next
      for (const listener of hintListeners) listener(hints)
    }
  }

  function publish() {
    const next: Partial<Record<SkySurveyId, LayerStatus>> = {}
    for (const { id } of wanted) {
      const status = entries.get(id)?.state ?? "loading"
      next[id] = id === "xmm" && xmmCoverageLoading && status === "ready" && "loading" || status
    }
    if (skySurveys.some(({ id }) => next[id] !== current[id])) {
      current = next
      for (const listener of listeners) listener(current)
    }
    let backdrop: SkyImageryBackdropStatus = "off"
    if (needsBackdrop()) backdrop = entries.get("dss2")?.state ?? "loading"
    if (backdrop !== backdropStatus) {
      backdropStatus = backdrop
      for (const listener of backdropListeners) listener(backdropStatus)
    }
    publishSurveyHints()
  }

  function schedule() {
    if (!frame && !disposed) frame = frames.request(reconcile)
  }

  async function loadSource(survey: Survey, signal: AbortSignal, cache: RequestCache): Promise<Result.Result<NonNullable<LayerEntry["source"]>, unknown>> {
    try {
      if (survey.id === "dss2") return Result.succeed({ url: await surveys.prepareDss(), metadata: dssMetadata })
      const { url } = survey
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
      if (survey.id === "chandra") {
        // A covered tile tests real browser image access without fetching
        // the mirror's large properties file or mistaking sparse 404s for failure.
        const response = await surveys.fetch(`${url}/Norder11/Dir0/Npix221.png`, { signal: deadline, cache })
        if (!response.ok) return Result.fail(new Error("Chandra’s covered reference tile is unavailable."))
        const image = await createImageBitmap(await response.blob())
        const correctSize = image.width === 512 && image.height === 512
        image.close()
        if (!correctSize) return Result.fail(new Error("Malformed Chandra reference tile."))
        return Result.succeed({
          url,
          metadata: {
            name: survey.label, creatorDid: "ivo://cxc.harvard.edu/P/cda/hips/allsky/rgb", maxOrder: 11,
            tileSize: 512, skyFraction: survey.fraction, cooFrame: "equatorial", imgFormat: "png",
          },
        })
      }
      const response = await surveys.fetch(`${url}/properties`, { signal: deadline, cache })
      if (!response.ok) return Result.fail(new Error(`Survey properties: ${response.status}`))
      return Result.map(parseHiPSProperties(await response.text(), survey.label, survey.fraction), metadata => ({ url, metadata }))
    } catch (cause) {
      return Result.fail(cause)
    }
  }

  function startProbe(survey: Survey, entry: LayerEntry) {
    const probe = new AbortController()
    entry.probe = probe
    probes++
    const cache: RequestCache = entry.fresh && "reload" || "default"
    loadSource(survey, probe.signal, cache).then(outcome => {
      if (probe.signal.aborted) return
      if (Result.isFailure(outcome)) {
        entry.state = "unavailable"
        return
      }
      entry.source = outcome.success
      if (survey.id === "xmm") probeXmmCoverage(outcome.success.url)
    }).finally(() => {
      delete entry.probe
      probes--
      schedule()
    }).catch((error: unknown) => { console.error("Unexpected survey probe failure", error) })
  }

  function reconcile() {
    frame = 0
    const effective = effectiveLayers()
    const desired = new Set(effective.map(({ id }) => id))
    for (const [id, entry] of entries) {
      if (desired.has(id)) continue
      if (id === "dss2" && entry.state === "unavailable") continue
      entry.probe?.abort()
      if (entry.layer && entry.state === "loading") continue
      if (entry.layer && entry.state === "ready") viewer.removeImageLayer(entry.layer.layer)
      entries.delete(id)
    }
    const order: string[] = []
    for (const { id, opacity } of effective) {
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
      if (id === "xmm" && xmmHidden) alpha = 0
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
          viewer.setOverlayImageLayer(layer, `astro-${id}`)
        } catch {
          failed()
        }
      } else {
        if (entry.layer.getOpacity() !== alpha) entry.layer.setOpacity(alpha)
        if (entry.state === "ready") order.push(entry.layer.layer)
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
      if ((disposed || !effectiveLayers().some(layer => layer.id === id)) && entry.layer) {
        viewer.removeImageLayer(entry.layer.layer)
        entries.delete(id)
        if (disposed && [...entries.values()].every(candidate => candidate.state !== "loading")) events.abort()
      }
      schedule()
      return
    }
    // Aladin can add its own base survey after a failed first native layer.
    if (!wanted.length) removeNativeFallback()
  }, { signal: events.signal })
  schedule()

  return {
    updateSurveyView(center: Point | undefined, width: number, horizontalFov: number) {
      if (disposed) return
      if (!center || !center.every(Number.isFinite) || Math.abs(center[1]) > 90 ||
          !Number.isFinite(width) || width <= 0 || !Number.isFinite(horizontalFov) || horizontalFov <= 0) {
        width = 0
        horizontalFov = 0
      }
      if (viewWidth === width && viewFov === horizontalFov) return
      viewWidth = width
      viewFov = horizontalFov
      publishSurveyHints()
    },
    checkCoverage(center: Point | undefined, radius: number | undefined) {
      if (disposed || !wanted.some(({ id }) => id === "xmm")) return
      viewport = undefined
      if (center && radius !== undefined) viewport = { center, radius }
      applyCoverage()
    },
    needsCoverage() {
      // Capture the view on activation, before the first properties probe can finish.
      return wanted.some(({ id }) => id === "xmm") && entries.get("xmm")?.state !== "unavailable" &&
        (!xmmCoverageRequested || xmmCoverageLoading || xmmCoverage !== undefined)
    },
    set(layers: readonly SkyImageryLayer[]) {
      if (disposed) return
      const unique = new Map(layers.map(({ id, opacity }) => [id, { id, opacity: layerOpacity(opacity) }]))
      wanted = [...unique.values()].filter(({ opacity }) => opacity > 0)
      if (!wanted.length) {
        // Hide even an attachment that has not emitted its ready event yet.
        for (const { layer } of entries.values()) layer?.setOpacity(0)
        removeNativeFallback()
      }
      if (!wanted.some(({ id }) => id === "xmm")) {
        viewport = undefined
        xmmHidden = false
      }
      schedule()
    },
    subscribe(listener: (status: SkyImageryLayersStatus) => void) {
      if (disposed) return () => {}
      listeners.add(listener)
      listener(current)
      return () => { listeners.delete(listener) }
    },
    subscribeBackdrop(listener: (status: SkyImageryBackdropStatus) => void) {
      if (disposed) return () => {}
      backdropListeners.add(listener)
      listener(backdropStatus)
      return () => { backdropListeners.delete(listener) }
    },
    subscribeSurveyHints(listener: (hints: SkySurveyHints) => void) {
      if (disposed) return () => {}
      hintListeners.add(listener)
      listener(hints)
      return () => { hintListeners.delete(listener) }
    },
    retry(id: SkySurveyId) {
      if (disposed || entries.get(id)?.state !== "unavailable" || !effectiveLayers().some(layer => layer.id === id)) return
      entries.set(id, { state: "loading", fresh: true })
      schedule()
    },
    sampling() {
      let finest: HiPSMetadata | undefined
      let resolution = 0
      for (const { id, opacity } of effectiveLayers()) {
        const entry = entries.get(id)
        const source = entry?.source
        if (!entry || !source || entry.state === "unavailable" || opacity <= 0 || (id === "xmm" && xmmHidden)) continue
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
      if (frame) frames.cancel(frame)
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
      backdropListeners.clear()
      hintListeners.clear()
    },
  }
}

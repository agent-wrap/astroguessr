import type { Html } from "@effect/ui/html"
import type { M as Messages, Message, Model } from "./main.js"
import { cockpitDropdown } from "./cockpit-dropdown.js"
import { skySurveys } from "./imagery-layers.js"
import type { SimbadStatus } from "./simbad.js"
import { skyProjections } from "./sky-geometry.js"
import { completeSurveyOrder, LayerName, lightStackLimit, projectionCopy, type SurveyId } from "./sky-preferences.js"
import { defaultSurveyFilters, SurveyCoverage, SurveyDetail, surveyMatchesFilters, SurveyWavelength } from "./survey-filters.js"
import { actionButton } from "./ui-controls.js"

const BASE = import.meta.env.BASE_URL
function yes(value: boolean): "true" | "false" {
  if (value) return "true"
  return "false"
}
function present(value: boolean) {
  if (value) return ""
  return undefined
}
const catalogCopy = {
  off: "",
  "zoom-in": "Zoom in to see SIMBAD objects.",
  loading: "Looking up SIMBAD objects…",
  ready: "",
  limited: "Showing a limited set of SIMBAD objects.",
  empty: "No SIMBAD objects in this field.",
  unavailable: "SIMBAD is unavailable right now.",
} satisfies Record<SimbadStatus, string>
const imageryCopy = {
  loading: "Connecting…",
  ready: "Configured",
  unavailable: "Unavailable",
}
const overlayNames = { stars: "Stars", constellations: "Constellations", galaxies: "Galaxies", simbad: "SIMBAD", grid: "Coordinate grid" }
function opacityValue(value: string) {
  if (value.trim()) return Math.max(0, Math.min(1, Number(value) / 100 || 0))
  return 0
}

export function exploreLocation(h: Html.H<Message>, m: Model, M: typeof Messages) {
  return h.form.class("explore-location").attrs({ "aria-label": "Go to sky coordinates", novalidate: "" })
    .on("submit", M.ExploreLocate(), { preventDefault: true }).children(
      h.div.class("explore-location-fields instrument").children(
        h.label.children("RA (°)", h.input.attrs({ id: "explore-ra", type: "number", step: "any", inputmode: "decimal", placeholder: "0–360" })),
        h.label.children("Dec (°)", h.input.attrs({ id: "explore-dec", type: "number", step: "any", inputmode: "decimal", placeholder: "−90–90" })),
        h.button.class("eu-btn").attrs({ type: "submit", disabled: present(!m.atlas) }).children("Go"),
        actionButton(h, M.ClearExploreMarker(), { className: "explore-clear", variant: "secondary" })
          .attrs({ "aria-label": "Clear marker", title: "Clear marker", "data-marker-visible": yes(!!m.exploreMarker), disabled: present(!m.exploreMarker) })
          .children(h.span.class("explore-clear-label").children("Clear marker"),
            h.span.class("explore-clear-icon").attr("aria-hidden", "true").children("◇×")),
      ),
      h.p.attr("role", "status").children(m.exploreLocationError),
    )
}

export function skyInspector(h: Html.H<Message>, m: Model, M: typeof Messages) {
  if (!m.inspector) return null
  const exploring = m.phase === "Explore"
  const button = (label: string, message: Message, className = "") =>
    actionButton(h, message, { className, variant: "secondary" }).children(label)
  const tool = (symbol: string, label: string, message: Message) => h.button.class("eu-btn tool")
    .attrs({ type: "button", title: label, "aria-label": label }).on("click", message).children(symbol)
  const opacitySlider = (label: string, opacity: number, change: (value: number) => Message) => {
    const percentage = Math.round(opacity * 100)
    return h.label.class("opacity-control").children(
      h.span.attr("aria-hidden", "true").children("Opacity"),
      h.input.attrs({ type: "range", min: "0", max: "100", step: "1", "aria-label": label })
        .value(String(percentage)).on("input", ({ value }) => change(opacityValue(value))),
      h.output.children(`${percentage}%`),
    )
  }
  const surveyOrder = completeSurveyOrder(m.overlays.surveys)
  const enabledSurveys = surveyOrder.filter(layer => layer.enabled)
  const visibleSurveys = surveyOrder.filter(layer => surveyMatchesFilters(layer.id, m.surveyFilters))
  const hiddenSelections = surveyOrder.filter(layer => (layer.enabled || layer.id === m.soloSurvey) &&
    !surveyMatchesFilters(layer.id, m.surveyFilters)).length
  const filtered = Object.values(m.surveyFilters).some(value => value !== "all")
  const wavelengthLabel = { all: "All wavelengths", optical: "Optical", infrared: "Infrared",
    ultraviolet: "Ultraviolet", "x-ray": "X-ray", "gamma-ray": "Gamma ray" }
  const coverageLabel = { all: "Any coverage", "all-sky": "All sky", partial: "Partial sky" }
  const detailLabelByValue = { all: "Any detail", fine: "Fine (≤1″/px)", medium: "Medium (>1–5″/px)", coarse: "Coarse (>5″/px)" }
  const surveyIndex = (id: typeof SurveyId.Type) => surveyOrder.findIndex(layer => layer.id === id)

  return [
    m.inspector === "surveys" && h.aside.class("drawer instrument layer-drawer survey-drawer").attrs({
      id: "survey-drawer", "aria-label": "Sky surveys", "data-tour-target": present(m.tour === 5),
    }).children(
      h.div.class("drawer-title").children(h.strong.children("Surveys"), m.tour === 0 && tool("×", "Close surveys", M.DismissInspector({}))),
      h.p.class("surveys-intro").children("Blend enabled surveys with their opacity. Solo uses the selected survey’s opacity. Partial surveys can be blank here."),
      h.div.class("inspector-actions").children(
        button("Reset surveys", M.ResetSurveys()),
        m.soloSurvey && button("Show stack", M.CompareSurveys()),
      ),
      !exploring && enabledSurveys.length > lightStackLimit && h.p.class("stack-caution")
        .children("Large stacks use more graphics memory. On reload, only DSS2 will be on; your order and opacity are kept."),
      h.div.class("survey-filters").attrs({ role: "group", "aria-label": "Filter surveys" }).children(
        cockpitDropdown(h, { id: "survey-wavelength", label: "Wavelength", value: m.surveyFilters.wavelength,
          options: SurveyWavelength.literals.map(value => ({ value, label: wavelengthLabel[value],
            message: M.FilterSurveys({ filters: { ...m.surveyFilters, wavelength: value } }) })) }),
        cockpitDropdown(h, { id: "survey-coverage", label: "Coverage", value: m.surveyFilters.coverage,
          options: SurveyCoverage.literals.map(value => ({ value, label: coverageLabel[value],
            message: M.FilterSurveys({ filters: { ...m.surveyFilters, coverage: value } }) })) }),
        cockpitDropdown(h, { id: "survey-detail", label: "Native detail", value: m.surveyFilters.detail,
          options: SurveyDetail.literals.map(value => ({ value, label: detailLabelByValue[value],
            message: M.FilterSurveys({ filters: { ...m.surveyFilters, detail: value } }) })) }),
        filtered && button("Clear filters", M.FilterSurveys({ filters: defaultSurveyFilters })),
      ),
      filtered && h.p.class("survey-filter-status").attr("role", "status").children(
        `${visibleSurveys.length} of ${surveyOrder.length} surveys shown. ${hiddenSelections} selected hidden.`),
      !visibleSurveys.length && h.p.class("survey-filter-status").children("No surveys match these filters. Clear filters to see the full stack."),
      h.div.class("inspector-heading").children(h.span.class("channel").children("IMAGERY LAYERS"), h.small.children("Base first · lower rows on top")),
      h.ol.class("survey-stack").attr("aria-label", "Survey stack").children(
        ...visibleSurveys.map(layer => {
          const meta = skySurveys.find(item => item.id === layer.id)
          if (!meta) return null
          const active = m.soloSurvey === layer.id || !m.soloSurvey && layer.enabled
          const status = active && (layer.opacity === 0 && "transparent" || m.imageryStatuses[layer.id] || "loading") || "off"
          const retryBackdrop = layer.id === "dss2" && m.backdropStatus === "unavailable"
          const hint = status === "ready" && m.surveyHints[layer.id]
          const hintCopy = hint === "outside-coverage" && "No coverage here" || hint === "native-detail-limit" && "Detail limit" || ""
          const statusId = `survey-status-${layer.id}`
          const rank = enabledSurveys.findIndex(item => item.id === layer.id)
          const above = enabledSurveys[rank - 1], below = rank >= 0 && enabledSurveys[rank + 1]
          const expanded = exploring && m.expandedSurveys.includes(layer.id) || m.surveyDetails === layer.id
          const detailsId = `survey-details-${layer.id}`
          return h.li.class("survey-row").key(layer.id).attrs({
            "data-survey-row": layer.id, "data-survey-index": layer.enabled && String(surveyIndex(layer.id)) || undefined,
            "data-status": status, "data-enabled": yes(layer.enabled),
          }).children(
            h.div.class("survey-row-main").children(
              h.button.class("eu-toggle layer-toggle survey-toggle").attrs({
                type: "button", "aria-pressed": yes(layer.enabled),
                "aria-describedby": statusId + (hintCopy && ` ${statusId}-hint` || ""),
                "aria-label": `Show ${meta.label}`,
              }).on("click", M.ToggleSurvey({ id: layer.id })).children(
                h.i.attr("aria-hidden", "true"), h.strong.children(meta.label),
                h.span.attr("aria-hidden", "true").children(layer.enabled && "On" || "Off"),
              ),
              h.button.class("eu-btn survey-expand").attrs({ type: "button", "aria-controls": detailsId,
                "aria-expanded": yes(expanded), "aria-label": `${meta.label} details`,
              }).on("click", M.ToggleSurveyDetails({ id: layer.id })).children(expanded && "−" || "+"),
            ),
            h.div.class("survey-blend").children(
              opacitySlider(`${meta.label} opacity`, layer.opacity, value => M.SurveyOpacity({ id: layer.id, value })),
              h.div.class("survey-state-slot").children(
                h.small.class(retryBackdrop && "visually-hidden" || "survey-status").attrs({ id: statusId, role: "status" }).children(
                  status === "off" && (layer.enabled && "Hidden by Solo" || "Off")
                    || status === "transparent" && "Transparent"
                    || status !== "off" && status !== "transparent" && imageryCopy[status]),
                hintCopy && h.small.class("survey-hint").attr("id", `${statusId}-hint`).children(hintCopy),
                retryBackdrop && button("Retry", M.RetrySurvey({ id: layer.id }), "survey-backdrop-retry")
                  .attrs({ "aria-label": "Retry DSS2 background", title: "DSS2 backdrop unavailable" }),
              ),
            ),
            h.div.class("survey-details").attrs({ id: detailsId, hidden: present(!expanded) }).children(
              h.p.class("survey-meta").children(meta.band, " · ", meta.coverage, " · ",
                h.a.attrs({ href: meta.creditUrl, target: "_blank", rel: "noreferrer", "aria-label": `${meta.label} credit: ${meta.credit}` }).children("Credit ↗")),
              h.div.class("survey-row-controls").children(
              layer.enabled && h.span.children(
              h.span.class("survey-grip").attrs({ "aria-hidden": "true", "data-survey-grip": layer.id, title: "Drag to reorder" }).children("⠿"),
              tool("↑", `Move ${meta.label} up`, M.MoveSurvey({ id: layer.id, index: above && surveyIndex(above.id) || 0 }))
                .attr("disabled", present(!above)),
              tool("↓", `Move ${meta.label} down`, M.MoveSurvey({ id: layer.id, index: below && surveyIndex(below.id) || 0 }))
                .attr("disabled", present(!below)),
              ),
              h.button.class("eu-btn survey-solo").attrs({ type: "button", "aria-pressed": yes(m.soloSurvey === layer.id), "aria-label": `Solo ${meta.label}` })
                .on("click", M.SoloSurvey({ id: layer.id })).children("Solo"),
              status === "unavailable" && !retryBackdrop && button("Retry", M.RetrySurvey({ id: layer.id })).attr("aria-label", `Retry ${meta.label}`),
              ),
            ),
          )
        }),
      ),
    ),
    m.inspector === "overlays" && h.aside.class("drawer instrument layer-drawer overlay-drawer").attrs({
      id: "layer-drawer", "aria-label": "Sky map overlays", "data-tour-target": present(m.tour === 6),
    }).children(
      h.div.class("drawer-title").children(h.strong.children("Overlays"), m.tour === 0 && tool("×", "Close sky map overlays", M.DismissInspector({}))),
      h.p.children("Objects, labels and the coordinate grid drawn over the sky."),
      h.div.class("inspector-actions").children(button("Reset overlays", M.ResetOverlays())),
      h.div.class("inspector-heading").children(h.span.class("channel").children("MAP MARKINGS")),
      h.div.class("layer-switches").attrs({ role: "group", "aria-label": "Map legend and overlays" }).children(
        ...LayerName.literals.map(layer => {
          return h.button.class("eu-toggle layer-toggle").attrs({
            type: "button", "aria-pressed": yes(m.overlays.layers[layer]), "data-layer": layer,
            "aria-describedby": layer === "simbad" && "simbad-status" || undefined,
          }).on("click", M.Layer({ layer })).children(h.i.attr("aria-hidden", "true"), overlayNames[layer],
            h.span.attr("aria-hidden", "true").children(m.overlays.layers[layer] && "On" || "Off"))
        }),
      ),
      opacitySlider("Coordinate grid opacity", m.overlays.gridOpacity, value => M.GridOpacity({ value })),
      h.p.attr("id", "simbad-status").attr("role", "status").children(m.overlays.layers.simbad && catalogCopy[m.catalogStatus]),
      h.p.children("Catalog markings change with zoom."),
      h.a.attrs({ href: `${BASE}sky-credits.txt`, target: "_blank", rel: "noopener noreferrer" }).children("Map data credits ↗"),
      " · ", h.a.attrs({ href: "https://simbad.cds.unistra.fr/simbad/", target: "_blank", rel: "noopener noreferrer" }).children("SIMBAD · CDS ↗"),
    ),
    m.inspector === "projection" && h.aside.class("drawer instrument layer-drawer projection-drawer").attrs({
      id: "projection-drawer", "aria-label": "Sky projection", "data-tour-target": present(m.tour === 4),
    }).children(
      h.div.class("drawer-title").children(h.strong.children("Projection"), m.tour === 0 && tool("×", "Close projection settings", M.DismissInspector({}))),
      h.p.children("Change how the sphere is drawn. Wide fields may be limited by the projection."),
      h.div.class("projection-options").attrs({ role: "group", "aria-label": "Sky projections" }).children(
        ...skyProjections.map(({ id, label }) => h.button.class("eu-toggle projection-option").attrs({
          type: "button", "aria-pressed": yes(m.overlays.projection === id),
        }).on("click", M.ChooseProjection({ id })).children(h.strong.children(`${label} · ${id}`), h.span.children(projectionCopy[id]))),
      ),
      button("Restore default (AIT)", M.ChooseProjection({ id: "AIT" })).attr("disabled", present(m.overlays.projection === "AIT")),
    ),
  ]
}

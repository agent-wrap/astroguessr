import type { Html } from "@effect/ui/html"
import type { M as Messages, Message, Model } from "./main.js"
import type { HorizonStatus } from "./horizon-session.js"
import { cockpitDropdown } from "./cockpit-dropdown.js"
import { skySurveys } from "./imagery-layers.js"
import type { SimbadStatus } from "./simbad.js"
import { skyProjections } from "./sky-geometry.js"
import { completeSurveyOrder, LayerName, lightStackLimit, projectionCopy, type SurveyId } from "./sky-preferences.js"
import { defaultSurveyFilters, SurveyCoverage, SurveyDetail, surveyMatchesFilters, SurveyWavelength } from "./survey-filters.js"
import { actionButton, controlGroup, pressedButton } from "./ui-controls.js"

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
const horizonCopy = {
  off: "Use device location once to show the current sky. The location stays on this device.",
  pending: "Location request in progress. Select Sky above me again to cancel.",
  visible: "The ticks point above the geometric horizon. Zenith is directly overhead. The sky changes with time.",
  denied: "Location access denied. Allow it in your browser and try again.",
  unavailable: "Device location is unavailable. Check your location settings and try again.",
} satisfies Record<HorizonStatus, string>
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
  const tool = (symbol: string, label: string, message: Message) => actionButton(h, message, { className: "tool" })
    .attrs({ title: label, "aria-label": label }).children(symbol)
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
      !m.phone && h.div.class("drawer-title").children(h.strong.children("Surveys"), m.tour === 0 && tool("×", "Close surveys", M.DismissInspector({}))),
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
          return h.li.class("survey-row").key(layer.id).attrs({
            "data-survey-row": layer.id, "data-survey-index": layer.enabled && String(surveyIndex(layer.id)) || undefined,
            "data-status": status, "data-enabled": yes(layer.enabled),
          }).children(
            h.div.class("survey-row-main").children(
              h.span.class("survey-grip").attrs({ "aria-hidden": "true", "data-survey-grip": layer.enabled && layer.id || undefined,
                title: layer.enabled && "Drag to reorder" || "Enable to reorder" }).children(
                h.i, h.i, h.i, h.i, h.i, h.i),
              pressedButton(h, M.ToggleSurvey({ id: layer.id }), layer.enabled, "layer-toggle survey-toggle").attrs({
                "aria-describedby": statusId + (hintCopy && ` ${statusId}-hint` || ""),
                "aria-label": `Show ${meta.label}`,
              }).children(
                h.i.attr("aria-hidden", "true"), h.span.class("survey-name").children(h.strong.children(meta.label), h.small.children(meta.band)),
                h.span.attr("aria-hidden", "true").children(layer.enabled && "On" || "Off"),
              ),
              pressedButton(h, M.SoloSurvey({ id: layer.id }), m.soloSurvey === layer.id, "survey-solo")
                .attr("aria-label", `Solo ${meta.label}`).children("SOLO"),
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
            h.div.class("survey-row-foot").children(
              h.p.class("survey-meta").children(meta.coverage, " · ",
                h.a.attrs({ href: meta.creditUrl, target: "_blank", rel: "noreferrer", "aria-label": `${meta.label} credit: ${meta.credit}` }).children("Credit ↗")),
              h.div.class("survey-row-controls").children(
                layer.enabled && [
                  tool("↑", `Move ${meta.label} up`, M.MoveSurvey({ id: layer.id, index: above && surveyIndex(above.id) || 0 }))
                    .attr("disabled", present(!above)),
                  tool("↓", `Move ${meta.label} down`, M.MoveSurvey({ id: layer.id, index: below && surveyIndex(below.id) || 0 }))
                    .attr("disabled", present(!below)),
                ],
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
      !m.phone && h.div.class("drawer-title").children(h.strong.children("Overlays"), m.tour === 0 && tool("×", "Close sky map overlays", M.DismissInspector({}))),
      h.p.children("Objects, labels and the coordinate grid drawn over the sky."),
      exploring && h.div.class("local-horizon-control").children(
        pressedButton(h, M.ToggleHorizon(), m.horizonStatus === "visible" || m.horizonStatus === "pending")
          .attrs({ "aria-describedby": "local-horizon-status", disabled: present(!m.atlas) }).children("Sky above me"),
        h.p.attrs({ id: "local-horizon-status", role: "status" }).children(horizonCopy[m.horizonStatus]),
      ),
      h.div.class("inspector-actions").children(button("Reset overlays", M.ResetOverlays())),
      h.div.class("inspector-heading").children(h.span.class("channel").children("MAP MARKINGS")),
      controlGroup(h, "Map legend and overlays", "layer-switches").children(
        ...LayerName.literals.map(layer => {
          return pressedButton(h, M.Layer({ layer }), m.overlays.layers[layer], "layer-toggle").attrs({
            "data-layer": layer,
            "aria-describedby": layer === "simbad" && "simbad-status" || undefined,
          }).children(h.i.attr("aria-hidden", "true"), overlayNames[layer],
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
      !m.phone && h.div.class("drawer-title").children(h.strong.children("Projection"), m.tour === 0 && tool("×", "Close projection settings", M.DismissInspector({}))),
      h.p.children("Change how the sphere is drawn. Wide fields may be limited by the projection."),
      controlGroup(h, "Sky projections", "projection-options").children(
        ...skyProjections.map(({ id, label }) => pressedButton(h, M.ChooseProjection({ id }), m.overlays.projection === id, "projection-option")
          .children(h.strong.children(`${label} · ${id}`), h.span.children(projectionCopy[id]))),
      ),
      button("Restore default (AIT)", M.ChooseProjection({ id: "AIT" })).attr("disabled", present(m.overlays.projection === "AIT")),
    ),
  ]
}

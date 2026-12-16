import type { Html } from "@effect/ui/html"
import { archivePageSize, nasaArchiveUrl, type ApodSearch, type ArchiveField, type ArchiveFilters, type ArchiveStatus } from "./apod-archive.js"
import type { GalleryItem } from "./gallery-data.js"
import { actionButton, controlGroup, pressedButton } from "./ui-controls.js"

type Browse = {
  readonly status: ArchiveStatus
  readonly filters: ArchiveFilters
  readonly page: number
}

const number = new Intl.NumberFormat("en-US")
let last: { search: ApodSearch; filters: ArchiveFilters; rows: ReturnType<ApodSearch["find"]> } | undefined

function searchRows(search: ApodSearch, filters: ArchiveFilters) {
  if (last?.search === search) {
    const before = last.filters
    if (before.title === filters.title && before.date === filters.date && before.telescope === filters.telescope &&
      before.objectType === filters.objectType && before.photographer === filters.photographer &&
      before.viewableOnly === filters.viewableOnly && before.skyOnly === filters.skyOnly) return last.rows
  }
  const rows = search.find(filters)
  last = { search, filters, rows }
  return rows
}

export function apodBrowseSwitch<Msg>(h: Html.H<Msg>, open: boolean, switchTo: (open: boolean) => Msg) {
  return controlGroup(h, "Gallery collection", "apod-browse-tabs").children(
    pressedButton(h, switchTo(false), !open).children("Observations"),
    pressedButton(h, switchTo(true), open).children("NASA APOD"),
  )
}

export function apodBrowse<Msg>(h: Html.H<Msg>, state: Browse, search: ApodSearch | undefined, messages: {
  retry: NoInfer<Msg>
  clear: NoInfer<Msg>
  filter: (field: ArchiveField, value: string) => NoInfer<Msg>
  page: (page: number) => NoInfer<Msg>
  select: (item: GalleryItem) => NoInfer<Msg>
  view: (date: string) => NoInfer<Msg>
  toggleViewable: NoInfer<Msg>
  toggleSky: NoInfer<Msg>
}) {
  const archiveLink = h.a.attrs({ href: nasaArchiveUrl, target: "_blank", rel: "noopener noreferrer" })
    .children("NASA’s APOD archive ↗")
  const unavailable = state.status === "unavailable"
  if (state.status !== "ready" || !search) return h.section.class("apod-browse").attr("aria-labelledby", "gallery-collection-title")
    .children(
      h.h2.attr("id", "gallery-collection-title").children("NASA APOD archive"),
      h.p.attr("role", "status").children(unavailable && "The APOD index is unavailable." || "Loading the APOD index…"),
      unavailable && actionButton(h, messages.retry).children("Retry index"),
      h.p.children(archiveLink),
    )

  const matches = searchRows(search, state.filters)
  const pages = Math.max(1, Math.ceil(matches.length / archivePageSize))
  const page = Math.max(0, Math.min(state.page, pages - 1))
  const rows = matches.slice(page * archivePageSize, (page + 1) * archivePageSize)
  const field = (name: ArchiveField, label: string, extra?: { maxlength: string; "aria-describedby": string }) =>
    h.label.class("apod-filter").children(label,
      h.input.attrs({ type: "search", ...(extra ?? {}) }).value(state.filters[name])
        .on("input", ({ value }) => messages.filter(name, value)))
  const active = Object.values(state.filters).some(value => typeof value === "string" && value !== "" || value === true)
  let resultCopy = "No APOD entries match these filters."
  if (!search.count) resultCopy = "There are no entries in this APOD index."
  else if (matches.length) {
    resultCopy = `${number.format(matches.length)} ${matches.length === 1 && "match" || "matches"}`
    if (pages > 1) resultCopy += ` · Page ${page + 1} of ${pages}`
  }
  return h.section.class("apod-browse").attr("aria-labelledby", "gallery-collection-title").children(
    h.h2.attr("id", "gallery-collection-title").children("NASA APOD archive"),
    h.p.children(number.format(search.count), " entries through ", search.through, ". ", archiveLink, "."),
    h.div.class("apod-filters").attrs({ role: "search", "aria-label": "Search NASA APOD" }).children(
      controlGroup(h, "View filters and archive totals", "apod-view-filters").children(
        pressedButton(h, messages.toggleViewable, state.filters.viewableOnly === true)
          .children(`View image only (${number.format(search.viewableCount)})`),
        pressedButton(h, messages.toggleSky, state.filters.skyOnly === true)
          .children(`View on sky only (${number.format(search.skyCount)})`),
      ),
      field("title", "Title"),
      field("date", "Date", { maxlength: "10", "aria-describedby": "apod-date-hint" }),
      h.small.attr("id", "apod-date-hint").children("Year, year-month or YYYY-MM-DD."),
      h.details.class("apod-more-filters").children(
        h.summary.children("More filters"),
        field("telescope", "Telescope"),
        field("objectType", "Object type"),
        field("photographer", "Photographer or credit"),
        h.small.children("Searches telescope names and object types in titles or credits. Credit does not always name a photographer."),
      ),
      active && actionButton(h, messages.clear, { variant: "nominal" }).children("Clear filters"),
    ),
    h.p.class("apod-result-total").attrs({ role: "status", "aria-atomic": "true" }).children(resultCopy),
    pages > 1 && controlGroup(h, "APOD result pages", "apod-pages").children(
      pageButton(h, "Previous", page === 0, messages.page(page - 1)),
      pageButton(h, "Next", page + 1 === pages, messages.page(page + 1)),
    ),
    rows.length > 0 && h.ul.class("apod-results").children(...rows.map(({ entry, playable, original }) =>
      h.li.key(entry.date).children(
        h.time.attr("datetime", entry.date).children(entry.date),
        h.strong.children(entry.title),
        entry.credit && h.small.children("APOD credit: ", entry.credit),
        !original && playable.length === 0 && h.small.children("External only · ",
          entry.rights === "copyright-notice" && "Copyright notice" || "No approved image"),
        original && actionButton(h, messages.view(entry.date), { variant: "secondary" })
          .attrs({ "aria-label": `View image: ${entry.title}`, "data-apod-original-trigger": entry.date }).children("View image"),
        ...playable.map(item => actionButton(h, messages.select(item), { variant: "nominal" }).key(item.id)
          .attr("aria-label", `View on sky: ${item.title}`).children("View on sky")),
        h.a.attrs({ href: entry.url, target: "_blank", rel: "noopener noreferrer",
          "aria-label": `${entry.title} on NASA APOD (opens in a new tab)` }).children("NASA source ↗"),
      ))),
  )
}

function pageButton<Msg>(h: Html.H<Msg>, label: string, disabled: boolean, message: NoInfer<Msg>) {
  let inactive: "" | undefined
  if (disabled) inactive = ""
  return actionButton(h, message).attr("disabled", inactive).children(label)
}

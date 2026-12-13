import { astrodexScoreHash, parseAstrodexScoreHash, type AstrodexSummary } from "./astrodex-summary.js"
import { decodeExploreView, defaultExploreView, encodeExploreView, type ExploreView } from "./explore-view.js"
import { isFlightSnapshotId, isFlightSnapshotRoundIndex } from "./flight-snapshots.js"
import { parseGalleryId, type GalleryId } from "./gallery-id.js"
import { JournalSort } from "./observation-journal.js"

type JournalList = { readonly sort: JournalSort; readonly grouped: boolean }
type GalleryRoute = { readonly kind: "gallery"; readonly itemId?: GalleryId; readonly opacity?: number; readonly view?: ExploreView }
export type Route =
  | { readonly kind: "home" }
  | { readonly kind: "credits" }
  | { readonly kind: "play"; readonly flightId: string; readonly roundIndex: number; readonly view: "observation" | "guess" | "reveal" }
  | { readonly kind: "report"; readonly flightId: string }
  | ({ readonly kind: "astrodex" } & JournalList)
  | ({ readonly kind: "attempt"; readonly attemptId: string; readonly returnFlightId?: string } & JournalList)
  | { readonly kind: "score"; readonly summary: AstrodexSummary }
  | { readonly kind: "explore"; readonly view: ExploreView }
  | GalleryRoute

export type RouteLocation = { readonly kind: "route"; readonly route: Route } | { readonly kind: "invalid" }

const maximumHashLength = 4096
const invalid: RouteLocation = { kind: "invalid" }
const found = (route: Route): RouteLocation => ({ kind: "route", route })
const defaultExploreSearch = encodeExploreView(defaultExploreView)
const isOpacity = (value: number) => Number.isInteger(value) && value >= 0 && value <= 100

function galleryItemId(segment: string): GalleryId | undefined {
  try {
    return parseGalleryId(decodeURIComponent(segment))
  } catch {
    return undefined
  }
}

function galleryContext(query: string): Omit<GalleryRoute, "kind" | "itemId"> | undefined {
  if (!query) return {}
  let opacity: number | undefined
  const sky: string[] = []
  const seen = new Set<string>()
  for (const token of query.split("&")) {
    const [key, value, extra] = token.split("=")
    if (key === undefined || value === undefined || extra !== undefined || seen.has(key)) return undefined
    seen.add(key)
    if (key === "opacity" && /^(0|[1-9][0-9]{0,2})$/.test(value) && isOpacity(Number(value))) opacity = Number(value)
    else if (key === "v" || key === "s") sky.push(token)
    else return undefined
  }
  const view = sky.length && decodeExploreView(sky.join("&")) || undefined
  if (sky.length && !view) return undefined
  return { ...(opacity !== undefined && { opacity }), ...(view && { view }) }
}

function listContext(query: string, allowReturn: boolean) {
  let sort: JournalSort = "newest"
  let grouped = false
  let returnFlightId: string | undefined
  if (!query) return { sort, grouped, returnFlightId }
  const seen = new Set<string>()
  for (const token of query.split("&")) {
    const [key, value, extra] = token.split("=")
    if (key === undefined || value === undefined || extra !== undefined || seen.has(key)) return undefined
    seen.add(key)
    if (key === "sort") {
      const choice = JournalSort.literals.find(candidate => candidate === value)
      if (!choice) return undefined
      sort = choice
    } else if (key === "group" && value === "constellation") grouped = true
    else if (key === "return" && allowReturn && isFlightSnapshotId(value)) returnFlightId = value
    else return undefined
  }
  return { sort, grouped, returnFlightId }
}

export function parseRouteHash(hash: string): RouteLocation {
  if (hash === "" || hash === "#" || hash === "#/") return found({ kind: "home" })
  if (hash.length > maximumHashLength || !hash.startsWith("#/") || /[^\x21-\x7e]/.test(hash) ||
    hash.indexOf("#", 1) !== -1 || /%(?![A-Fa-f0-9]{2})/.test(hash)) return invalid
  const separator = hash.indexOf("?")
  let path = hash.slice(2)
  let query = ""
  if (separator !== -1) {
    path = hash.slice(2, separator)
    query = hash.slice(separator + 1)
    if (!query) return invalid
  }
  const segments = path.split("/")
  const [page, second, third, fourth] = segments
  if (page === "credits" && segments.length === 1 && !query) return found({ kind: "credits" })
  if (page === "gallery") {
    if (segments.length === 1 && !query) return found({ kind: "gallery" })
    if (segments.length !== 2 || second === undefined) return invalid
    const itemId = galleryItemId(second)
    if (!itemId) return invalid
    const context = galleryContext(query)
    if (!context) return invalid
    return found({ kind: "gallery", itemId, ...context })
  }
  if (page === "explore" && segments.length === 1) {
    if (!query) return found({ kind: "explore", view: defaultExploreView })
    const view = decodeExploreView(query)
    return view && found({ kind: "explore", view }) || invalid
  }
  if (page === "score" && segments.length === 1) {
    const summary = parseAstrodexScoreHash(hash)
    return summary && found({ kind: "score", summary }) || invalid
  }
  if (page === "astrodex" || page === "astradex") {
    const attempt = segments.length === 3 && second === "attempt" && third !== undefined && isFlightSnapshotId(third)
    if (segments.length !== 1 && !attempt) return invalid
    const context = listContext(query, attempt)
    if (!context) return invalid
    const { sort, grouped, returnFlightId } = context
    if (attempt) return found({ kind: "attempt", attemptId: third, sort, grouped, ...(returnFlightId && { returnFlightId }) })
    return found({ kind: "astrodex", sort, grouped })
  }
  if (page === "play" && !query && second !== undefined && isFlightSnapshotId(second)) {
    if (segments.length === 3 && third === "report") return found({ kind: "report", flightId: second })
    if (segments.length === 4 && third !== undefined && /^(0|[1-9][0-9]*)$/.test(third) &&
      (fourth === "observation" || fourth === "guess" || fourth === "reveal")) {
      const index = Number(third)
      if (isFlightSnapshotRoundIndex(index)) return found({ kind: "play", flightId: second, roundIndex: index, view: fourth })
    }
  }
  return invalid
}

function listSearch({ sort, grouped }: JournalList, returnFlightId?: string) {
  const query = new URLSearchParams()
  if (sort !== "newest") query.set("sort", sort)
  if (grouped) query.set("group", "constellation")
  if (returnFlightId !== undefined) query.set("return", returnFlightId)
  return query.size > 0 && `?${query}` || ""
}

export function routeHash(route: Route): string | undefined {
  switch (route.kind) {
    case "home": return "#/"
    case "credits": return "#/credits"
    case "play":
      if (!isFlightSnapshotId(route.flightId) || !isFlightSnapshotRoundIndex(route.roundIndex)) return undefined
      return `#/play/${route.flightId}/${route.roundIndex}/${route.view}`
    case "report":
      if (!isFlightSnapshotId(route.flightId)) return undefined
      return `#/play/${route.flightId}/report`
    case "astrodex": return `#/astrodex${listSearch(route)}`
    case "attempt":
      if (!isFlightSnapshotId(route.attemptId) || (route.returnFlightId !== undefined && !isFlightSnapshotId(route.returnFlightId))) return undefined
      return `#/astrodex/attempt/${route.attemptId}${listSearch(route, route.returnFlightId)}`
    case "score": return astrodexScoreHash(route.summary)
    case "gallery": {
      const { itemId, opacity, view } = route
      if (itemId === undefined) {
        if (opacity === undefined && view === undefined) return "#/gallery"
        return undefined
      }
      if (!parseGalleryId(itemId) || (opacity !== undefined && !isOpacity(opacity))) return undefined
      const query = new URLSearchParams()
      if (opacity !== undefined) query.set("opacity", String(opacity))
      if (view) {
        const sky = encodeExploreView(view)
        if (!decodeExploreView(sky)) return undefined
        for (const [key, value] of new URLSearchParams(sky)) query.set(key, value)
      }
      const itemPath = encodeURIComponent(itemId).replaceAll("%3A", ":")
      const hash = `#/gallery/${itemPath}${query.size && `?${query}` || ""}`
      if (hash.length <= maximumHashLength) return hash
      return undefined
    }
    case "explore": {
      const query = encodeExploreView(route.view)
      if (query === defaultExploreSearch) return "#/explore"
      const hash = `#/explore?${query}`
      if (hash.length <= maximumHashLength && decodeExploreView(query)) return hash
      return undefined
    }
  }
}

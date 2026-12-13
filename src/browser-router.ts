import { Context, Effect, Layer, Schema } from "effect"
import { parseRouteHash, routeHash, type Route, type RouteLocation } from "./routes.js"

type NavigationMode = "push" | "replace"
type Listener = (location: RouteLocation) => void
type HistoryPort = {
  readonly hash: () => string
  readonly write: (hash: string, mode: NavigationMode) => void
  readonly listen: (notify: () => void) => () => void
}

export class RouteWriteError extends Schema.TaggedError<RouteWriteError>()("RouteWriteError", {
  message: Schema.String, cause: Schema.Defect(),
}) {}

function openRouter(port: HistoryPort) {
  const listeners = new Set<Listener>()
  let lastHash = port.hash()
  let closed = false
  const stop = port.listen(() => {
    const hash = port.hash()
    if (closed || hash === lastHash) return
    lastHash = hash
    const location = parseRouteHash(hash)
    for (const listener of listeners) listener(location)
  })
  return {
    service: {
      current: () => parseRouteHash(port.hash()),
      subscribe(listener: Listener) {
        if (!closed) listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      navigate(route: Route, mode: NavigationMode = "push") {
        return Effect.gen(function*() {
          const hash = routeHash(route)
          if (closed || hash === undefined) return yield* new RouteWriteError({
            message: "Could not update the address.", cause: closed && "Router scope closed" || "Invalid route",
          })
          const activeHash = port.hash()
          if (activeHash === hash) return
          let writeMode = mode
          if (mode === "push" && /^#\/astradex(?:[/?]|$)/.test(activeHash)) {
            const active = parseRouteHash(activeHash)
            if (active.kind === "route" && routeHash(active.route) === hash) writeMode = "replace"
          }
          yield* Effect.try({
            try: () => port.write(hash, writeMode),
            catch: cause => new RouteWriteError({ message: "Could not update the address.", cause }),
          })
          lastHash = port.hash()
        })
      },
    },
    close() {
      closed = true
      stop()
      listeners.clear()
    },
  }
}

export class BrowserRouter extends Context.Service<BrowserRouter, ReturnType<typeof openRouter>["service"]>()("astroguessr/BrowserRouter") {
  static layer(port: HistoryPort) {
    return Layer.effect(BrowserRouter, Effect.acquireRelease(
      Effect.sync(() => openRouter(port)), router => Effect.sync(router.close),
    ).pipe(Effect.map(router => router.service)))
  }

  static readonly live = BrowserRouter.layer({
    hash: () => window.location.hash,
    write(hash, mode) {
      if (mode === "replace") window.history.replaceState(window.history.state, "", hash)
      else window.history.pushState(null, "", hash)
    },
    listen(notify) {
      window.addEventListener("popstate", notify)
      window.addEventListener("hashchange", notify)
      return () => {
        window.removeEventListener("popstate", notify)
        window.removeEventListener("hashchange", notify)
      }
    },
  })
}

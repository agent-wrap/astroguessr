import { Schema } from "effect"
import { localHorizon, localZenith, type LocalHorizon } from "./local-horizon.js"

export const HorizonStatus = Schema.Literals(["off", "pending", "visible", "denied", "unavailable"])
export type HorizonStatus = typeof HorizonStatus.Type
const refreshMs = 15_000

export function horizonSession(geo: () => Pick<Geolocation, "getCurrentPosition"> | undefined,
  onStatus: (status: HorizonStatus) => void, onHorizon: (horizon: LocalHorizon | undefined, initial: boolean) => void) {
  let status: HorizonStatus = "off"
  let request = 0
  let stopClock: (() => void) | undefined

  function setStatus(next: HorizonStatus) {
    status = next
    onStatus(next)
  }

  function stop() {
    if (status === "off") return
    request++
    stopClock?.()
    stopClock = undefined
    onHorizon(undefined, false)
    setStatus("off")
  }

  function start() {
    if (status === "visible" || status === "pending") return
    const id = ++request
    setStatus("pending")
    const fail = (code?: number) => {
      if (request === id && status === "pending") setStatus(code === 1 && "denied" || "unavailable")
    }
    try {
      const location = geo()
      if (!location) return fail()
      location.getCurrentPosition(({ coords: { latitude, longitude } }) => {
        if (request !== id || status !== "pending") return
        if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) return fail()
        const lat = Math.round(latitude * 100) / 100, lon = Math.round(longitude * 100) / 100
        const refresh = (initial: boolean) => onHorizon(localHorizon(localZenith(lat, lon, Date.now())), initial)
        const clock = setInterval(() => refresh(false), refreshMs)
        const onVisible = () => { if (!document.hidden) refresh(false) }
        document.addEventListener("visibilitychange", onVisible)
        stopClock = () => {
          clearInterval(clock)
          document.removeEventListener("visibilitychange", onVisible)
        }
        refresh(true)
        setStatus("visible")
      }, error => fail(error.code), { enableHighAccuracy: false, maximumAge: 0, timeout: 15_000 })
    } catch {
      fail()
    }
  }

  return {
    toggle() {
      if (status === "visible" || status === "pending") stop()
      else start()
    },
    stop,
  }
}

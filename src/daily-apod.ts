import { Schema } from "effect"
import { ApodDate, type Observation } from "./catalog.js"
import type { FlightRound } from "./flight.js"

const dayMs = 86_400_000
export const dailyDifficulty = "Easy"
export const dailyFlightId = (day: string) => `daily-apod-${day}`
export const utcDay = (date: Date) => date.toISOString().slice(0, 10)
const isDay = Schema.is(ApodDate)
export function dailyFlightDay(flightId: string) {
  const day = flightId.slice("daily-apod-".length)
  if (flightId === dailyFlightId(day) && isDay(day)) return day
  return ""
}

type SchedulePeriod = Readonly<{
  from: string
  rotation: readonly string[]
  featured?: Readonly<Record<string, string>>
}>

// Add a future period instead of editing an active or past schedule.
export const dailySchedule: readonly SchedulePeriod[] = [
  { from: "2026-12-16", rotation: ["b1b810dfa3d1", "d0f4c5b788ef"] },
]

const activePeriod = (day: string, schedule: readonly SchedulePeriod[]) => schedule.filter(entry => entry.from <= day).at(-1)

export function dailyApodId(day: string, schedule = dailySchedule): string | undefined {
  if (!isDay(day)) return undefined
  const period = activePeriod(day, schedule)
  if (!period) return undefined
  const featured = period.featured?.[day]
  if (featured) return featured
  const days = (Date.parse(day) - Date.parse(period.from)) / dayMs
  if (!Number.isSafeInteger(days) || days < 0 || !period.rotation.length) return undefined
  const previousFeature = Object.keys(period.featured ?? {}).filter(date => date >= period.from && date < day).sort().at(-1)
  const anchor = previousFeature ?? period.from
  const elapsed = (Date.parse(day) - Date.parse(anchor)) / dayMs
  let start = 0
  if (previousFeature) {
    start = period.rotation.indexOf(period.featured?.[previousFeature] ?? "")
  } else {
    const priorDay = utcDay(new Date(Date.parse(period.from) - dayMs))
    const prior = dailyApodId(priorDay, schedule)
    if (period.rotation.length > 1 && prior === period.rotation[0]) start = 1
  }
  return period.rotation[((Math.max(0, start) + elapsed) % period.rotation.length)]
}

export function dailyApod(catalog: readonly Observation[], day: string, schedule = dailySchedule): FlightRound | undefined {
  const id = dailyApodId(day, schedule)
  const pick = catalog.find(row => row.id === id)
  if (!pick?.apod || pick.apod.date > day || pick.telescope !== "Hubble" && pick.telescope !== "Webb") return
  if (activePeriod(day, schedule)?.featured?.[day] && pick.apod.date !== day) return
  return { kind: "catalog", source: pick.telescope, observation: pick }
}

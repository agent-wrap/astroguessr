import { Option, Schema } from "effect"

export type FlightSnapshotSlot = Readonly<{ kind: "round"; roundIndex: number }> | Readonly<{ kind: "report" }>
type SnapshotStorage = "local" | "memory"
export type FlightSnapshotLoad<A> =
  | Readonly<{ status: "ready"; snapshot: A; storage: SnapshotStorage }>
  | Readonly<{ status: "missing" | "invalid" | "unavailable" }>
export type FlightSnapshotSave = Readonly<{ status: "saved"; storage: SnapshotStorage }> | Readonly<{ status: "invalid" }>
type SnapshotStore = Pick<Storage, "getItem" | "setItem">

const keyPrefix = "astroguessr:flight:v1:"
const maxSnapshotLength = 64 * 1024
const memoryLimit = 64
const flightIdPattern = /^[A-Za-z0-9_-]{1,80}$/

export function isFlightSnapshotId(flightId: string): boolean {
  return flightIdPattern.test(flightId)
}

export function isFlightSnapshotRoundIndex(roundIndex: number): boolean {
  return Number.isSafeInteger(roundIndex) && roundIndex >= 0
}

function snapshotKey(flightId: string, slot: FlightSnapshotSlot): string | undefined {
  if (!isFlightSnapshotId(flightId)) return
  if (slot.kind === "report") return `${keyPrefix}${flightId}:report`
  if (slot.kind === "round" && isFlightSnapshotRoundIndex(slot.roundIndex)) return `${keyPrefix}${flightId}:round:${slot.roundIndex}`
  return undefined
}

export function createFlightSnapshots<A, I>(codec: Schema.Codec<A, I>, getStorage: () => SnapshotStore | undefined = () => globalThis.localStorage) {
  const json = Schema.fromJsonString(codec)
  const encode = Schema.encodeUnknownOption(json)
  const decode = Schema.decodeUnknownOption(json)
  const cached = new Map<string, { raw: string; pending: boolean }>()

  function remember(key: string, raw: string, pending: boolean) {
    cached.delete(key)
    cached.set(key, { raw, pending })
    if (cached.size > memoryLimit) {
      const oldest = cached.keys().next()
      if (!oldest.done) cached.delete(oldest.value)
    }
  }

  function read(raw: string, storage: SnapshotStorage): FlightSnapshotLoad<A> {
    if (raw.length > maxSnapshotLength) return { status: "invalid" }
    try {
      const result = decode(raw)
      if (Option.isSome(result)) return { status: "ready", snapshot: result.value, storage }
    } catch {
      return { status: "invalid" }
    }
    return { status: "invalid" }
  }

  return {
    load(flightId: string, slot: FlightSnapshotSlot): FlightSnapshotLoad<A> {
      const key = snapshotKey(flightId, slot)
      if (!key) return { status: "invalid" }
      const memory = cached.get(key)
      if (memory?.pending) {
        remember(key, memory.raw, true)
        return read(memory.raw, "memory")
      }
      let raw: string | null | undefined
      try { raw = getStorage()?.getItem(key) } catch { raw = undefined }
      if (raw === undefined) {
        if (!memory) return { status: "unavailable" }
        remember(key, memory.raw, false)
        return read(memory.raw, "memory")
      }
      if (raw === null) {
        cached.delete(key)
        return { status: "missing" }
      }
      const result = read(raw, "local")
      if (result.status === "ready") remember(key, raw, false)
      else cached.delete(key)
      return result
    },
    save(flightId: string, slot: FlightSnapshotSlot, snapshot: A): FlightSnapshotSave {
      const key = snapshotKey(flightId, slot)
      if (!key) return { status: "invalid" }
      let encoded: Option.Option<string>
      try { encoded = encode(snapshot) } catch { return { status: "invalid" } }
      if (Option.isNone(encoded) || encoded.value.length > maxSnapshotLength) return { status: "invalid" }
      const raw = encoded.value
      try {
        const storage = getStorage()
        if (storage) {
          if (storage.getItem(key) !== raw) storage.setItem(key, raw)
          remember(key, raw, false)
          return { status: "saved", storage: "local" }
        }
      } catch {
        // Keep a failed update ahead of any older durable value for this session.
      }
      remember(key, raw, true)
      return { status: "saved", storage: "memory" }
    },
  }
}

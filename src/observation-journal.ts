import { Context, Effect, Layer, Option, Schema } from "effect"
import { separation } from "./astro.js"
import { constellationAt } from "./constellation.js"
import { TelescopeSource, type FlightRound } from "./flight.js"
import { DifficultySchema, requiresDistance } from "./sky-difficulty.js"

const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(250))
const timestamp = Schema.String.check(Schema.makeFilter(value => {
  const time = new Date(value)
  return Number.isFinite(time.getTime()) && time.toISOString() === value
}))
const position = Schema.Tuple([
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(360)),
  Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 })),
])
const sighting = Schema.Struct({
  point: position,
  distanceLy: Schema.Finite.check(Schema.isGreaterThan(0)),
})
const asset = Schema.String.check(Schema.isPattern(/^(?:frames|mosaics)\/[a-zA-Z0-9_-]+\.webp$/))
const positiveInt = Schema.Int.check(Schema.isGreaterThan(0))
const nonnegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const points = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5000 }))
const mosaicThumbnail = Schema.Struct({
  kind: Schema.Literal("mosaic-crop"),
  src: asset,
  boardId: text,
  cropId: text,
  crop: Schema.Struct({ x: nonnegativeInt, y: nonnegativeInt, width: positiveInt, height: positiveInt }),
  imageSize: Schema.Tuple([positiveInt, positiveInt]),
}).check(Schema.makeFilter(({ crop, imageSize }) =>
  crop.x + crop.width <= imageSize[0] && crop.y + crop.height <= imageSize[1]))

export const JournalThumbnail = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("image"), src: asset }),
  mosaicThumbnail,
])
export type JournalThumbnail = typeof JournalThumbnail.Type

export function journalThumbnail(round: FlightRound): JournalThumbnail {
  if (round.kind === "catalog") return { kind: "image", src: round.observation.image }
  return {
    kind: "mosaic-crop", src: round.board.imagePath, boardId: round.board.id, cropId: round.crop.id,
    crop: round.crop.crop, imageSize: round.crop.imageSize,
  }
}

const revealFields = {
  attemptId: text,
  revealedAt: timestamp,
  difficulty: DifficultySchema,
  telescope: TelescopeSource,
  observation: Schema.Struct({ id: text, name: text }),
  thumbnail: JournalThumbnail,
}
const dualFields = {
  ...revealFields, target: sighting, guess: sighting, score: Schema.Struct({ direction: points, distance: points }),
}
const skySighting = Schema.Struct({ point: position, distanceLy: Schema.optionalKey(Schema.Never) })
const skyFields = {
  ...revealFields, mode: Schema.Literal("sky-only"), target: skySighting, guess: skySighting,
  score: Schema.Struct({ direction: points, distance: Schema.optionalKey(Schema.Never) }),
}
export const JournalReveal = Schema.Union([
  Schema.Struct({ ...dualFields, mode: Schema.Literal("sky-and-distance") }),
  Schema.Struct(skyFields),
]).check(Schema.makeFilter(({ difficulty, mode }) =>
  (mode === "sky-and-distance") === requiresDistance(difficulty) || "The journal scoring mode does not match the difficulty."))
export type JournalReveal = typeof JournalReveal.Type

const entryFields = {
  constellation: text,
  angleDeg: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 180 })),
}
// Keep version 1 independent of the current difficulty policy: old Easy and Medium scored distance.
export const JournalEntry = Schema.Union([
  Schema.Struct({
    ...dualFields, ...entryFields, version: Schema.Literal(1), distanceErrorLy: Schema.Finite,
    totalScore: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10000 })),
  }),
  Schema.Struct({
    ...skyFields, ...entryFields, version: Schema.Literal(2), totalScore: points,
    distanceErrorLy: Schema.optionalKey(Schema.Never),
  }).check(Schema.makeFilter(({ totalScore, score }) =>
    totalScore === score.direction || "A sky-only total must equal its directional score.")),
])
export type JournalEntry = typeof JournalEntry.Type

export const JournalSort = Schema.Literals(["newest", "oldest", "best-sky", "worst-sky"])
export type JournalSort = typeof JournalSort.Type

export type JournalStorage = "indexeddb" | "memory"
export type JournalRecordResult = Readonly<{ status: "saved" | "duplicate"; storage: JournalStorage }>
export type JournalListing = Readonly<{
  entries: readonly JournalEntry[]
  storage: JournalStorage
  skipped: number
  sessionOnly: number
}>
export type JournalGroup = Readonly<{ constellation: string; entries: readonly JournalEntry[] }>

export function groupJournal(entries: readonly JournalEntry[]): readonly JournalGroup[] {
  const groups = new Map<string, JournalEntry[]>()
  for (const entry of entries) {
    const group = groups.get(entry.constellation)
    if (group) group.push(entry)
    else groups.set(entry.constellation, [entry])
  }
  return Array.from(groups, ([constellation, entries]) => ({ constellation, entries }))
}

function ordered(entries: Iterable<JournalEntry>, sort: JournalSort) {
  return Array.from(entries).sort((a, b) => {
    const newest = Date.parse(b.revealedAt) - Date.parse(a.revealedAt)
    const tie = a.attemptId.localeCompare(b.attemptId, "en")
    switch (sort) {
      case "newest": return newest || tie
      case "oldest": return -newest || tie
      case "best-sky": return a.angleDeg - b.angleDeg || newest || tie
      case "worst-sky": return b.angleDeg - a.angleDeg || newest || tie
    }
  })
}

interface JournalService {
  readonly record: (reveal: JournalReveal) => Effect.Effect<JournalRecordResult, Schema.SchemaError>
  readonly list: (sort?: JournalSort) => Effect.Effect<JournalListing>
}

export class ObservationJournal extends Context.Service<ObservationJournal, JournalService>()("astroguessr/ObservationJournal") {}

interface JournalBackend {
  readonly insert: (entry: JournalEntry) => Effect.Effect<JournalRecordResult["status"], unknown>
  readonly read: () => Effect.Effect<readonly unknown[], unknown>
}

const decodeReveal = Schema.decodeUnknownEffect(JournalReveal)
const decodeEntry = Schema.decodeUnknownOption(JournalEntry)

function revealedEntry(reveal: JournalReveal): JournalEntry {
  const constellation = constellationAt(reveal.target.point)
  const angleDeg = separation(reveal.target.point, reveal.guess.point)
  if (reveal.mode === "sky-only") {
    return { ...reveal, version: 2, constellation, angleDeg, totalScore: reveal.score.direction }
  }
  const { mode: _mode, ...dual } = reveal
  return {
    ...dual, version: 1, constellation, angleDeg,
    distanceErrorLy: dual.guess.distanceLy - dual.target.distanceLy,
    totalScore: dual.score.direction + dual.score.distance,
  }
}

function makeJournal(backend?: JournalBackend): JournalService {
  const volatile = new Map<string, JournalEntry>()

  function saveInMemory(entry: JournalEntry): JournalRecordResult {
    if (volatile.has(entry.attemptId)) return { status: "duplicate", storage: "memory" }
    volatile.set(entry.attemptId, entry)
    return { status: "saved", storage: "memory" }
  }

  function memoryListing(sort: JournalSort): JournalListing {
    return { entries: ordered(volatile.values(), sort), storage: "memory", skipped: 0, sessionOnly: volatile.size }
  }

  return {
    record: reveal => decodeReveal(reveal).pipe(Effect.flatMap(value => {
      const entry = revealedEntry(value)
      if (!backend) return Effect.sync(() => saveInMemory(entry))
      return Effect.suspend(() => {
        const stored = volatile.get(entry.attemptId) ?? entry
        return backend.insert(stored).pipe(Effect.match({
          onSuccess(status): JournalRecordResult {
            volatile.delete(stored.attemptId)
            return { status, storage: "indexeddb" }
          },
          onFailure: () => saveInMemory(stored),
        }))
      })
    })),
    list(sort = "newest") {
      if (!backend) return Effect.sync(() => memoryListing(sort))
      return backend.read().pipe(Effect.match({
        onSuccess(rows): JournalListing {
          const entries = new Map<string, JournalEntry>()
          let skipped = 0, sessionOnly = 0
          for (const row of rows) {
            const decoded = decodeEntry(row)
            if (Option.isSome(decoded)) entries.set(decoded.value.attemptId, decoded.value)
            else skipped++
          }
          for (const [id, entry] of volatile) {
            if (entries.has(id)) continue
            entries.set(id, entry)
            sessionOnly++
          }
          return { entries: ordered(entries.values(), sort), storage: "indexeddb", skipped, sessionOnly }
        },
        onFailure: () => memoryListing(sort),
      }))
    },
  }
}

const storeName = "observations"

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(name, 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error("ASTRODEX database is blocked by another tab."))
    }
    request.onupgradeneeded = () => {
      if (!blocked) request.result.createObjectStore(storeName, { keyPath: "attemptId" })
      else request.transaction?.abort()
    }
    request.onerror = () => { reject(request.error ?? new Error("ASTRODEX database could not open.")) }
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

function insert(db: IDBDatabase, entry: JournalEntry): Promise<JournalRecordResult["status"]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readwrite")
    const request = transaction.objectStore(storeName).add(entry)
    let status: JournalRecordResult["status"] = "saved"
    request.onerror = event => {
      // The primary key makes first-write-wins atomic across runtimes and tabs.
      if (request.error?.name !== "ConstraintError") return
      event.preventDefault()
      status = "duplicate"
    }
    transaction.onabort = () => { reject(transaction.error ?? new Error("ASTRODEX write aborted.")) }
    transaction.oncomplete = () => { resolve(status) }
  })
}

function read(db: IDBDatabase): Promise<readonly unknown[]> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, "readonly")
    const request = transaction.objectStore(storeName).getAll()
    transaction.onabort = () => { reject(transaction.error ?? new Error("ASTRODEX read aborted.")) }
    transaction.oncomplete = () => { resolve(request.result) }
  })
}

export function makeObservationJournalLayer(
  getFactory: () => IDBFactory | undefined,
  name = "astraguessr-astradex",
): Layer.Layer<ObservationJournal> {
  function withDatabase<A>(use: (db: IDBDatabase) => Promise<A>): Effect.Effect<A, unknown> {
    return Effect.gen(function*() {
      const factory = yield* Effect.try({ try: getFactory, catch: cause => cause })
      if (!factory) return yield* Effect.fail(new Error("IndexedDB is unavailable."))
      return yield* Effect.tryPromise({
        try: async () => {
          const db = await openDatabase(factory, name)
          try {
            return await use(db)
          } finally {
            db.close()
          }
        },
        catch: cause => cause,
      })
    })
  }
  return Layer.sync(ObservationJournal, () => makeJournal({
    insert: entry => withDatabase(db => insert(db, entry)),
    read: () => withDatabase(read),
  }))
}

export const ObservationJournalLive = makeObservationJournalLayer(() => globalThis.indexedDB)
export const ObservationJournalMemory = Layer.sync(ObservationJournal, () => makeJournal())

import { Schema } from "effect"
import { maxLog, minLog } from "./astro.js"

export const roundCount = 15
export const apiPrefix = "/api/astraguessr"
export const Difficulty = Schema.Literals(["Easy", "Medium", "Hard", "Hardcore"])
export type Difficulty = typeof Difficulty.Type

const nickname = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(24),
  Schema.isPattern(/^(?!.*\p{C})\S(?:.*\S)?$/u))
const code = Schema.String.check(Schema.isPattern(/^[A-Z2-9]{8}$/))
const roundId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))
const roundIndex = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: roundCount - 1 }))
const points = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: roundCount * 10_000 }))
const latitude = Schema.Finite.check(Schema.isBetween({ minimum: -90, maximum: 90 }))
const longitude = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThan(360))
const lightYears = Schema.Finite.check(Schema.isBetween({ minimum: 10 ** minLog, maximum: 10 ** maxLog }))

export const Guess = Schema.Struct({ roundId, pin: Schema.Tuple([longitude, latitude]), lightYears })
export type Guess = typeof Guess.Type
export const RoomCredentials = Schema.Struct({
  code, token: Schema.String.check(Schema.isPattern(/^[0-9a-f]{48}$/)),
})
export type RoomCredentials = typeof RoomCredentials.Type
const Player = Schema.Struct({ id: Schema.String, nickname })
const Standing = Schema.Struct({ ...Player.fields, score: points })
export const RoundResult = Schema.Struct({
  guess: Guess, direction: points, distance: points, angle: Schema.Finite, within: Schema.Boolean, error: Schema.Finite,
})
export type RoundResult = typeof RoundResult.Type
export const RoomState = Schema.Struct({
  code, difficulty: Difficulty, seed: Schema.String, revision: Schema.Int,
  phase: Schema.Literals(["lobby", "guessing", "reveal", "finished"]),
  roundIds: Schema.Array(roundId), roundIndex, selfId: Schema.String, hostId: Schema.String,
  players: Schema.Array(Player), submittedPlayerIds: Schema.Array(Schema.String), readyPlayerIds: Schema.Array(Schema.String),
  standings: Schema.Array(Standing), ownResult: Schema.NullOr(RoundResult),
})
export type RoomState = typeof RoomState.Type
export const RoomSession = Schema.Struct({ credentials: RoomCredentials, state: RoomState })
export type RoomSession = typeof RoomSession.Type
export const LeaderboardEntry = Schema.Struct({ nickname, score: points })
export type LeaderboardEntry = typeof LeaderboardEntry.Type
export const Leaderboard = Schema.Array(LeaderboardEntry)
const requestId = Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{48}$/)))
export const CreateRoom = Schema.Struct({ nickname, difficulty: Difficulty, requestId })
export const JoinRoom = Schema.Struct({ code, nickname, requestId })
export const AdvanceRound = Schema.Struct({ credentials: RoomCredentials, roundIndex })
export const LockRound = Schema.Struct({ ...AdvanceRound.fields, guess: Guess })
export const SubmitSolo = Schema.Struct({
  nickname, difficulty: Difficulty, guesses: Schema.Array(Guess).check(
    Schema.isMinLength(roundCount), Schema.isMaxLength(roundCount)),
})

export const ErrorCode = Schema.Literals([
  "invalid_input", "invalid_room", "invalid_session", "phase_conflict", "host_only",
  "not_enough_players", "room_full", "server_busy", "server_error", "unreachable",
])
const ErrorBody = Schema.Struct({ code: ErrorCode, message: Schema.String })
export class OnlineError extends Error {
  override readonly name = "OnlineError"
  constructor(readonly code: typeof ErrorCode.Type, message: string) {
    super(message)
  }
}

export function createOnlineClient(baseUrl: string) {
  const root = `${baseUrl.replace(/\/+$/, "")}${apiPrefix}`
  const roomRequestId = () => Array.from(crypto.getRandomValues(new Uint8Array(24)), byte =>
    byte.toString(16).padStart(2, "0")).join("")
  async function request<S extends Schema.ConstraintDecoder<unknown, never>>(schema: S, path: string, body?: unknown) {
    const init: RequestInit = { signal: AbortSignal.timeout(8000) }
    if (body !== undefined) {
      init.method = "POST"
      init.headers = { "Content-Type": "application/json" }
      init.body = JSON.stringify(body)
    }
    let response: Response, value: unknown
    try {
      response = await fetch(`${root}/${path}`, init)
      value = await response.json()
    } catch {
      throw new OnlineError("unreachable", "Could not reach the online service. Check the server address and try again.")
    }
    if (!response.ok) {
      if (Schema.is(ErrorBody)(value)) throw new OnlineError(value.code, value.message)
      throw new OnlineError("server_error", "The online service returned an unexpected error.")
    }
    try {
      return Schema.decodeUnknownSync(schema)(value)
    } catch {
      throw new OnlineError("server_error", "The online service returned an unexpected response.")
    }
  }
  return {
    createRoom: (input: typeof CreateRoom.Type) => request(RoomSession, "rooms/create", {
      ...input, nickname: input.nickname.trim(), requestId: input.requestId ?? roomRequestId(),
    }),
    joinRoom: (input: typeof JoinRoom.Type) => request(RoomSession, "rooms/join", {
      code: input.code.trim().toUpperCase(), nickname: input.nickname.trim(), requestId: input.requestId ?? roomRequestId(),
    }),
    getRoom: (credentials: RoomCredentials) => request(RoomState, "rooms/state", credentials),
    startRoom: (credentials: RoomCredentials) => request(RoomState, "rooms/start", credentials),
    lockRound: (credentials: RoomCredentials, roundIndex: number, guess: Guess) =>
      request(RoomState, "rooms/lock", { credentials, roundIndex, guess }),
    advanceRoom: (credentials: RoomCredentials, roundIndex: number) =>
      request(RoomState, "rooms/advance", { credentials, roundIndex }),
    leaderboard: (difficulty: Difficulty) => request(Leaderboard, `scores/${encodeURIComponent(difficulty)}`),
    submitSolo: (input: typeof SubmitSolo.Type) => request(Leaderboard, "scores", {
      ...input, nickname: input.nickname.trim(),
    }),
  }
}

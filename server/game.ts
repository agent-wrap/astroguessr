import { randomBytes, randomInt } from "node:crypto"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { score } from "../src/astro.js"
import type { Observation } from "../src/catalog.js"
import {
  type AdvanceRound, type CreateRoom, type Difficulty, ErrorCode, type Guess, type JoinRoom, type LockRound,
  type RoomCredentials, type RoomSession, type RoomState, type RoundResult, type SubmitSolo, roundCount,
} from "../src/online.js"
import { Scores } from "./scores.js"

export class GameError extends Schema.TaggedError<GameError>()("GameError", {
  code: ErrorCode, status: Schema.Int, message: Schema.String,
}) {}

const conflict = (message: string) => new GameError({ code: "phase_conflict", status: 409, message })
const invalid = (message: string) => new GameError({ code: "invalid_input", status: 400, message })
type Phase = RoomState["phase"]
type Player = {
  readonly id: string
  readonly token: string
  readonly nickname: string
  readonly requestId: string | undefined
  readonly locks: Map<number, RoundResult>
  readonly ready: Set<number>
  seenAt: number
  score: number
}
type Room = {
  readonly code: string
  readonly difficulty: Difficulty
  readonly seed: string
  readonly rounds: readonly Observation[]
  readonly players: Player[]
  readonly creator: Player
  host: Player
  phase: Phase
  index: number
  revision: number
  seenAt: number
}

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
const absentMs = 90_000
const expireMs = 2 * 60 * 60_000
const roomLimit = 128
const playerLimit = 8
const sameGuess = (a: Guess, b: Guess) =>
  a.roundId === b.roundId && a.lightYears === b.lightYears && a.pin[0] === b.pin[0] && a.pin[1] === b.pin[1]

function shuffled(rounds: readonly Observation[]) {
  const list = [...rounds]
  for (let i = list.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    const a = list[i], b = list[j]
    if (a && b) [list[i], list[j]] = [b, a]
  }
  return list.slice(0, roundCount)
}

function player(nickname: string, now: number, requestId: string | undefined): Player {
  return {
    id: randomBytes(8).toString("hex"), token: randomBytes(24).toString("hex"),
    nickname, requestId, seenAt: now, score: 0, locks: new Map(), ready: new Set(),
  }
}

const activePlayers = (room: Room, now: number) => room.players.filter(p => now - p.seenAt < absentMs)

function reconcile(room: Room, now: number) {
  const active = activePlayers(room, now)
  const first = active[0]
  if (!first) return
  if (room.phase === "lobby" && !active.includes(room.host)) {
    room.host = first
    room.revision++
  } else if (room.phase === "guessing" && active.every(p => p.locks.has(room.index))) {
    for (const p of room.players) {
      const result = p.locks.get(room.index)
      if (result) p.score += result.direction + result.distance
    }
    room.phase = "reveal"
    room.revision++
  } else if (room.phase === "reveal" && active.every(p => p.ready.has(room.index))) {
    if (room.index + 1 === room.rounds.length) room.phase = "finished"
    else {
      room.index++
      room.phase = "guessing"
    }
    room.revision++
  }
}

function view(room: Room, self: Player): RoomState {
  const players = room.players.map(({ id, nickname }) => ({ id, nickname }))
  const standings = room.players.map(({ id, nickname, score }) => ({ id, nickname, score }))
    .sort((a, b) => b.score - a.score)
  let ownResult: RoundResult | null = null
  if (room.phase === "reveal" || room.phase === "finished") ownResult = self.locks.get(room.index) ?? null
  return {
    code: room.code, difficulty: room.difficulty, seed: room.seed, revision: room.revision,
    phase: room.phase, roundIds: room.rounds.map(r => r.id), roundIndex: room.index,
    selfId: self.id, hostId: room.host.id, players, standings, ownResult,
    submittedPlayerIds: room.players.filter(p => p.locks.has(room.index)).map(p => p.id),
    readyPlayerIds: room.players.filter(p => p.ready.has(room.index)).map(p => p.id),
  }
}

const session = (room: Room, self: Player): RoomSession => ({
  credentials: { code: room.code, token: self.token }, state: view(room, self),
})

function makeGame(catalog: readonly Observation[], scores: Scores["Service"]) {
  const observations = new Map(catalog.map(obs => [obs.id, obs]))
  if (observations.size < roundCount) throw new Error(`Multiplayer requires at least ${roundCount} unique observations`)
  const rooms = new Map<string, Room>()
  function findRoom(code: string, now: number) {
    for (const [key, room] of rooms) {
      if (now - room.seenAt >= expireMs) rooms.delete(key)
    }
    return rooms.get(code)
  }
  const missingRoom = () => new GameError({
    code: "invalid_room", status: 404, message: "This room does not exist or has expired.",
  })

  // Read the clock before updating state; each room transition runs without yielding.
  const update = (credentials: RoomCredentials, action: (room: Room, self: Player, now: number) => GameError | void) =>
    Effect.flatMap(Clock.currentTimeMillis, now => {
      const room = findRoom(credentials.code, now)
      if (!room) return Effect.fail(missingRoom())
      const self = room.players.find(p => p.token === credentials.token)
      if (!self) return Effect.fail(new GameError({
        code: "invalid_session", status: 401, message: "This browser no longer has valid credentials for the room.",
      }))
      self.seenAt = room.seenAt = now
      reconcile(room, now)
      const failure = action(room, self, now)
      if (failure) return Effect.fail(failure)
      reconcile(room, now)
      return Effect.succeed(view(room, self))
    })

  return {
    create: (input: typeof CreateRoom.Type) => Effect.flatMap(Clock.currentTimeMillis, now => {
      findRoom("", now)
      if (input.requestId) for (const room of rooms.values()) {
        if (room.creator.requestId === input.requestId) {
          if (room.creator.nickname !== input.nickname || room.difficulty !== input.difficulty) {
            return Effect.fail(invalid("This request ID is already in use for a different room."))
          }
          room.creator.seenAt = room.seenAt = now
          reconcile(room, now)
          return Effect.succeed(session(room, room.creator))
        }
      }
      if (rooms.size >= roomLimit) return Effect.fail(new GameError({
        code: "server_busy", status: 503, message: "The server has reached its room limit. Try again later.",
      }))
      let code: string
      do {
        code = Array.from({ length: 8 }, () => alphabet.charAt(randomInt(alphabet.length))).join("")
      } while (rooms.has(code))
      const creator = player(input.nickname, now, input.requestId)
      const room: Room = {
        code, difficulty: input.difficulty, seed: randomBytes(16).toString("hex"),
        rounds: shuffled(catalog), players: [creator], creator, host: creator,
        phase: "lobby", index: 0, revision: 0, seenAt: now,
      }
      rooms.set(code, room)
      return Effect.succeed(session(room, creator))
    }),
    join: (input: typeof JoinRoom.Type) => Effect.flatMap(Clock.currentTimeMillis, now => {
      const room = findRoom(input.code, now)
      if (!room) return Effect.fail(missingRoom())
      if (input.requestId) {
        const existing = room.players.find(p => p.requestId === input.requestId)
        if (existing) {
          if (existing.nickname !== input.nickname) return Effect.fail(invalid("This request ID is already in use."))
          existing.seenAt = room.seenAt = now
          reconcile(room, now)
          return Effect.succeed(session(room, existing))
        }
      }
      if (room.phase !== "lobby") return Effect.fail(conflict("This room has already started. Reopen it with your saved session."))
      if (room.players.length >= playerLimit) return Effect.fail(new GameError({
        code: "room_full", status: 409, message: "This room already has eight players.",
      }))
      const self = player(input.nickname, now, input.requestId)
      room.seenAt = now
      room.players.push(self)
      room.revision++
      reconcile(room, now)
      return Effect.succeed(session(room, self))
    }),
    state: (credentials: RoomCredentials) => update(credentials, () => {}),
    start: (credentials: RoomCredentials) => update(credentials, (room, self, now) => {
      if (room.host !== self) return new GameError({
        code: "host_only", status: 403, message: "Only the host can start the room.",
      })
      if (room.phase !== "lobby") return
      if (activePlayers(room, now).length < 2) return new GameError({
        code: "not_enough_players", status: 409, message: "At least two active players are needed to start.",
      })
      room.phase = "guessing"
      room.revision++
      return
    }),
    lock: (input: typeof LockRound.Type) => update(input.credentials, (room, self) => {
      const previous = self.locks.get(input.roundIndex)
      if (previous) {
        if (sameGuess(previous.guess, input.guess)) return
        return conflict("You already locked a different guess for that round.")
      }
      if (room.phase !== "guessing" || room.index !== input.roundIndex) {
        return conflict("That round is no longer accepting guesses. Refresh the room.")
      }
      const current = room.rounds[room.index]
      if (!current || input.guess.roundId !== current.id) return invalid("The guess does not match the current observation.")
      self.locks.set(room.index, { guess: input.guess, ...score(current, input.guess.pin, input.guess.lightYears) })
      room.revision++
      return
    }),
    advance: (input: typeof AdvanceRound.Type) => update(input.credentials, (room, self) => {
      if (self.ready.has(input.roundIndex)) return
      if (room.phase !== "reveal" || room.index !== input.roundIndex) {
        return conflict("That round is not waiting for players to advance. Refresh the room.")
      }
      self.ready.add(room.index)
      room.revision++
      return
    }),
    leaderboard: scores.list,
    submitSolo: (input: typeof SubmitSolo.Type) => {
      const seen = new Set<string>()
      let total = 0
      for (const guess of input.guesses) {
        const obs = observations.get(guess.roundId)
        if (!obs || seen.has(guess.roundId)) return Effect.fail(invalid("Submit 15 distinct guesses for known observations."))
        seen.add(guess.roundId)
        const { direction, distance } = score(obs, guess.pin, guess.lightYears)
        total += direction + distance
      }
      return scores.save(input.difficulty, input.nickname, total)
    },
  }
}

export class Game extends Context.Service<Game, ReturnType<typeof makeGame>>()("astraguessr/Game") {
  static layer(catalog: readonly Observation[]) {
    return Layer.effect(Game, Effect.map(Scores, scores => makeGame(catalog, scores)))
  }
}

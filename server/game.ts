import { randomBytes, randomInt } from "node:crypto"
import { Clock, Context, Effect, Layer, Schema } from "effect"
import { score } from "../src/astro.js"
import type { Observation } from "../src/catalog.js"
import { createFlight, listSources, normalizeSources, type TelescopeSources } from "../src/flight.js"
import type { MosaicBoard } from "../src/mosaic.js"
import {
  type AdvanceRound, type CreateRoom, type Difficulty, ErrorCode, type Guess, type JoinRoom, type LockRound,
  type RoomCredentials, type RoomSession, type RoomState, type RoundResult, type SubmitSolo, leaderboardSampleSize,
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
  lock: { readonly index: number; readonly result: RoundResult } | undefined
  readyIndex: number
  seenAt: number
  score: number
}
type Room = {
  readonly code: string
  readonly difficulty: Difficulty
  readonly seed: string
  readonly sources: TelescopeSources
  readonly flight: ReturnType<typeof createFlight>
  readonly players: Player[]
  readonly creator: Player
  host: Player
  phase: Phase
  index: number
  observation: Observation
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
const sameSources = (a: TelescopeSources, b: TelescopeSources) =>
  a.length === b.length && a.every((source, i) => source === b[i])

function player(nickname: string, now: number, requestId: string | undefined): Player {
  return {
    id: randomBytes(8).toString("hex"), token: randomBytes(24).toString("hex"),
    nickname, requestId, seenAt: now, score: 0, lock: undefined, readyIndex: -1,
  }
}

const activePlayers = (room: Room, now: number) => room.players.filter(p => now - p.seenAt < absentMs)
const roundLock = (player: Player, index: number) => {
  if (player.lock?.index === index) return player.lock.result
  return undefined
}

function reconcile(room: Room, now: number) {
  const active = activePlayers(room, now)
  const first = active[0]
  if (!first) return
  if (room.phase !== "finished" && !active.includes(room.host)) {
    room.host = first
    room.revision++
  }
  if (room.phase === "guessing" && active.every(p => roundLock(p, room.index) !== undefined)) {
    for (const p of room.players) {
      const result = roundLock(p, room.index)
      if (result) p.score += result.direction + result.distance
    }
    room.phase = "reveal"
    room.revision++
  } else if (room.phase === "reveal" && active.every(p => p.readyIndex === room.index)) {
    room.index++
    room.observation = room.flight.round(room.index).observation
    room.phase = "guessing"
    room.revision++
  }
}

function view(room: Room, self: Player): RoomState {
  const players = room.players.map(({ id, nickname }) => ({ id, nickname }))
  const standings = room.players.map(({ id, nickname, score }) => ({ id, nickname, score }))
    .sort((a, b) => b.score - a.score)
  let ownResult: RoundResult | null = null
  if (room.phase === "reveal" || room.phase === "finished") ownResult = roundLock(self, room.index) ?? null
  return {
    code: room.code, difficulty: room.difficulty, seed: room.seed, revision: room.revision,
    phase: room.phase, sources: room.sources, roundId: room.observation.id, roundIndex: room.index,
    selfId: self.id, hostId: room.host.id, players, standings, ownResult,
    submittedPlayerIds: room.players.filter(p => roundLock(p, room.index) !== undefined).map(p => p.id),
    readyPlayerIds: room.players.filter(p => p.readyIndex === room.index).map(p => p.id),
  }
}

const session = (room: Room, self: Player): RoomSession => ({
  credentials: { code: room.code, token: self.token }, state: view(room, self),
})

function makeGame(catalog: readonly Observation[], boards: readonly MosaicBoard[], scores: Scores["Service"]) {
  const available = listSources(catalog, boards)
  if (available.length === 0) throw new Error("Multiplayer requires at least one playable telescope")
  const validSources = (sources: TelescopeSources) => sources.every(source => available.includes(source))
  const unavailable = () => invalid("A selected telescope is unavailable on this server.")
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
      const sources = normalizeSources(input.sources)
      if (!validSources(sources)) return Effect.fail(unavailable())
      findRoom("", now)
      if (input.requestId) for (const room of rooms.values()) {
        if (room.creator.requestId === input.requestId) {
          if (room.creator.nickname !== input.nickname || room.difficulty !== input.difficulty || !sameSources(room.sources, sources)) {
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
      const seed = randomBytes(16).toString("hex")
      const flight = createFlight(catalog, boards, seed, sources)
      const room: Room = {
        code, difficulty: input.difficulty, seed, sources, flight, observation: flight.round(0).observation,
        players: [creator], creator, host: creator,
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
      const previous = roundLock(self, input.roundIndex)
      if (previous) {
        if (sameGuess(previous.guess, input.guess)) return
        return conflict("You already locked a different guess for that round.")
      }
      if (room.phase !== "guessing" || room.index !== input.roundIndex) {
        return conflict("That round is no longer accepting guesses. Refresh the room.")
      }
      const current = room.observation
      if (input.guess.roundId !== current.id) return invalid("The guess does not match the current observation.")
      self.lock = { index: room.index, result: { guess: input.guess, ...score(current, input.guess.pin, input.guess.lightYears) } }
      room.revision++
      return
    }),
    advance: (input: typeof AdvanceRound.Type) => update(input.credentials, (room, self) => {
      if (input.roundIndex <= self.readyIndex) return
      if (room.phase !== "reveal" || room.index !== input.roundIndex) {
        return conflict("That round is not waiting for players to advance. Refresh the room.")
      }
      self.readyIndex = room.index
      room.revision++
      return
    }),
    finish: (input: typeof AdvanceRound.Type) => update(input.credentials, (room, self) => {
      if (room.host !== self) return new GameError({
        code: "host_only", status: 403, message: "Only the host can finish the room.",
      })
      if (room.index === input.roundIndex && room.phase === "finished") return
      if (room.index !== input.roundIndex || room.phase !== "reveal") {
        return conflict("The host can finish only after the current round is revealed. Refresh the room.")
      }
      room.phase = "finished"
      room.revision++
      return
    }),
    leaderboard: (difficulty: Difficulty, sources: TelescopeSources) => {
      if (!validSources(sources)) return Effect.fail(unavailable())
      return scores.list(difficulty, sources)
    },
    submitSolo: (input: typeof SubmitSolo.Type) => {
      if (!validSources(input.sources)) return Effect.fail(unavailable())
      if (input.guesses.length !== leaderboardSampleSize) {
        return Effect.fail(invalid(`Submit the first ${leaderboardSampleSize} guesses from this flight.`))
      }
      const flight = createFlight(catalog, boards, input.seed, input.sources)
      let total = 0
      for (const [index, guess] of input.guesses.entries()) {
        const obs = flight.round(index).observation
        if (obs.id !== guess.roundId) return Effect.fail(invalid("A guess does not match its flight observation."))
        const { direction, distance } = score(obs, guess.pin, guess.lightYears)
        total += direction + distance
      }
      return scores.save(input.difficulty, input.sources, input.nickname, Math.round(total / leaderboardSampleSize))
    },
  }
}

export class Game extends Context.Service<Game, ReturnType<typeof makeGame>>()("astraguessr/Game") {
  static layer(catalog: readonly Observation[], boards: readonly MosaicBoard[]) {
    return Layer.effect(Game, Effect.map(Scores, scores => makeGame(catalog, boards, scores)))
  }
}

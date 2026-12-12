import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { extname, resolve, sep } from "node:path"
import { Effect, Layer, ManagedRuntime, Schema } from "effect"
import type { Observation } from "../src/catalog.js"
import { TelescopeSources } from "../src/flight.js"
import type { MosaicBoard } from "../src/mosaic.js"
import { apiPrefix, AdvanceRound, CreateRoom, Difficulty, JoinRoom, LockRound, RoomCredentials, SubmitSolo, leaderboardSampleSize } from "../src/online.js"
import { Game, GameError } from "./game.js"
import { Scores } from "./scores.js"

const maxBodyBytes = 16 * 1024
const readJson = (request: IncomingMessage) => Effect.tryPromise({
  try: async () => {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
      throw new GameError({ code: "invalid_input", status: 415, message: "Send the request as JSON." })
    }
    let size = 0
    const chunks: Buffer[] = []
    for await (const data of request.iterator({ destroyOnReturn: false })) {
      if (!Buffer.isBuffer(data)) throw new Error("Expected bytes")
      size += data.length
      if (size > maxBodyBytes) {
        throw new GameError({ code: "invalid_input", status: 413, message: "The request exceeds 16 KiB." })
      }
      chunks.push(data)
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks, size).toString("utf8"))
    return value
  },
  catch: error => {
    if (error instanceof GameError) return error
    return new GameError({ code: "invalid_input", status: 400, message: "The request is not valid JSON." })
  },
})

const decode = <S extends Schema.ConstraintDecoder<unknown, never>>(schema: S, value: unknown, message: string) =>
  Schema.decodeUnknownEffect(schema)(value).pipe(
    Effect.mapError(() => new GameError({ code: "invalid_input", status: 400, message })),
  )

const route = Effect.fnUntraced(function*(pathname: string, request: IncomingMessage) {
  const game = yield* Game
  const path = pathname.slice(apiPrefix.length)
  if (request.method === "GET" && path.startsWith("/scores/")) {
    const [difficulty, sources] = yield* decode(
      Schema.Tuple([Difficulty, Schema.String]), path.slice("/scores/".length).split("/"),
      "Choose a difficulty and telescope sources.",
    )
    const selected = yield* decode(TelescopeSources, sources.split(","), "Choose one or more distinct telescope sources.")
    return yield* game.leaderboard(difficulty, selected)
  }
  if (request.method === "POST") {
    switch (path) {
      case "/scores": {
        const input = yield* readJson(request).pipe(Effect.flatMap(value =>
          decode(SubmitSolo, value, `Enter a nickname and the first ${leaderboardSampleSize} valid flight guesses.`)))
        return yield* game.submitSolo(input)
      }
      case "/rooms/create": {
        const input = yield* readJson(request).pipe(Effect.flatMap(value =>
          decode(CreateRoom, value, "Enter a nickname up to 24 characters and choose a difficulty and telescope sources.")))
        return yield* game.create(input)
      }
      case "/rooms/join": {
        const input = yield* readJson(request).pipe(Effect.flatMap(value =>
          decode(JoinRoom, value, "Enter an eight-character room code and a nickname up to 24 characters.")))
        return yield* game.join(input)
      }
      case "/rooms/state":
      case "/rooms/start": {
        const credentials = yield* readJson(request).pipe(Effect.flatMap(value =>
          decode(RoomCredentials, value, "Valid room credentials are required.")))
        if (path === "/rooms/start") return yield* game.start(credentials)
        return yield* game.state(credentials)
      }
      case "/rooms/lock": {
        const input = yield* readJson(request).pipe(Effect.flatMap(value =>
          decode(LockRound, value, "Set valid sky coordinates and a range within the game limits.")))
        return yield* game.lock(input)
      }
      case "/rooms/advance":
      case "/rooms/finish": {
        const input = yield* readJson(request).pipe(Effect.flatMap(value =>
          decode(AdvanceRound, value, "Valid room credentials and a round number are required.")))
        if (path === "/rooms/finish") return yield* game.finish(input)
        return yield* game.advance(input)
      }
    }
  }
  return yield* new GameError({ status: 404, code: "invalid_input", message: "Unknown online endpoint." })
})

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  }).end(JSON.stringify(body))
}

const staticBase = "/astraguessr/"
const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"], [".js", "text/javascript; charset=utf-8"], [".css", "text/css; charset=utf-8"],
  [".json", "application/json"], [".svg", "image/svg+xml"], [".webp", "image/webp"], [".woff2", "font/woff2"],
  [".wasm", "application/wasm"], [".pack", "application/octet-stream"],
  [".png", "image/png"], [".ico", "image/x-icon"], [".txt", "text/plain; charset=utf-8"], [".mp3", "audio/mpeg"],
])

async function staticFile(dist: string, pathname: string, request: IncomingMessage, response: ServerResponse) {
  if (request.method !== "GET" && request.method !== "HEAD") return response.writeHead(405).end()
  if (pathname === "/" || pathname === "/astraguessr") {
    return response.writeHead(302, { Location: staticBase }).end()
  }
  if (pathname.startsWith(staticBase)) {
    const path = resolve(dist, pathname.slice(staticBase.length) || "index.html")
    const type = contentTypes.get(extname(path))
    if (path.startsWith(`${dist}${sep}`) && type) {
      const info = await stat(path).catch(() => undefined)
      if (info?.isFile()) {
        response.writeHead(200, { "Content-Type": type, "Content-Length": info.size, "X-Content-Type-Options": "nosniff" })
        if (request.method === "HEAD") return response.end()
        const stream = createReadStream(path)
        stream.on("error", () => response.destroy())
        response.on("close", () => stream.destroy())
        stream.pipe(response)
        return
      }
    }
  }
  response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end("Not found. Run npm run build to serve the game.")
  return
}

export function createOnlineServer({
  catalog, boards, database, dist, allowedOrigins,
}: {
  catalog: readonly Observation[]
  boards: readonly MosaicBoard[]
  database: string
  dist: string
  allowedOrigins: readonly string[]
}) {
  const runtime = ManagedRuntime.make(Game.layer(catalog, boards).pipe(Layer.provide(Scores.layer(database))))
  const staticRoot = resolve(dist)
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (request, response) => {
    let pathname: string
    try {
      pathname = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname)
    } catch {
      response.writeHead(400).end()
      return
    }
    if (!pathname.startsWith(`${apiPrefix}/`)) {
      void staticFile(staticRoot, pathname, request, response).catch(() => response.destroy())
      return
    }
    const { origin, host } = request.headers
    const cors = origin !== undefined && (allowedOrigins.includes(origin) ||
      origin === `http://${host}` || origin === `https://${host}`)
    response.setHeader("Vary", "Origin")
    if (cors) response.setHeader("Access-Control-Allow-Origin", origin)
    if (origin !== undefined && !cors) {
      sendJson(response, 403, { code: "invalid_input", message: "This origin is not allowed." })
      return
    }
    if (request.method === "OPTIONS") {
      response.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type",
      }).end()
      return
    }
    void runtime.runPromise(route(pathname, request).pipe(
      Effect.match({
        onSuccess: body => sendJson(response, 200, body),
        onFailure: error => {
          if (!request.complete) {
            response.setHeader("Connection", "close")
            request.resume()
          }
          sendJson(response, error.status, { code: error.code, message: error.message })
        },
      }),
    )).catch(() => {
      if (!response.headersSent) sendJson(response, 500, { code: "server_error", message: "The online service could not complete the request." })
      else response.destroy()
    })
  })
  return {
    server,
    initialize: () => runtime.runPromise(Game),
    close: async () => {
      if (server.listening) await new Promise<void>((done, fail) => {
        server.close(error => {
          if (error) fail(error)
          else done()
        })
      })
      await runtime.dispose()
    },
  }
}

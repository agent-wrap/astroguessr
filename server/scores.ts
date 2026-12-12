import { DatabaseSync } from "node:sqlite"
import { Context, Effect, Layer, Schema } from "effect"
import { normalizeSources, type TelescopeSources } from "../src/flight.js"
import { type Difficulty, Leaderboard, type LeaderboardEntry } from "../src/online.js"

export class Scores extends Context.Service<Scores, {
  list(difficulty: Difficulty, sources: TelescopeSources): Effect.Effect<readonly LeaderboardEntry[]>
  save(difficulty: Difficulty, sources: TelescopeSources, nickname: string, score: number): Effect.Effect<readonly LeaderboardEntry[]>
}>()("astraguessr/Scores") {
  static layer(path: string) {
    return Layer.effect(Scores, Effect.gen(function*() {
      const database = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(path)),
        database => Effect.sync(() => database.close()),
      )
      database.exec(`
        CREATE TABLE IF NOT EXISTS flight_high_scores (
          difficulty TEXT NOT NULL, sources TEXT NOT NULL, name_key TEXT NOT NULL,
          nickname TEXT NOT NULL, score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 10000),
          PRIMARY KEY (difficulty, sources, name_key)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS flight_high_scores_ranking ON flight_high_scores (difficulty, sources, score DESC, name_key);
      `)
      const select = database.prepare(`
        SELECT nickname, score FROM flight_high_scores WHERE difficulty = ? AND sources = ? ORDER BY score DESC, name_key LIMIT 20
      `)
      const upsert = database.prepare(`
        INSERT INTO flight_high_scores (difficulty, sources, name_key, nickname, score) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (difficulty, sources, name_key) DO UPDATE SET nickname = excluded.nickname, score = excluded.score
        WHERE excluded.score > flight_high_scores.score
      `)
      const decode = Schema.decodeUnknownSync(Leaderboard)
      const list = (difficulty: Difficulty, sources: string) => decode(select.all(difficulty, sources))
      return Scores.of({
        list: (difficulty, sources) => Effect.sync(() => list(difficulty, normalizeSources(sources).join(","))),
        save: (difficulty, sources, nickname, score) => Effect.sync(() => {
          const key = normalizeSources(sources).join(",")
          upsert.run(difficulty, key, nickname.normalize("NFC").toLowerCase(), nickname, score)
          return list(difficulty, key)
        }),
      })
    }))
  }
}

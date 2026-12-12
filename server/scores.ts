import { DatabaseSync } from "node:sqlite"
import { Context, Effect, Layer, Schema } from "effect"
import { type Difficulty, Leaderboard, type LeaderboardEntry } from "../src/online.js"

export class Scores extends Context.Service<Scores, {
  list(difficulty: Difficulty): Effect.Effect<readonly LeaderboardEntry[]>
  save(difficulty: Difficulty, nickname: string, score: number): Effect.Effect<readonly LeaderboardEntry[]>
}>()("astraguessr/Scores") {
  static layer(path: string) {
    return Layer.effect(Scores, Effect.gen(function*() {
      const database = yield* Effect.acquireRelease(
        Effect.sync(() => new DatabaseSync(path)),
        database => Effect.sync(() => database.close()),
      )
      database.exec(`
        CREATE TABLE IF NOT EXISTS high_scores (
          difficulty TEXT NOT NULL, name_key TEXT NOT NULL, nickname TEXT NOT NULL, score INTEGER NOT NULL,
          PRIMARY KEY (difficulty, name_key)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS high_scores_ranking ON high_scores (difficulty, score DESC, name_key);
      `)
      const select = database.prepare(`
        SELECT nickname, score FROM high_scores WHERE difficulty = ? ORDER BY score DESC, name_key LIMIT 20
      `)
      const upsert = database.prepare(`
        INSERT INTO high_scores (difficulty, name_key, nickname, score) VALUES (?, ?, ?, ?)
        ON CONFLICT (difficulty, name_key) DO UPDATE SET nickname = excluded.nickname, score = excluded.score
        WHERE excluded.score > high_scores.score
      `)
      const decode = Schema.decodeUnknownSync(Leaderboard)
      const list = (difficulty: Difficulty) => decode(select.all(difficulty))
      return Scores.of({
        list: difficulty => Effect.sync(() => list(difficulty)),
        save: (difficulty, nickname, score) => Effect.sync(() => {
          upsert.run(difficulty, nickname.normalize("NFC").toLowerCase(), nickname, score)
          return list(difficulty)
        }),
      })
    }))
  }
}

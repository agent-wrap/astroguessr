import type { JournalEntry } from "./observation-journal.js"

export type AstrodexSummary = Readonly<{
  totalScore: number
  possibleScore: number
  attempts: number
  discoveries: number
}>

const skyMax = 5000
const dualMax = 10000

function isCount(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0
}

export function summarizeAstrodex(entries: readonly JournalEntry[]): AstrodexSummary {
  const attempts = new Set<string>()
  const discoveries = new Set<string>()
  let totalScore = 0, possibleScore = 0
  for (const entry of entries) {
    if (attempts.has(entry.attemptId)) continue
    let maximum = skyMax
    if (entry.version === 1) maximum = dualMax
    if (!isCount(entry.totalScore) || entry.totalScore > maximum) continue
    if (entry.version === 2 && entry.totalScore !== entry.score.direction) continue
    attempts.add(entry.attemptId)
    discoveries.add(entry.observation.id)
    totalScore += entry.totalScore
    possibleScore += maximum
  }
  return { totalScore, possibleScore, attempts: attempts.size, discoveries: discoveries.size }
}

function validSummary({ totalScore, possibleScore, attempts, discoveries }: AstrodexSummary): boolean {
  if (![totalScore, possibleScore, attempts, discoveries].every(isCount)) return false
  if (totalScore > possibleScore || discoveries > attempts || (discoveries === 0) !== (attempts === 0)) return false
  // Each attempt contributes one sky slot and at most one distance slot.
  const slots = possibleScore / skyMax
  return Number.isInteger(slots) && slots >= attempts && slots - attempts <= attempts
}

export function astrodexScoreHash(summary: AstrodexSummary): string | undefined {
  if (!validSummary(summary)) return
  const { totalScore, possibleScore, attempts, discoveries } = summary
  return `#/score?v=1&t=${totalScore}&p=${possibleScore}&a=${attempts}&d=${discoveries}`
}

const scoreHash = /^#\/score\?v=1&t=(0|[1-9][0-9]*)&p=(0|[1-9][0-9]*)&a=(0|[1-9][0-9]*)&d=(0|[1-9][0-9]*)$/

export function parseAstrodexScoreHash(hash: string): AstrodexSummary | undefined {
  if (hash.length > 96) return
  const parts = scoreHash.exec(hash)
  if (!parts) return
  const [, total, possible, attempts, discoveries] = parts
  const summary = { totalScore: Number(total), possibleScore: Number(possible), attempts: Number(attempts), discoveries: Number(discoveries) }
  if (astrodexScoreHash(summary) !== hash) return
  return summary
}

/** Per-note and per-session summaries of the attempt log. */
import { midiToName } from './notes.js'

function median(xs) {
  if (!xs.length) return null
  const s = xs.slice().sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

export function perNote(attempts) {
  const by = new Map()
  for (const a of attempts) {
    if (!by.has(a.target)) by.set(a.target, [])
    by.get(a.target).push(a)
  }
  return [...by.entries()]
    .map(([midi, rows]) => ({
      midi,
      name: midiToName(midi),
      n: rows.length,
      accuracy: rows.filter((r) => r.correct).length / rows.length,
      median_ms: median(rows.filter((r) => r.correct).map((r) => r.rt_ms)),
    }))
    .sort((a, b) => a.accuracy - b.accuracy || (b.median_ms ?? 1e9) - (a.median_ms ?? 1e9))
}

/** The target measure: per session, the start-of-session test's accuracy and median time. */
export function testBySession(attempts) {
  const by = new Map()
  for (const a of attempts.filter((r) => r.phase === 'test')) {
    if (!by.has(a.session_id)) by.set(a.session_id, [])
    by.get(a.session_id).push(a)
  }
  return [...by.entries()]
    .map(([session_id, rows]) => ({
      session_id,
      ts: Math.min(...rows.map((r) => r.ts)),
      n: rows.length,
      accuracy: rows.filter((r) => r.correct).length / rows.length,
      median_ms: median(rows.filter((r) => r.correct).map((r) => r.rt_ms)),
    }))
    .sort((a, b) => a.ts - b.ts)
}

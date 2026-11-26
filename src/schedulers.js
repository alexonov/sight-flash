/**
 * Next-note rules. Every rule returns the picked note AND the chance it had of
 * being picked, so logs can later score other rules fairly (off-policy evaluation).
 */
import { isNaturalMidi } from './notes.js'

export const SCHEDULERS = {
  random: 'Random',
  weakest: 'Weakest first',
}

/** Notes in [min, max], naturals only unless accidentals. */
export function notePool(min, max, accidentals) {
  const pool = []
  for (let m = Math.min(min, max); m <= Math.max(min, max); m++) {
    if (accidentals || isNaturalMidi(m)) pool.push(m)
  }
  return pool
}

/** Draw one item from a {midi: prob} map. */
function drawFrom(probs, rand = Math.random) {
  const entries = Object.entries(probs)
  let r = rand()
  for (const [midi, p] of entries) {
    r -= p
    if (r <= 0) return Number(midi)
  }
  return Number(entries[entries.length - 1][0])
}

/** Candidates: the pool minus the note just shown (no immediate repeats). */
function candidates(pool, exclude) {
  const c = pool.filter((m) => m !== exclude)
  return c.length ? c : pool
}

export function randomProbs(pool, exclude) {
  const c = candidates(pool, exclude)
  return Object.fromEntries(c.map((m) => [m, 1 / c.length]))
}

/**
 * Weakness per note from past attempts: miss rate and slowness, with a prior
 * so unseen notes count as weak. Higher = weaker.
 */
export function weakness(pool, attempts) {
  const PRIOR_N = 2
  const PRIOR_MISS = 0.5
  const PRIOR_MS = 3000
  const out = {}
  for (const m of pool) {
    const rows = attempts.filter((a) => a.target === m)
    const misses = rows.filter((a) => !a.correct).length
    const okTimes = rows.filter((a) => a.correct).map((a) => a.rt_ms)
    const missRate = (misses + PRIOR_MISS * PRIOR_N) / (rows.length + PRIOR_N)
    const meanMs = (okTimes.reduce((s, x) => s + x, 0) + PRIOR_MS * PRIOR_N) / (okTimes.length + PRIOR_N)
    out[m] = missRate + meanMs / 6000
  }
  return out
}

/**
 * Weakest first, softened: chance proportional to exp(weakness / temperature).
 * Every note keeps a chance above zero, which off-policy evaluation needs.
 */
export function weakestProbs(pool, exclude, attempts, temperature = 0.3) {
  const c = candidates(pool, exclude)
  const w = weakness(c, attempts)
  const max = Math.max(...c.map((m) => w[m]))
  const raw = c.map((m) => Math.exp((w[m] - max) / temperature))
  const total = raw.reduce((s, x) => s + x, 0)
  return Object.fromEntries(c.map((m, i) => [m, raw[i] / total]))
}

export function pickNext(rule, pool, exclude, attempts, rand = Math.random) {
  const probs = rule === 'weakest' ? weakestProbs(pool, exclude, attempts) : randomProbs(pool, exclude)
  const midi = drawFrom(probs, rand)
  return { midi, prob: probs[midi] }
}

/** Fisher–Yates shuffle for the start-of-session test. */
export function shuffled(pool, rand = Math.random) {
  const a = pool.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

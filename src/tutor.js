/**
 * Tutor: decides what to practise from the attempt log alone, so there is nothing extra to store.
 *
 * - Note ladder (sounding MIDI, 4-string bass): naturals E1…G3 upward, then the sharps/flats.
 *   Start with 3 notes; the next note unlocks once every unlocked note is "known".
 *   Unlocks are replayed from the whole log in time order, so a bad day never locks a note again.
 * - Known = over its last 15 counted tries: at least 10 tries, ≥ 90 % right, median right-answer time ≤ 1.5 s.
 *   A timeout with no sound at all is not counted (that is a level/detection problem, not a reading miss).
 * - Daily target: minutes of actual answering today (time from note shown to judged, capped per note).
 */
import { isNaturalMidi } from './notes.js'
import { weakestProbs } from './schedulers.js'

const LOW = 28 // E1, open E
const HIGH = 55 // G3
export const LADDER = [
  ...range(LOW, HIGH).filter(isNaturalMidi),
  ...range(LOW, HIGH).filter((m) => !isNaturalMidi(m)),
]
export const START_NOTES = 3
export const KNOWN = { window: 15, minTries: 10, accuracy: 0.9, medianMs: 1500 }
export const NEW_NOTE_SHARE = 0.4 // chance the newest (not yet known) note is shown next
const CAP_MS = 8000

function range(a, b) {
  const out = []
  for (let m = a; m <= b; m++) out.push(m)
  return out
}

function median(xs) {
  if (!xs.length) return null
  const s = xs.slice().sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** Rows that say something about reading: drop timeouts where nothing was heard. */
export const counts = (row) => !(row.timed_out && row.heard_sound === false)

export function noteStatus(recent) {
  const n = recent.length
  const right = recent.filter((r) => r.correct)
  const accuracy = n ? right.length / n : 0
  const medianMs = median(right.map((r) => r.rt_ms))
  const known = n >= KNOWN.minTries && accuracy >= KNOWN.accuracy && medianMs != null && medianMs <= KNOWN.medianMs
  return { n, accuracy, medianMs, known }
}

const dayKey = (ts) => {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * @param {object[]} attempts  the whole log
 * @param {{ now?: number, dailyMinutes?: number }} opts
 */
export function tutorState(attempts, { now = Date.now(), dailyMinutes = 5 } = {}) {
  const rows = attempts.slice().sort((a, b) => a.ts - b.ts)
  const recent = new Map() // midi -> last KNOWN.window counted rows
  let unlocked = START_NOTES
  const allKnown = () => LADDER.slice(0, unlocked).every((m) => noteStatus(recent.get(m) || []).known)
  for (const r of rows) {
    if (!counts(r)) continue
    const list = recent.get(r.target) || []
    list.push(r)
    if (list.length > KNOWN.window) list.shift()
    recent.set(r.target, list)
    while (unlocked < LADDER.length && allKnown()) unlocked += 1
  }
  const notes = LADDER.slice(0, unlocked)
  const status = Object.fromEntries(notes.map((m) => [m, noteStatus(recent.get(m) || [])]))
  const newest = notes[notes.length - 1]
  const newNote = status[newest].known ? null : newest

  // Minutes per day
  const msByDay = new Map()
  for (const r of rows) {
    const k = dayKey(r.ts)
    msByDay.set(k, (msByDay.get(k) || 0) + Math.min(r.rt_ms ?? 0, CAP_MS))
  }
  const targetMs = dailyMinutes * 60000
  const todayMs = msByDay.get(dayKey(now)) || 0
  let streak = 0
  const d = new Date(now)
  if (todayMs < targetMs) d.setDate(d.getDate() - 1) // today still open: count from yesterday
  while ((msByDay.get(dayKey(d.getTime())) || 0) >= targetMs) {
    streak += 1
    d.setDate(d.getDate() - 1)
  }
  if (todayMs >= targetMs) streak = Math.max(streak, 1)

  return {
    notes,
    status,
    newNote,
    complete: unlocked === LADDER.length && newNote == null,
    todayMs,
    targetMs,
    todayDone: todayMs >= targetMs,
    streak,
  }
}

/** Next note: the newest note gets a fixed share, the rest go to "weakest first". Returns the chance too. */
export function pickTutor(state, prev, attempts, rand = Math.random) {
  const { notes, newNote } = state
  const others = notes.filter((m) => m !== newNote)
  const newShare = newNote != null && prev !== newNote && others.length ? NEW_NOTE_SHARE : 0
  const probs = {}
  if (newNote != null && (newShare > 0 || !others.length)) probs[newNote] = others.length ? newShare : 1
  if (others.length) {
    const w = weakestProbs(others, prev, attempts.filter(counts))
    for (const [m, p] of Object.entries(w)) probs[m] = (probs[m] || 0) + p * (1 - newShare)
  }
  let r = rand()
  const entries = Object.entries(probs)
  for (const [m, p] of entries) {
    r -= p
    if (r <= 0) return { midi: Number(m), prob: p }
  }
  const [m, p] = entries[entries.length - 1]
  return { midi: Number(m), prob: p }
}

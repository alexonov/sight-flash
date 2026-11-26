/**
 * Offline smoke: note math + YIN on a synthetic sine (no mic).
 * Run: node scripts/smoke.mjs
 */
import {
  midiToName,
  freqToMidi,
  midiToFreq,
  randomMidiInRange,
  isNaturalMidi,
  BASS_DEFAULT,
} from '../src/notes.js'
import { detectPitchYin, createSustainGate } from '../src/pitch.js'

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

assert(midiToName(28) === 'E1', 'E1 name')
assert(midiToName(43) === 'G2', 'G2 name')
assert(Math.abs(midiToFreq(69) - 440) < 0.01, 'A4 freq')
assert(Math.round(freqToMidi(440)) === 69, 'A4 midi')
assert(isNaturalMidi(28), 'E1 natural')
assert(isNaturalMidi(29), 'F1 natural')
assert(!isNaturalMidi(30), 'F#1 not natural')

const r = randomMidiInRange(BASS_DEFAULT.min, BASS_DEFAULT.max)
assert(r >= BASS_DEFAULT.min && r <= BASS_DEFAULT.max, 'range')

for (let i = 0; i < 40; i++) {
  const n = randomMidiInRange(28, 55, null, { accidentals: false })
  assert(isNaturalMidi(n), `natural-only pick ${n}`)
  assert(n >= 28 && n <= 55, 'natural-only in range')
}

const sr = 44100
const freq = midiToFreq(28) // E1 ~41.2 Hz
const buf = new Float32Array(4096)
for (let i = 0; i < buf.length; i++) buf[i] = 0.25 * Math.sin((2 * Math.PI * freq * i) / sr)

const detected = detectPitchYin(buf, sr, 40, 500)
assert(detected, 'YIN should detect E1 sine')
assert(Math.abs(detected.freq - freq) < 1.5, `YIN freq ${detected.freq} vs ${freq}`)

const gate = createSustainGate({ sustainMs: 50 })
let stable = false
const t0 = 1000
for (let t = 0; t < 5; t++) {
  const g = gate.push(detected.freq, t0 + t * 20)
  if (g?.stable) stable = true
}
assert(stable, 'sustain gate should lock')

console.log('smoke ok', { detectedHz: detected.freq.toFixed(2), name: midiToName(Math.round(freqToMidi(detected.freq))) })

// --- schedulers: probabilities are valid and every candidate keeps a chance ---
const { notePool, randomProbs, weakestProbs, pickNext, shuffled } = await import('../src/schedulers.js')
const pool = notePool(28, 55, false)
assert(pool.length === 17, `naturals E1–G3 = 17, got ${pool.length}`)
for (const probs of [
  randomProbs(pool, 28),
  weakestProbs(pool, 28, [
    { target: 29, correct: false, rt_ms: 8000 },
    { target: 31, correct: true, rt_ms: 600 },
  ]),
]) {
  const total = Object.values(probs).reduce((s, x) => s + x, 0)
  assert(Math.abs(total - 1) < 1e-9, `probs sum to 1 (${total})`)
  assert(!('28' in probs), 'previous note excluded')
  assert(Object.values(probs).every((p) => p > 0), 'every candidate has a chance')
}
const wk = weakestProbs(pool, null, [
  { target: 29, correct: false, rt_ms: 8000 },
  { target: 29, correct: false, rt_ms: 8000 },
  { target: 31, correct: true, rt_ms: 600 },
  { target: 31, correct: true, rt_ms: 600 },
])
assert(wk[29] > wk[31], 'missed note is more likely than a fast correct one')
const pick = pickNext('weakest', pool, null, [])
assert(pool.includes(pick.midi) && pick.prob > 0, 'pickNext returns note + prob')
assert(shuffled(pool).slice().sort((a, b) => a - b).join() === pool.join(), 'test covers every note once')
console.log('schedulers ok', { weakestF1: wk[29].toFixed(3), weakestG1: wk[31].toFixed(3) })

// --- bass guitar positions (sounding pitch) ---
const { bassPosition } = await import('../src/notes.js')
assert(bassPosition(28) === 'E string, open', 'E1 = open E')
assert(bassPosition(31) === 'E string, fret 3', 'G1 = E string fret 3')
assert(bassPosition(33) === 'A string, open', 'A1 = open A')
assert(bassPosition(55) === 'G string, fret 12', 'G3 = G string fret 12')
assert(bassPosition(67) === 'G string, fret 24', 'G4 = G string fret 24')
console.log('bass positions ok')

// --- tutor: ladder, unlocks, daily target, picks ---
const { LADDER, tutorState, pickTutor, START_NOTES } = await import('../src/tutor.js')
assert(LADDER.slice(0, 4).join() === '28,29,31,33', 'ladder starts E F G A on the E/A strings')
assert(new Set(LADDER).size === LADDER.length && LADDER.length === 28, 'ladder covers E1–G3 once')
const T0 = new Date(2026, 10, 20, 18, 0).getTime()
let t = T0
const row = (target, correct, rt = 900, extra = {}) => ({ ts: (t += 2000), target, correct, rt_ms: rt, timed_out: false, ...extra })
let s0 = tutorState([], { now: T0 })
assert(s0.notes.length === START_NOTES && s0.newNote === 31, 'fresh start: 3 notes, G1 is new')
const good = []
for (let i = 0; i < 10; i++) for (const m of [28, 29, 31]) good.push(row(m, true))
let s1 = tutorState(good, { now: t })
assert(s1.notes.length === 4 && s1.newNote === 33, 'first three known → A1 unlocked')
const slow = [...good, ...Array.from({ length: 15 }, () => row(28, false))]
let s2 = tutorState(slow, { now: t })
assert(s2.notes.length === 4, 'a bad run later does not lock A1 again')
const silent = [...good, ...Array.from({ length: 10 }, () => row(33, false, 8000, { timed_out: true, heard_sound: false }))]
assert(tutorState(silent, { now: t }).status[33].n === 0, 'silent timeouts are not counted')
const fiveMin = Array.from({ length: 40 }, () => row(28, true, 8000))
let s3 = tutorState(fiveMin, { now: t, dailyMinutes: 5 })
assert(s3.todayDone && s3.streak === 1, '5 capped minutes today → done, streak 1')
assert(!tutorState(fiveMin, { now: t, dailyMinutes: 10 }).todayDone, 'quota is a parameter')
let newCount = 0
for (let i = 0; i < 2000; i++) if (pickTutor(s1, 28, good).midi === 33) newCount++
assert(newCount > 650 && newCount < 950, `new note ≈40% of picks (${newCount}/2000)`)
assert(pickTutor(s1, 33, good).midi !== 33, 'no immediate repeat of the new note')
console.log('tutor ok', { afterGood: s1.notes.length, newShare: newCount / 2000 })

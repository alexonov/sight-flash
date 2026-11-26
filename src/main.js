import './style.css'
import {
  BASS_DEFAULT,
  BASS_GUITAR,
  bassPosition,
  TREBLE_DEFAULT,
  buildNoteOptions,
  midiToName,
  centsOff,
} from './notes.js'
import { detectPitchYin, createSustainGate, frameLevel, RMS_GATE } from './pitch.js'
import { renderStaff } from './staff.js'
import { createMidiOut } from './midi-out.js'
import { notePool, pickNext, shuffled } from './schedulers.js'
import {
  addAttempt,
  allAttempts,
  exportAttempts,
  importAttempts,
  requestPersistence,
  mirrorSupported,
  chooseMirrorFile,
  restoreMirror,
  reconnectMirror,
  setMirrorStatusListener,
} from './log.js'
import { perNote, testBySession } from './stats.js'
import { tutorState, pickTutor } from './tutor.js'

const APP_VERSION = '0.4.0'
const TIMEOUT_MS = 8000
const ONSET_RATIO = 2 // a new pluck is at least twice the level of the decaying old note
const ONSET_MIN_RMS = 0.02

const SUSTAIN_MS = 220
const MATCH_CENTS = 50
// 4096 samples: YIN only finds periods up to half the window, and 2048 at 48 kHz stops at ≈47 Hz,
// so open E (41 Hz) and F1 (44 Hz) were never detected. See scripts/pitch_bench.mjs.
const BUFFER_SIZE = 4096
const PREFS_KEY = 'sight-flash-prefs'

const els = {
  staff: document.getElementById('staff'),
  noteName: document.getElementById('noteName'),
  listenState: document.getElementById('listenState'),
  detectedPitch: document.getElementById('detectedPitch'),
  score: document.getElementById('score'),
  streak: document.getElementById('streak'),
  tried: document.getElementById('tried'),
  stage: document.getElementById('stage'),
  clef: document.getElementById('clef'),
  rangeMin: document.getElementById('rangeMin'),
  rangeMax: document.getElementById('rangeMax'),
  device: document.getElementById('device'),
  startStop: document.getElementById('startStop'),
  refreshDevices: document.getElementById('refreshDevices'),
  toggleMidi: document.getElementById('toggleMidi'),
  resetScore: document.getElementById('resetScore'),
  accidentals: document.getElementById('accidentals'),
  accidentalsHint: document.getElementById('accidentalsHint'),
  showNames: document.getElementById('showNames'),
  bassMode: document.getElementById('bassMode'),
  bassModeHint: document.getElementById('bassModeHint'),
  scheduler: document.getElementById('scheduler'),
  startTest: document.getElementById('startTest'),
  exportLog: document.getElementById('exportLog'),
  importLog: document.getElementById('importLog'),
  logCount: document.getElementById('logCount'),
  testTable: document.getElementById('testTable'),
  noteTable: document.getElementById('noteTable'),
  meterFill: document.getElementById('meterFill'),
  meterPeak: document.getElementById('meterPeak'),
  meterGate: document.getElementById('meterGate'),
  soundCheck: document.getElementById('soundCheck'),
  checkPanel: document.getElementById('checkPanel'),
  checkFill: document.getElementById('checkFill'),
  checkPeak: document.getElementById('checkPeak'),
  checkGate: document.getElementById('checkGate'),
  checkDb: document.getElementById('checkDb'),
  checkVerdict: document.getElementById('checkVerdict'),
  checkReadout: document.getElementById('checkReadout'),
  checkNotes: document.getElementById('checkNotes'),
  checkSkip: document.getElementById('checkSkip'),
  checkRestart: document.getElementById('checkRestart'),
  mirrorPick: document.getElementById('mirrorPick'),
  mirrorReconnect: document.getElementById('mirrorReconnect'),
  storageStatus: document.getElementById('storageStatus'),
  app: document.getElementById('app'),
  mode: document.getElementById('mode'),
  dailyMinutes: document.getElementById('dailyMinutes'),
  tutorMsg: document.getElementById('tutorMsg'),
  tutorToday: document.getElementById('tutorToday'),
  tutorNotes: document.getElementById('tutorNotes'),
  tutorStreak: document.getElementById('tutorStreak'),
}

// Level meter scale: −60 dBFS (empty) … 0 dBFS (full)
const METER_FLOOR_DB = -60
const GATE_DB = 20 * Math.log10(RMS_GATE)
const meterPct = (db) => `${Math.max(0, Math.min(100, ((db - METER_FLOOR_DB) / -METER_FLOOR_DB) * 100))}%`
// Sound check walk: open strings, the low notes on the E string, then the 12th frets (sounding MIDI)
const CHECK_NOTES = [28, 33, 38, 43, 29, 31, 40, 45, 50, 55]

const state = {
  running: false,
  targetMidi: null,
  score: 0,
  streak: 0,
  tried: 0,
  stream: null,
  audioCtx: null,
  analyser: null,
  source: null,
  raf: 0,
  judging: false,
  sessionId: null,
  pool: [],
  testQueue: [],
  phase: 'practice',
  targetProb: null,
  shownAt: 0,
  timeoutId: 0,
  attempts: [],
  prevPlayed: null,
  freshSound: true,
  minRms: Infinity,
  mode: 'idle', // 'idle' | 'practice' | 'check'
  peakHoldDb: -120,
  peakHoldAt: 0,
  check: { done: {}, heard: {}, idx: 0 },
  heardSound: false,
  tutor: null,
  tutorDoneShown: false,
}

const gate = createSustainGate({ sustainMs: SUSTAIN_MS, centsTolerance: 55 })
const midiOut = createMidiOut()
const floatBuf = new Float32Array(BUFFER_SIZE)

function loadPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return
    const p = JSON.parse(raw)
    if (typeof p.accidentals === 'boolean') els.accidentals.checked = p.accidentals
    if (p.showNames === 'always' || p.showNames === 'after') els.showNames.value = p.showNames
    if (p.scheduler === 'random' || p.scheduler === 'weakest') els.scheduler.value = p.scheduler
    if (typeof p.startTest === 'boolean') els.startTest.checked = p.startTest
    if (typeof p.bassMode === 'boolean') els.bassMode.checked = p.bassMode
    if (p.mode === 'tutor' || p.mode === 'free') els.mode.value = p.mode
    if (Number(p.dailyMinutes) >= 1) els.dailyMinutes.value = String(Math.round(p.dailyMinutes))
  } catch {
    /* ignore corrupt prefs */
  }
  syncAccidentalsHint()
}

function savePrefs() {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        accidentals: els.accidentals.checked,
        showNames: els.showNames.value,
        scheduler: els.scheduler.value,
        bassMode: els.bassMode.checked,
        startTest: els.startTest.checked,
        mode: els.mode.value,
        dailyMinutes: Number(els.dailyMinutes.value) || 5,
      }),
    )
  } catch {
    /* private mode / quota */
  }
}

function syncAccidentalsHint() {
  els.accidentalsHint.textContent = els.accidentals.checked
    ? 'on — include ♯/♭'
    : 'off — naturals only'
}

function showNoteName(text) {
  els.noteName.textContent = text
  els.noteName.hidden = false
}

function hideNoteNameUntilAttempt() {
  if (els.showNames.value === 'after') {
    els.noteName.textContent = ''
    els.noteName.hidden = true
  }
}

function revealNoteNameAfterAttempt() {
  if (state.targetMidi == null) return
  showNoteName(noteLabel(state.targetMidi))
}

/** Bass guitar music is written an octave above how it sounds; MIDI in the app stays the sounding pitch. */
function writtenMidi(midi) {
  if (midi == null) return null
  return els.bassMode.checked ? midi + 12 : midi
}

function noteLabel(midi) {
  return midiToName(writtenMidi(midi))
}

function fillRangeSelects() {
  const bass = els.bassMode.checked
  const lo = bass ? BASS_GUITAR.min : 24
  const hi = bass ? BASS_GUITAR.max : 84
  for (const sel of [els.rangeMin, els.rangeMax]) {
    sel.innerHTML = ''
    for (let m = lo; m <= hi; m++) {
      const opt = document.createElement('option')
      opt.value = String(m)
      opt.textContent = bass ? `${noteLabel(m)} · ${bassPosition(m)}` : midiToName(m)
      sel.appendChild(opt)
    }
  }
  if (bass) els.clef.value = 'bass'
  els.clef.disabled = bass
  els.bassModeHint.textContent = bass ? 'on — bass range, written as in bass books' : 'off — any range, concert pitch'
  applyClefDefaults()
}

function applyClefDefaults() {
  const def = els.clef.value === 'bass' ? BASS_DEFAULT : TREBLE_DEFAULT
  els.rangeMin.value = String(def.min)
  els.rangeMax.value = String(def.max)
}

function currentRange() {
  let min = Number(els.rangeMin.value)
  let max = Number(els.rangeMax.value)
  if (min > max) [min, max] = [max, min]
  return { min, max }
}

function setFlash(kind) {
  els.stage.dataset.flash = kind || ''
  if (kind) {
    window.setTimeout(() => {
      if (els.stage.dataset.flash === kind) els.stage.dataset.flash = ''
    }, 380)
  }
}

function nextNote() {
  if (isTutor()) {
    state.phase = 'practice'
    const pick = pickTutor(state.tutor, state.targetMidi, state.attempts)
    state.targetMidi = pick.midi
    state.targetProb = pick.prob
  } else if (state.testQueue.length) {
    // Start-of-session test: every note once, random order. Chance = 1 / notes left.
    state.phase = 'test'
    state.targetProb = 1 / state.testQueue.length
    state.targetMidi = state.testQueue.shift()
  } else {
    state.phase = 'practice'
    const pick = pickNext(els.scheduler.value, state.pool, state.targetMidi, state.attempts)
    state.targetMidi = pick.midi
    state.targetProb = pick.prob
  }
  state.judging = true
  state.shownAt = performance.now()
  state.freshSound = false
  state.minRms = Infinity
  state.heardSound = false
  window.clearTimeout(state.timeoutId)
  state.timeoutId = window.setTimeout(() => {
    if (state.running && state.judging) judge(false, { timedOut: true })
  }, TIMEOUT_MS)
  gate.reset()
  midiOut.noteOff()
  renderStaff(els.staff, { midi: writtenMidi(state.targetMidi), clef: els.clef.value })
  const introducing = isTutor() && state.targetMidi === state.tutor.newNote && state.tutor.status[state.targetMidi].n < 3
  if (introducing) {
    showNoteName(`${noteLabel(state.targetMidi)} · ${bassPosition(state.targetMidi)}`)
  } else if (els.showNames.value === 'always') {
    showNoteName(noteLabel(state.targetMidi))
  } else {
    hideNoteNameUntilAttempt()
  }
  els.listenState.textContent =
    state.phase === 'test' ? `test · ${state.testQueue.length + 1} left` : 'listening…'
  els.listenState.dataset.state = 'listening'
}

function updateScoreboard() {
  els.score.textContent = String(state.score)
  els.streak.textContent = String(state.streak)
  els.tried.textContent = String(state.tried)
}

function resetScoreboard() {
  state.score = 0
  state.streak = 0
  state.tried = 0
  updateScoreboard()
}

async function listDevices() {
  // Need a permission probe so labels (e.g. "HX Stomp") appear on macOS/Chrome
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: true })
    probe.getTracks().forEach((t) => t.stop())
  } catch {
    // Permission may already be denied; still try enumerate
  }

  const devices = await navigator.mediaDevices.enumerateDevices()
  const inputs = devices.filter((d) => d.kind === 'audioinput')
  const prev = els.device.value
  els.device.innerHTML = ''
  const placeholder = document.createElement('option')
  placeholder.value = ''
  placeholder.textContent = inputs.length ? 'System default' : 'No inputs found — grant mic permission'
  els.device.appendChild(placeholder)
  for (const d of inputs) {
    const opt = document.createElement('option')
    opt.value = d.deviceId
    opt.textContent = d.label || `Input ${d.deviceId.slice(0, 8)}`
    els.device.appendChild(opt)
  }
  if (prev && [...els.device.options].some((o) => o.value === prev)) {
    els.device.value = prev
  } else {
    // Prefer HX Stomp if present
    const hx = inputs.find((d) => /hx|stomp|helix/i.test(d.label || ''))
    if (hx) els.device.value = hx.deviceId
  }
}

async function openAudio() {
  const constraints = {
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      ...(els.device.value ? { deviceId: { exact: els.device.value } } : {}),
    },
  }

  try {
    state.stream = await navigator.mediaDevices.getUserMedia(constraints)
  } catch (err) {
    els.listenState.textContent = 'mic blocked'
    els.listenState.dataset.state = 'error'
    alert(
      `Could not open audio input.\n\n${err.message}\n\nTips:\n• Allow microphone permission\n• Use localhost or HTTPS\n• Close Bitwig / HX Edit exclusive access\n• Pick HX Stomp in the device list`,
    )
    return false
  }

  state.audioCtx = new AudioContext()
  await state.audioCtx.resume()
  state.source = state.audioCtx.createMediaStreamSource(state.stream)
  state.analyser = state.audioCtx.createAnalyser()
  state.analyser.fftSize = BUFFER_SIZE
  state.source.connect(state.analyser)
  // No destination connect — silent monitoring
  return true
}

function closeAudio() {
  cancelAnimationFrame(state.raf)
  midiOut.noteOff()
  if (state.source) {
    try {
      state.source.disconnect()
    } catch {
      /* ignore */
    }
  }
  if (state.audioCtx) {
    state.audioCtx.close().catch(() => {})
  }
  if (state.stream) {
    state.stream.getTracks().forEach((t) => t.stop())
  }
  state.stream = null
  state.audioCtx = null
  state.analyser = null
  state.source = null
  showLevel(null)
}

const sessionInputs = () => [els.clef, els.rangeMin, els.rangeMax, els.device, els.accidentals, els.startTest, els.bassMode, els.mode]

async function startSession() {
  if (state.running) return
  if (state.mode === 'check') stopCheck()
  if (!(await openAudio())) return
  state.mode = 'practice'
  els.soundCheck.disabled = true

  state.running = true
  state.sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  if (isTutor()) {
    if (!els.bassMode.checked) {
      els.bassMode.checked = true
      fillRangeSelects()
    }
    refreshTutor()
    state.pool = state.tutor.notes
    state.testQueue = []
    state.tutorDoneShown = state.tutor.todayDone
  } else {
    const { min, max } = currentRange()
    state.pool = notePool(min, max, els.accidentals.checked)
    state.testQueue = els.startTest.checked ? shuffled(state.pool) : []
  }
  state.targetMidi = null
  resetScoreboard()
  els.startStop.textContent = 'Stop'
  els.startStop.classList.add('stop')
  sessionInputs().forEach((el) => {
    el.disabled = true
  })

  nextNote()
  loop()
}

function stopSession() {
  state.running = false
  state.judging = false
  state.testQueue = []
  window.clearTimeout(state.timeoutId)
  closeAudio()
  state.mode = 'idle'
  els.soundCheck.disabled = false
  els.startStop.textContent = 'Start'
  els.startStop.classList.remove('stop')
  els.listenState.textContent = 'idle'
  els.listenState.dataset.state = 'idle'
  els.detectedPitch.textContent = 'detected: —'
  sessionInputs().forEach((el) => {
    el.disabled = false
  })
  els.clef.disabled = els.bassMode.checked
  renderStaff(els.staff, { midi: null, clef: els.clef.value })
  showNoteName('—')
}

function loop() {
  if (!state.running || !state.analyser) return
  state.analyser.getFloatTimeDomainData(floatBuf)
  const level = frameLevel(floatBuf)
  showLevel(level)
  const result = detectPitchYin(floatBuf, state.audioCtx.sampleRate, 38, 500)

  if (result) {
    state.heardSound = true
    // A new pluck = level jumps well above the quietest level since the note appeared.
    state.minRms = Math.min(state.minRms, result.rms)
    if (result.rms > Math.max(ONSET_MIN_RMS, ONSET_RATIO * state.minRms)) state.freshSound = true
    const gated = gate.push(result.freq)
    const name = gated ? noteLabel(gated.midi) : '—'
    const hz = result.freq.toFixed(1)
    els.detectedPitch.textContent = `detected: ${name} (${hz} Hz)`
    if (gated?.stable) {
      midiOut.noteOn(gated.midi)
      // The previous note still ringing is not an answer: ignore it until the string
      // goes quiet or a new pluck arrives.
      const ringing = !state.freshSound && gated.midi === state.prevPlayed
      if (state.judging && state.targetMidi != null && !ringing) {
        const cents = Math.abs(centsOff(result.freq, state.targetMidi))
        const ok = gated.midi === state.targetMidi || cents <= MATCH_CENTS
        judge(ok, { played: gated.midi, cents: Math.round(centsOff(result.freq, state.targetMidi)) })
      }
    }
  } else {
    els.detectedPitch.textContent = 'detected: —'
    state.freshSound = true // silence: whatever comes next is a new sound
    gate.push(null)
    midiOut.noteOff()
  }

  state.raf = requestAnimationFrame(loop)
}

/** Update the small meter (and the big one in sound check). null = clear. */
function showLevel(level) {
  const now = performance.now()
  const rmsDb = level ? level.rmsDb : -120
  const peakDb = level ? level.peakDb : -120
  if (peakDb >= state.peakHoldDb || now - state.peakHoldAt > 1200) {
    state.peakHoldDb = peakDb
    state.peakHoldAt = now
  }
  const clip = state.peakHoldDb > -1
  for (const [fill, peak, gate] of [
    [els.meterFill, els.meterPeak, els.meterGate],
    [els.checkFill, els.checkPeak, els.checkGate],
  ]) {
    fill.style.width = meterPct(rmsDb)
    peak.style.left = meterPct(state.peakHoldDb)
    peak.dataset.clip = clip ? '1' : ''
    gate.style.left = meterPct(GATE_DB)
  }
  els.checkDb.textContent = level ? `peak ${Math.max(-99, Math.round(state.peakHoldDb))} dB` : '— dB'
}

/* ---------- sound check: level + detection test, never logged ---------- */

async function startCheck() {
  if (state.running || state.mode === 'check') return
  if (!(await openAudio())) return
  state.mode = 'check'
  state.check = { done: {}, heard: {}, idx: 0 }
  gate.reset()
  els.checkPanel.hidden = false
  els.soundCheck.textContent = 'End sound check'
  els.soundCheck.classList.add('on')
  els.startStop.disabled = true
  els.device.disabled = true
  renderCheckNotes()
  checkLoop()
}

function stopCheck() {
  if (state.mode !== 'check') return
  closeAudio()
  state.mode = 'idle'
  els.checkPanel.hidden = true
  els.soundCheck.textContent = 'Sound check'
  els.soundCheck.classList.remove('on')
  els.startStop.disabled = false
  els.device.disabled = false
}

function checkTarget() {
  const c = state.check
  while (c.idx < CHECK_NOTES.length && c.done[CHECK_NOTES[c.idx]]) c.idx += 1
  return c.idx < CHECK_NOTES.length ? CHECK_NOTES[c.idx] : null
}

function renderCheckNotes() {
  const target = checkTarget()
  els.checkNotes.innerHTML = CHECK_NOTES.map((m) => {
    const st = state.check.done[m] ? 'ok' : m === target ? 'now' : ''
    const heard = state.check.heard[m]
    const note = heard != null && !state.check.done[m] ? `<small>heard ${noteLabel(heard)}${octaveHint(heard, m)}</small>` : ''
    return `<span class="check-note" data-state="${st}"><b>${noteLabel(m)}</b><small>${bassPosition(m)}</small>${note}</span>`
  }).join('')
  if (target == null) setVerdict('good', 'All notes heard. Detection works with this sound; you can start practising.')
}

function octaveHint(heard, target) {
  const d = heard - target
  if (d === 12) return ' (an octave high)'
  if (d === -12) return ' (an octave low)'
  if (d === 19 || d === 7) return ' (a harmonic)'
  return ''
}

function setVerdict(stateName, text) {
  els.checkVerdict.dataset.state = stateName
  els.checkVerdict.textContent = text
}

function checkLoop() {
  if (state.mode !== 'check' || !state.analyser) return
  state.analyser.getFloatTimeDomainData(floatBuf)
  const level = frameLevel(floatBuf)
  showLevel(level)
  const diag = {}
  const result = detectPitchYin(floatBuf, state.audioCtx.sampleRate, 38, 500, diag)
  const gated = gate.push(result ? result.freq : null)
  const clarity = diag.clarity != null ? `${Math.round(diag.clarity * 100)}%` : '—'
  const target = checkTarget()

  if (state.peakHoldDb < -55) {
    setVerdict('bad', 'No signal. Check the input device above and that the bass is plugged in and turned up.')
  } else if (state.peakHoldDb > -1) {
    setVerdict('bad', 'Clipping. Turn the level down (HX output or bass volume).')
  } else if (!result && diag.reason === 'quiet' && level.peakDb > -50) {
    setVerdict('warn', 'Too quiet for the detector: the bar stays under the line. Turn the level up.')
  } else if (!result && diag.reason === 'unclear' && level.rms >= RMS_GATE) {
    setVerdict('warn', `Level is fine, but no clear pitch (clarity ${clarity}; needs 88%). Try the neck pickup, less treble, or pluck over the neck.`)
  } else if (gated?.stable) {
    const done = target == null ? 'All notes heard. ' : ''
    setVerdict('good', `${done}Hearing ${noteLabel(gated.midi)} clearly.`)
  }
  els.checkReadout.textContent = result
    ? `heard: ${noteLabel(Math.round(69 + 12 * Math.log2(result.freq / 440)))} (${result.freq.toFixed(1)} Hz) · clarity: ${clarity}`
    : `heard: — · clarity: ${clarity}`

  if (gated?.stable && target != null) {
    if (gated.midi === target) {
      state.check.done[target] = true
      gate.reset()
      renderCheckNotes()
    } else if (state.check.heard[target] !== gated.midi) {
      state.check.heard[target] = gated.midi
      renderCheckNotes()
    }
  }
  state.raf = requestAnimationFrame(checkLoop)
}

els.soundCheck.addEventListener('click', () => {
  if (state.mode === 'check') stopCheck()
  else startCheck()
})
els.checkSkip.addEventListener('click', () => {
  const t = checkTarget()
  if (t == null) return
  state.check.idx = CHECK_NOTES.indexOf(t) + 1 // stays unticked; comes back on "Start over"
  renderCheckNotes()
})
els.checkRestart.addEventListener('click', () => {
  state.check = { done: {}, heard: {}, idx: 0 }
  setVerdict('idle', 'Play any note.')
  renderCheckNotes()
})

/* ---------- storage status ---------- */

let pendingHandle = null

function showMirror(res) {
  els.mirrorPick.hidden = !mirrorSupported()
  els.mirrorReconnect.hidden = res.state !== 'needs-permission'
  if (res.state === 'needs-permission') pendingHandle = res.handle
  const parts = [state.persistent ? 'browser storage: kept' : 'browser storage: may be cleared by the browser']
  if (res.state === 'ok') {
    parts.push(`file copy: ${res.name}${res.rows != null ? ` (${res.rows} attempts)` : ''}`)
    if (res.added) parts.push(`restored ${res.added} attempts from the file`)
    els.mirrorPick.textContent = 'Change file…'
  } else if (res.state === 'needs-permission') {
    parts.push(`file copy: ${res.name}, paused — click Reconnect`)
  } else if (res.state === 'error') {
    parts.push(`file copy failed: ${res.message}`)
  } else if (mirrorSupported()) {
    parts.push('no file copy yet')
  } else {
    parts.push('use Export now and then as a backup')
  }
  els.storageStatus.textContent = parts.join(' · ')
}

async function refreshAttemptsAfterRestore(res) {
  if (res.added) {
    state.attempts = await allAttempts()
    renderStats()
    if (isTutor()) refreshTutor()
  }
  showMirror(res)
}

els.mirrorPick.addEventListener('click', async () => {
  try {
    await refreshAttemptsAfterRestore(await chooseMirrorFile())
  } catch (e) {
    if (e.name !== 'AbortError') showMirror({ state: 'error', message: e.message })
  }
})
els.mirrorReconnect.addEventListener('click', async () => {
  if (!pendingHandle) return
  try {
    await refreshAttemptsAfterRestore(await reconnectMirror(pendingHandle))
  } catch (e) {
    showMirror({ state: 'error', message: e.message })
  }
})
setMirrorStatusListener((res) => showMirror(res))

function judge(ok, { played = null, cents = null, timedOut = false } = {}) {
  state.judging = false
  window.clearTimeout(state.timeoutId)
  logAttempt({ ok, played, cents, timedOut })
  state.prevPlayed = played
  state.tried += 1
  if (ok) {
    state.score += 1
    state.streak += 1
    setFlash('good')
    els.listenState.textContent = 'correct'
    els.listenState.dataset.state = 'good'
  } else {
    state.streak = 0
    setFlash('bad')
    els.listenState.textContent = timedOut ? 'too slow' : 'miss'
    els.listenState.dataset.state = 'bad'
  }
  revealNoteNameAfterAttempt()
  updateScoreboard()
  window.setTimeout(() => {
    if (state.running) nextNote()
  }, 450)
}

function logAttempt({ ok, played, cents, timedOut }) {
  const row = {
    ts: Date.now(),
    session_id: state.sessionId,
    phase: state.phase,
    scheduler: state.phase === 'test' ? 'test' : isTutor() ? 'tutor' : els.scheduler.value,
    target: state.targetMidi,
    prob: state.targetProb,
    pool: state.pool,
    played,
    cents,
    correct: ok,
    timed_out: timedOut,
    rt_ms: Math.round(performance.now() - state.shownAt),
    clef: els.clef.value,
    notation: els.bassMode.checked ? 'bass-guitar-octave-up' : 'concert',
    mode: els.mode.value,
    heard_sound: state.heardSound,
    app_version: APP_VERSION,
  }
  state.attempts.push(row)
  addAttempt(row).catch((e) => console.warn('log write failed', e))
  renderStats()
  afterTutorAttempt()
}

/* ---------- tutor ---------- */

const isTutor = () => els.mode.value === 'tutor'
const clock = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`

function refreshTutor() {
  state.tutor = tutorState(state.attempts, { dailyMinutes: Number(els.dailyMinutes.value) || 5 })
  const t = state.tutor
  els.tutorToday.textContent = `${clock(Math.min(t.todayMs, t.targetMs))} / ${clock(t.targetMs)}${t.todayDone ? ' ✓' : ''}`
  const known = t.notes.filter((m) => m !== t.newNote).map(noteLabel)
  els.tutorNotes.textContent =
    (known.length ? known.join(' ') : '') + (t.newNote != null ? `${known.length ? ' + ' : ''}new: ${noteLabel(t.newNote)}` : '')
  els.tutorStreak.textContent = String(t.streak)
  return t
}

function tutorMessage(text, kind = 'info') {
  els.tutorMsg.textContent = text
  els.tutorMsg.dataset.kind = kind
  els.tutorMsg.hidden = !text
}

function afterTutorAttempt() {
  if (!isTutor() || !state.tutor) return
  const before = state.tutor.notes.length
  const t = refreshTutor()
  state.pool = t.notes
  if (t.notes.length > before) {
    const m = t.notes[t.notes.length - 1]
    tutorMessage(`New note: ${noteLabel(m)} (${bassPosition(m)}). It shows up more often until you know it.`)
  } else if (t.complete && t.notes.length === before && !state.tutorCompleteShown) {
    state.tutorCompleteShown = true
    tutorMessage('Every note from the low E to G3 is known. Free practice opens the rest of the neck.', 'done')
  }
  if (t.todayDone && !state.tutorDoneShown) {
    state.tutorDoneShown = true
    tutorMessage(`Today's ${els.dailyMinutes.value} minutes are done. Nice. Stay as long as you like.`, 'done')
  }
}

function applyMode() {
  els.app.dataset.mode = els.mode.value
  if (isTutor()) {
    if (!els.bassMode.checked) {
      els.bassMode.checked = true
      fillRangeSelects()
    }
    refreshTutor()
    if (state.tutor.todayDone) tutorMessage(`Today's ${els.dailyMinutes.value} minutes are done. Extra practice still counts.`, 'done')
    else tutorMessage(state.attempts.length ? '' : 'Press Start and play the note you see. The tutor starts with three notes and adds one when you know them.')
  } else {
    tutorMessage('')
  }
}

els.mode.addEventListener('change', () => {
  savePrefs()
  applyMode()
})
els.dailyMinutes.addEventListener('change', () => {
  savePrefs()
  applyMode()
})

const pct = (x) => `${Math.round(x * 100)}%`
const secs = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(2)} s`)
const when = (ts) =>
  `${new Date(ts).toLocaleDateString()} ${new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`

function renderStats() {
  els.logCount.textContent = `${state.attempts.length} attempts on this device`
  const tests = testBySession(state.attempts).slice(-10).reverse()
  els.testTable.innerHTML =
    '<tr><th>Session</th><th>Notes</th><th>Correct</th><th>Median time</th></tr>' +
    (tests.length
      ? tests
          .map((t) => `<tr><td>${when(t.ts)}</td><td>${t.n}</td><td>${pct(t.accuracy)}</td><td>${secs(t.median_ms)}</td></tr>`)
          .join('')
      : '<tr><td colspan="4">No tests yet.</td></tr>')
  const notes = perNote(state.attempts).slice(0, 12)
  els.noteTable.innerHTML =
    '<tr><th>Note</th><th>Tries</th><th>Correct</th><th>Median time</th></tr>' +
    (notes.length
      ? notes
          .map((n) => `<tr><td>${n.name}</td><td>${n.n}</td><td>${pct(n.accuracy)}</td><td>${secs(n.median_ms)}</td></tr>`)
          .join('')
      : '<tr><td colspan="4">No attempts yet.</td></tr>')
}

els.exportLog.addEventListener('click', async () => {
  const n = await exportAttempts()
  els.logCount.textContent = `exported ${n} attempts`
})

els.importLog.addEventListener('change', async () => {
  const file = els.importLog.files?.[0]
  if (!file) return
  try {
    const added = await importAttempts(file)
    state.attempts = await allAttempts()
    renderStats()
    alert(`Imported ${added} new attempts.`)
  } catch (e) {
    alert(`Import failed: ${e.message}`)
  } finally {
    els.importLog.value = ''
  }
})

els.scheduler.addEventListener('change', savePrefs)
els.bassMode.addEventListener('change', () => {
  fillRangeSelects()
  renderStaff(els.staff, { midi: null, clef: els.clef.value })
  savePrefs()
})
els.startTest.addEventListener('change', savePrefs)

els.startStop.addEventListener('click', () => {
  if (state.running) stopSession()
  else startSession()
})

els.refreshDevices.addEventListener('click', () => {
  listDevices().catch((e) => console.warn(e))
})

els.resetScore.addEventListener('click', () => {
  if (state.score === 0 && state.streak === 0 && state.tried === 0) return
  const ok = window.confirm('Clear score, streak, and tried?')
  if (!ok) return
  resetScoreboard()
})

els.clef.addEventListener('change', () => {
  applyClefDefaults()
  renderStaff(els.staff, { midi: null, clef: els.clef.value })
})

els.accidentals.addEventListener('change', () => {
  syncAccidentalsHint()
  savePrefs()
})

els.showNames.addEventListener('change', () => {
  savePrefs()
  if (!state.running) {
    showNoteName(els.noteName.textContent || '—')
    return
  }
  if (els.showNames.value === 'always' && state.targetMidi != null) {
    showNoteName(noteLabel(state.targetMidi))
  } else if (state.judging) {
    hideNoteNameUntilAttempt()
  }
})

els.toggleMidi.addEventListener('click', async () => {
  if (!midiOut.isEnabled()) {
    const res = await midiOut.init()
    if (!res.ok) {
      alert(`Web MIDI unavailable: ${res.reason}`)
      return
    }
    midiOut.setEnabled(true)
    els.toggleMidi.textContent = `MIDI out: ${res.selected || 'on'}`
    els.toggleMidi.classList.add('on')
  } else {
    midiOut.setEnabled(false)
    els.toggleMidi.textContent = 'MIDI out: off'
    els.toggleMidi.classList.remove('on')
  }
})

if (navigator.mediaDevices?.addEventListener) {
  navigator.mediaDevices.addEventListener('devicechange', () => {
    listDevices().catch(() => {})
  })
}

loadPrefs()
fillRangeSelects()
renderStaff(els.staff, { midi: null, clef: 'bass' })
listDevices().catch(() => {})
applyMode()
allAttempts()
  .then((rows) => {
    state.attempts = rows
    renderStats()
    applyMode()
  })
  .catch((e) => console.warn('log read failed', e))
requestPersistence().then(async (ok) => {
  state.persistent = ok
  try {
    await refreshAttemptsAfterRestore(await restoreMirror())
  } catch (e) {
    showMirror({ state: 'error', message: e.message })
  }
})

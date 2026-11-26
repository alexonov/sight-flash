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
import { detectPitchYin, createSustainGate } from './pitch.js'
import { renderStaff } from './staff.js'
import { createMidiOut } from './midi-out.js'
import { notePool, pickNext, shuffled } from './schedulers.js'
import { addAttempt, allAttempts, exportAttempts, importAttempts } from './log.js'
import { perNote, testBySession } from './stats.js'

const APP_VERSION = '0.2.0'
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
}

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
  if (state.testQueue.length) {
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
  window.clearTimeout(state.timeoutId)
  state.timeoutId = window.setTimeout(() => {
    if (state.running && state.judging) judge(false, { timedOut: true })
  }, TIMEOUT_MS)
  gate.reset()
  midiOut.noteOff()
  renderStaff(els.staff, { midi: writtenMidi(state.targetMidi), clef: els.clef.value })
  if (els.showNames.value === 'always') {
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

async function startSession() {
  if (state.running) return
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
    return
  }

  state.audioCtx = new AudioContext()
  await state.audioCtx.resume()
  state.source = state.audioCtx.createMediaStreamSource(state.stream)
  state.analyser = state.audioCtx.createAnalyser()
  state.analyser.fftSize = BUFFER_SIZE
  state.source.connect(state.analyser)
  // No destination connect — silent monitoring

  state.running = true
  state.sessionId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const { min, max } = currentRange()
  state.pool = notePool(min, max, els.accidentals.checked)
  state.testQueue = els.startTest.checked ? shuffled(state.pool) : []
  state.targetMidi = null
  resetScoreboard()
  els.startStop.textContent = 'Stop'
  els.startStop.classList.add('stop')
  ;[els.clef, els.rangeMin, els.rangeMax, els.device, els.accidentals, els.startTest, els.bassMode].forEach((el) => {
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
  els.startStop.textContent = 'Start'
  els.startStop.classList.remove('stop')
  els.listenState.textContent = 'idle'
  els.listenState.dataset.state = 'idle'
  els.detectedPitch.textContent = 'detected: —'
  ;[els.clef, els.rangeMin, els.rangeMax, els.device, els.accidentals, els.startTest, els.bassMode].forEach((el) => {
    el.disabled = false
  })
  els.clef.disabled = els.bassMode.checked
  renderStaff(els.staff, { midi: null, clef: els.clef.value })
  showNoteName('—')
}

function loop() {
  if (!state.running || !state.analyser) return
  state.analyser.getFloatTimeDomainData(floatBuf)
  const result = detectPitchYin(floatBuf, state.audioCtx.sampleRate, 38, 500)

  if (result) {
    // A new pluck = level jumps well above the quietest level since the note appeared.
    state.minRms = Math.min(state.minRms, result.rms)
    if (result.rms > Math.max(ONSET_MIN_RMS, ONSET_RATIO * state.minRms)) state.freshSound = true
    const gated = gate.push(result.freq)
    const name = gated ? midiToName(gated.midi) : '—'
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
    scheduler: state.phase === 'test' ? 'test' : els.scheduler.value,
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
    app_version: APP_VERSION,
  }
  state.attempts.push(row)
  addAttempt(row).catch((e) => console.warn('log write failed', e))
  renderStats()
}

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
allAttempts()
  .then((rows) => {
    state.attempts = rows
    renderStats()
  })
  .catch((e) => console.warn('log read failed', e))

/**
 * Offline pitch benchmark on synthetic plucked-bass notes (no mic).
 * Compares the current analysis window (2048 samples) with a longer one (4096),
 * each with and without a low-pass before YIN.
 * Run: node scripts/pitch_bench.mjs
 *
 * Synthetic note: harmonics 1..12 with 1/k amplitudes, a weakened fundamental
 * (fundGain), slight string inharmonicity, pluck decay, noisy attack.
 * It is a stand-in for a real DI, not a measurement of one.
 */
import { detectPitchYin } from '../src/pitch.js'
import { freqToMidi, midiToFreq, midiToName } from '../src/notes.js'

const SR = 48000

function rng(seed) {
  let s = seed >>> 0
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32)
}

function pluck(midi, { seconds = 0.8, fundGain = 0.35, seed = 1 } = {}) {
  const f0 = midiToFreq(midi)
  const rand = rng(seed + midi)
  const n = Math.round(seconds * SR)
  const out = new Float32Array(n)
  const B = 0.0004 // inharmonicity
  for (let k = 1; k <= 12; k++) {
    const fk = k * f0 * Math.sqrt(1 + B * k * k)
    if (fk > SR / 2) break
    const amp = (k === 1 ? fundGain : 1) / k
    const decay = 0.9 / (1 + 0.15 * k)
    const phase = rand() * 2 * Math.PI
    for (let i = 0; i < n; i++) {
      const t = i / SR
      out[i] += amp * Math.exp(-t / decay) * Math.sin(2 * Math.PI * fk * t + phase)
    }
  }
  for (let i = 0; i < Math.min(n, 0.03 * SR); i++) out[i] += 0.3 * (rand() * 2 - 1) * (1 - i / (0.03 * SR))
  return out
}

/** One-pole low-pass, applied twice (≈12 dB/oct), like a gentle BiquadFilter stand-in. */
function lowpass(x, cutoff) {
  const a = Math.exp((-2 * Math.PI * cutoff) / SR)
  let y = new Float32Array(x.length)
  for (let pass = 0; pass < 2; pass++) {
    let prev = 0
    const src = pass === 0 ? x : y
    const dst = new Float32Array(x.length)
    for (let i = 0; i < x.length; i++) dst[i] = prev = (1 - a) * src[i] + a * prev
    y = dst
  }
  return y
}

function frames(signal, win, hop = 768) {
  const res = []
  for (let end = Math.round(0.06 * SR); end <= signal.length; end += hop) {
    if (end - win < 0) continue
    res.push(signal.subarray(end - win, end))
  }
  return res
}

function score(variant) {
  let total = 0, right = 0, octave = 0, none = 0, other = 0
  const worst = []
  for (let midi = 28; midi <= 55; midi++) {
    for (const seed of [1, 2, 3]) {
      let sig = pluck(midi, { seed })
      if (variant.cutoff) sig = lowpass(sig, variant.cutoff)
      let r = 0, n = 0
      for (const fr of frames(sig, variant.win)) {
        const d = detectPitchYin(fr, SR, 38, 500)
        n++
        if (!d) { none++; continue }
        const m = Math.round(freqToMidi(d.freq))
        if (m === midi) { right++; r++ } else if (Math.abs(m - midi) === 12 || Math.abs(m - midi) === 24) octave++
        else other++
      }
      total += n
      if (seed === 1) worst.push([midiToName(midi), r / n])
    }
  }
  worst.sort((a, b) => a[1] - b[1])
  return {
    variant: variant.name,
    right: (right / total).toFixed(3),
    octave_err: (octave / total).toFixed(3),
    other_err: (other / total).toFixed(3),
    no_pitch: (none / total).toFixed(3),
    worst3: worst.slice(0, 3).map(([n, r]) => `${n}:${r.toFixed(2)}`).join(' '),
  }
}

const variants = [
  { name: 'now: 2048 window', win: 2048 },
  { name: '2048 + low-pass 250 Hz', win: 2048, cutoff: 250 },
  { name: '4096 window', win: 4096 },
  { name: '4096 + low-pass 250 Hz', win: 4096, cutoff: 250 },
]
console.table(variants.map(score))

/**
 * Headless check of the sound check panel without a bass: getUserMedia is replaced by a stream that
 * loops synthetic plucks (the sound check's notes, in order). (Chrome's fake-audio-file flag stays
 * silent in headless mode, so the stream is built in the page instead.) We open the built app, start the
 * sound check, wait, and read which notes turned green, the verdict and the meter.
 * Run: npm run build && node scripts/check_sound.mjs
 */
import { spawn } from 'node:child_process'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const CH = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const SR = 48000
const NOTES = [28, 33, 38, 43, 29, 31, 40, 45, 50, 55]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function plucks(level, notes, sr) {
  const per = Math.round(1.4 * sr)
  const out = new Float32Array(per * notes.length)
  notes.forEach((midi, n) => {
    const f0 = 440 * 2 ** ((midi - 69) / 12)
    for (let k = 1; k <= 8; k++) {
      const amp = (k === 1 ? 0.6 : 1) / k
      for (let i = 0; i < per; i++) {
        const t = i / sr
        out[n * per + i] += level * amp * Math.exp(-t / (1.2 / (1 + 0.2 * k))) * Math.sin(2 * Math.PI * k * f0 * t)
      }
    }
  })
  return out
}

async function run(level) {
  const dir = mkdtempSync(join(tmpdir(), 'sight-flash-check-'))
  const port = 5191
  const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', join(here, '..', 'dist')], { stdio: 'ignore' })
  const dbg = 9337
  const chrome = spawn(CH, ['--headless=new', '--disable-gpu', `--user-data-dir=${join(dir, 'profile')}`, `--remote-debugging-port=${dbg}`,
    '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' })
  try {
    let targets = null
    for (let i = 0; i < 40 && !targets; i++) { await sleep(250); targets = await fetch(`http://127.0.0.1:${dbg}/json`).then((r) => r.json()).catch(() => null) }
    const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl)
    await new Promise((r) => (ws.onopen = r))
    let id = 0
    const pending = new Map(), errors = []
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data)
      if (m.id && pending.has(m.id)) pending.get(m.id)(m)
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description)
    }
    const send = (method, params = {}) => new Promise((r) => { id += 1; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })) })
    const js = async (expression) => (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result.result.value
    await send("Runtime.enable")
    await send("Page.enable") // needed for addScriptToEvaluateOnNewDocument
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const pcm = (${plucks.toString()})(${level}, ${JSON.stringify(NOTES)}, ${SR})
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new AudioContext({ sampleRate: ${SR} })
        await ctx.resume()
        const buf = ctx.createBuffer(1, pcm.length, ${SR})
        const ch = buf.getChannelData(0)
        ch.set(pcm)
        const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true
        const dest = ctx.createMediaStreamDestination(); src.connect(dest); src.start()
        return dest.stream
      }
    })()` })
    await send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
    await sleep(2000)
    await js(`document.getElementById('soundCheck').click()`)
    let peak = -120
    for (let i = 0; i < (level > 0.01 ? 32 : 8); i++) {
      await sleep(1000)
      const db = await js(`parseFloat(document.getElementById('checkDb').textContent.replace('peak',''))`)
      if (!Number.isNaN(db)) peak = Math.max(peak, db)
    }
    const result = await js(`({
      ok: [...document.querySelectorAll('.check-note[data-state=ok] b')].map(b => b.textContent),
      heard: [...document.querySelectorAll('.check-note small:nth-of-type(2)')].map(s => s.textContent),
      verdict: document.getElementById('checkVerdict').textContent,
      storage: document.getElementById('storageStatus').textContent,
    })`)
    await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 1500, deviceScaleFactor: 1, mobile: false })
    await sleep(300)
    const shot = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(join(here, `last_check_sound_${level}.png`), Buffer.from(shot.result.data, 'base64'))
    return { level, peak, ...result, errors }
  } finally {
    chrome.kill()
    server.kill()
  }
}

let failed = false
for (const level of [0.3, 0.004]) {
  const r = await run(level)
  console.log(JSON.stringify(r, null, 1))
  if (level === 0.3 && r.ok.length !== NOTES.length) failed = true
  if (level === 0.004 && !/quiet|No signal/.test(r.verdict)) failed = true
  if (r.errors.length) failed = true
}
console.log(failed ? 'FAIL' : 'check_sound ok')
process.exit(failed ? 1 : 0)

/**
 * Headless check of tutor mode: seed the log with 30 fast right answers on the first three notes
 * plus 5 minutes today, reload, and check the bar shows the 4th note unlocked and today done; then
 * start a session (silent fake input) and check the card introduces a note.
 * Run: npm run build && node scripts/check_tutor.mjs
 */
import { spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const CH = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync(join(tmpdir(), 'sight-flash-tutor-'))
const port = 5192
const dbg = 9338
const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', join(here, '..', 'dist')], { stdio: 'ignore' })
const chrome = spawn(CH, ['--headless=new', '--disable-gpu', `--user-data-dir=${join(dir, 'profile')}`, `--remote-debugging-port=${dbg}`, '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' })
let failed = false
const ok = (label, cond, extra = '') => { if (!cond) failed = true; console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${extra ? `  — ${extra}` : ''}`) }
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
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `navigator.mediaDevices.getUserMedia = async () => {
    const ctx = new AudioContext(); const d = ctx.createMediaStreamDestination(); return d.stream }` })
  await send('Page.navigate', { url: `http://127.0.0.1:${port}/` })
  await sleep(1500)
  ok('fresh start shows a welcome line', /three notes/.test(await js(`document.getElementById('tutorMsg').textContent`)))
  ok('fresh start: 3 notes', /E2 F2 \+ new: G2/.test(await js(`document.getElementById('tutorNotes').textContent`)),
    await js(`document.getElementById('tutorNotes').textContent`))
  await js(`new Promise((resolve) => {
    const req = indexedDB.open('sight-flash', 2)
    req.onsuccess = () => {
      const tx = req.result.transaction('attempts', 'readwrite'); const st = tx.objectStore('attempts')
      let t = Date.now() - 3600e3
      for (let i = 0; i < 10; i++) for (const m of [28, 29, 31]) st.add({ ts: t += 1000, target: m, correct: true, rt_ms: 900, timed_out: false })
      for (let i = 0; i < 40; i++) st.add({ ts: t += 1000, target: 28, correct: true, rt_ms: 8000, timed_out: false })
      tx.oncomplete = () => resolve(true)
    }
  })`)
  await send('Page.reload')
  await sleep(1500)
  const notes = await js(`document.getElementById('tutorNotes').textContent`)
  ok('after 30 fast right answers: A2 unlocked as new', /E2 F2 G2 \+ new: A2/.test(notes), notes)
  const today = await js(`document.getElementById('tutorToday').textContent`)
  ok('5 minutes today: done', /5:00 \/ 5:00 ✓/.test(today), today)
  ok('done message shown', /done/.test(await js(`document.getElementById('tutorMsg').textContent`)))
  ok('free-mode controls hidden', await js(`getComputedStyle(document.getElementById('rangeMin').closest('label')).display === 'none'`))
  await js(`document.getElementById('startStop').click()`)
  await sleep(800)
  const card = await js(`document.getElementById('noteName').textContent`)
  ok('session shows a tutor note', /^(E2|F2|G2|A2)/.test(card), card)
  ok('no page errors', errors.length === 0, errors.join(' | '))
} finally {
  chrome.kill()
  server.kill()
}
console.log(failed ? 'FAIL' : 'check_tutor ok')
process.exit(failed ? 1 : 0)

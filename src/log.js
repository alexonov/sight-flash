/**
 * Attempt log in IndexedDB: one row per note shown. Export / import as JSON.
 * Optional on desktop Chrome/Edge: a mirror file on disk the app rewrites after every attempt,
 * and reads back on reconnect, so a cleared browser does not lose the log.
 *
 * Row fields:
 *   id, ts (ms epoch), session_id, phase ('test' | 'practice'), scheduler,
 *   target (MIDI), prob (chance the target had of being shown), pool (MIDI list),
 *   played (MIDI or null), cents (played vs target), correct (bool),
 *   timed_out (bool), rt_ms (note shown → judged), clef, app_version
 */
const DB_NAME = 'sight-flash'
const STORE = 'attempts'
const META = 'meta' // key/value: the mirror file handle
const FILE_KEY = 'mirrorFile'

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore(name, mode, fn) {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode)
    const result = fn(tx.objectStore(name))
    tx.oncomplete = () => resolve(result instanceof IDBRequest ? result.result : result)
    tx.onerror = () => reject(tx.error)
  })
}

export function addAttempt(row) {
  return withStore(STORE, 'readwrite', (s) => s.add(row)).then((id) => {
    scheduleMirrorWrite()
    return id
  })
}

export function allAttempts() {
  return withStore(STORE, 'readonly', (s) => s.getAll())
}

function toJson(rows) {
  return JSON.stringify(rows, null, 1)
}

export async function exportAttempts() {
  const rows = await allAttempts()
  const blob = new Blob([toJson(rows)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `sight-flash-log-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
  return rows.length
}

/** Merge rows into this device's log; skips rows already present (same ts + target). */
async function mergeRows(incoming) {
  if (!Array.isArray(incoming)) throw new Error('Not a sight-flash log file')
  const existing = await allAttempts()
  const seen = new Set(existing.map((r) => `${r.ts}:${r.target}`))
  let added = 0
  for (const row of incoming) {
    if (seen.has(`${row.ts}:${row.target}`)) continue
    const { id, ...rest } = row
    await withStore(STORE, 'readwrite', (s) => s.add(rest))
    added += 1
  }
  return added
}

export async function importAttempts(file) {
  const added = await mergeRows(JSON.parse(await file.text()))
  scheduleMirrorWrite()
  return added
}

/* ---------- storage safety ---------- */

/** Ask the browser not to clear our storage under pressure. Returns true if granted. */
export async function requestPersistence() {
  try {
    if (!navigator.storage?.persist) return false
    if (await navigator.storage.persisted()) return true
    return await navigator.storage.persist()
  } catch {
    return false
  }
}

export const mirrorSupported = () => typeof window.showSaveFilePicker === 'function'

let mirrorHandle = null
let writeTimer = 0
let onMirrorStatus = () => {}

export function setMirrorStatusListener(fn) {
  onMirrorStatus = fn
}

function scheduleMirrorWrite() {
  if (!mirrorHandle) return
  window.clearTimeout(writeTimer)
  writeTimer = window.setTimeout(() => {
    writeMirror().catch((e) => onMirrorStatus({ state: 'error', message: e.message }))
  }, 800)
}

async function writeMirror() {
  if (!mirrorHandle) return
  const rows = await allAttempts()
  const w = await mirrorHandle.createWritable()
  await w.write(toJson(rows))
  await w.close()
  onMirrorStatus({ state: 'ok', name: mirrorHandle.name, rows: rows.length, at: Date.now() })
}

/** Read the file, merge anything missing here (restores a cleared browser), then rewrite it. */
async function syncMirror() {
  let added = 0
  try {
    const text = await (await mirrorHandle.getFile()).text()
    if (text.trim()) added = await mergeRows(JSON.parse(text))
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e // an empty or new file is fine
  }
  await writeMirror()
  return added
}

/** User gesture: pick (or create) the mirror file. */
export async function chooseMirrorFile() {
  const handle = await window.showSaveFilePicker({
    suggestedName: 'sight-flash-log.json',
    types: [{ description: 'Sight Flash log', accept: { 'application/json': ['.json'] } }],
  })
  mirrorHandle = handle
  await withStore(META, 'readwrite', (s) => s.put(handle, FILE_KEY))
  const added = await syncMirror()
  return { state: 'ok', name: handle.name, added }
}

/**
 * On page load: find the saved file handle. Chrome keeps the permission only per visit, so this
 * returns 'needs-permission' when the user must click once (reconnectMirror) to allow writing again.
 */
export async function restoreMirror() {
  if (!mirrorSupported()) return { state: 'unsupported' }
  const handle = await withStore(META, 'readonly', (s) => s.get(FILE_KEY))
  if (!handle) return { state: 'none' }
  const perm = await handle.queryPermission({ mode: 'readwrite' })
  if (perm !== 'granted') {
    mirrorHandle = null
    return { state: 'needs-permission', name: handle.name, handle }
  }
  mirrorHandle = handle
  const added = await syncMirror()
  return { state: 'ok', name: handle.name, added }
}

/** User gesture: re-grant permission for the saved file. */
export async function reconnectMirror(handle) {
  const perm = await handle.requestPermission({ mode: 'readwrite' })
  if (perm !== 'granted') return { state: 'needs-permission', name: handle.name, handle }
  mirrorHandle = handle
  const added = await syncMirror()
  return { state: 'ok', name: handle.name, added }
}

export async function forgetMirror() {
  mirrorHandle = null
  await withStore(META, 'readwrite', (s) => s.delete(FILE_KEY))
}

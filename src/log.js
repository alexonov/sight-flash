/**
 * Attempt log in IndexedDB: one row per note shown. Export / import as JSON.
 *
 * Row fields:
 *   id, ts (ms epoch), session_id, phase ('test' | 'practice'), scheduler,
 *   target (MIDI), prob (chance the target had of being shown), pool (MIDI list),
 *   played (MIDI or null), cents (played vs target), correct (bool),
 *   timed_out (bool), rt_ms (note shown → judged), clef, app_version
 */
const DB_NAME = 'sight-flash'
const STORE = 'attempts'

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function withStore(mode, fn) {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const result = fn(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(result?.result ?? result)
    tx.onerror = () => reject(tx.error)
  })
}

export function addAttempt(row) {
  return withStore('readwrite', (s) => s.add(row))
}

export function allAttempts() {
  return withStore('readonly', (s) => s.getAll())
}

export async function exportAttempts() {
  const rows = await allAttempts()
  const blob = new Blob([JSON.stringify(rows, null, 1)], { type: 'application/json' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `sight-flash-log-${new Date().toISOString().slice(0, 10)}.json`
  a.click()
  URL.revokeObjectURL(a.href)
  return rows.length
}

/** Merge an exported file into this device's log; skips rows already present (same ts + target). */
export async function importAttempts(file) {
  const incoming = JSON.parse(await file.text())
  if (!Array.isArray(incoming)) throw new Error('Not a sight-flash log file')
  const existing = await allAttempts()
  const seen = new Set(existing.map((r) => `${r.ts}:${r.target}`))
  let added = 0
  for (const row of incoming) {
    if (seen.has(`${row.ts}:${row.target}`)) continue
    const { id, ...rest } = row
    await addAttempt(rest)
    added += 1
  }
  return added
}

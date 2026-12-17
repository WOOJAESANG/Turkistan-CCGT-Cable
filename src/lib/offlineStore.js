// Device-side copy of the server tables, so the dashboard still opens with the last
// downloaded data when there is no connection. A tiny key/value store on IndexedDB:
// one record per table plus a 'meta' record (whose data it is, when it was synced).

const DB_NAME = 'cable-dashboard-offline'
const STORE = 'kv'

let dbPromise = null

function openDb() {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }).catch(err => { dbPromise = null; throw err })
  return dbPromise
}

function run(mode, fn) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode)
    const req = fn(tx.objectStore(STORE))
    tx.oncomplete = () => resolve(req?.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  }))
}

export async function offlineGet(key) {
  try { return await run('readonly', s => s.get(key)) } catch { return undefined }
}

export async function offlineSet(key, value) {
  try { await run('readwrite', s => s.put(value, key)) } catch (err) { console.warn('[offline] save failed', key, err) }
}

export async function offlineClear() {
  try { await run('readwrite', s => s.clear()) } catch { /* nothing stored */ }
}

// Ask the browser not to evict this data under storage pressure (granted automatically
// for an installed app on Android; on iPhone, installing to the Home Screen is what keeps it).
export function requestPersistentStorage() {
  try { navigator.storage?.persist?.() } catch { /* unsupported */ }
}

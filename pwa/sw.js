// Service worker for the Cable Dashboard — keeps the app and its data files on the device
// so it opens with no connection. Built into dist/sw.js by the plugin in vite.config.js,
// which fills in the build id and the file list below.
//
//   page (navigation)       network first, falls back to the saved copy
//   /assets/*, data *.json  saved copy first (file names / ?v= change with every deploy)
//   /files/* (downloads)    network first; a document opened once stays available offline
//   Supabase, fonts, other  not touched — the app keeps its own copy of server data

const VERSION = __BUILD_ID__
const PRECACHE = __PRECACHE__

const SHELL = `cd-shell-${VERSION}`
const FILES = 'cd-files'
const PRECACHE_PATHS = new Set(PRECACHE.map(u => u.split('?')[0]))
// Servers answer with "Vary: Origin"; a module script request carries an Origin header the
// saved copy was fetched without, so without this the saved file never matches offline.
const MATCH = { ignoreVary: true }

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL)
    await cache.addAll(PRECACHE.map(u => new Request(u, { cache: 'reload' })))
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('cd-') && key !== SHELL && key !== FILES) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (req.mode === 'navigate') { event.respondWith(page(req)); return }
  if (url.pathname.startsWith('/files/')) { event.respondWith(download(req)); return }
  if (url.pathname.startsWith('/assets/') || url.pathname.endsWith('.json') || PRECACHE_PATHS.has(url.pathname)) {
    event.respondWith(savedFirst(req))
  }
})

// A weak site connection can hang for a long time; after a few seconds use the saved page.
function fetchWithin(req, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    fetch(req).then(r => { clearTimeout(timer); resolve(r) }, e => { clearTimeout(timer); reject(e) })
  })
}

async function savedPage() {
  return (await caches.open(SHELL)).match('/index.html', MATCH)
}

async function page(req) {
  try {
    const res = await fetchWithin(req, 4000)
    if (res.ok) return res
    return (await savedPage()) || res
  } catch {
    return (await savedPage()) || Response.error()
  }
}

async function savedFirst(req) {
  const cache = await caches.open(SHELL)
  const hit = await cache.match(req, MATCH)
  if (hit) return hit
  try {
    const res = await fetch(req)
    if (res.ok) cache.put(req, res.clone())
    return res
  } catch (err) {
    // Offline and this exact version isn't saved: any saved version of the file will do.
    const any = await caches.match(req, { ...MATCH, ignoreSearch: true })
    if (any) return any
    throw err
  }
}

async function download(req) {
  const cache = await caches.open(FILES)
  try {
    const res = await fetch(req)
    if (res.ok) cache.put(req, res.clone())
    return res
  } catch (err) {
    const saved = await cache.match(req, MATCH)
    if (saved) return saved
    throw err
  }
}

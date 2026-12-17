import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const ROOT = path.dirname(fileURLToPath(import.meta.url))

// One id per build: stamped into data-file URLs (?v=...) so each deploy busts the
// CDN/browser cache for public/*.json, and names the service worker's saved copy.
const BUILD_ID = Date.now().toString(36)

// public/*.json files the app never requests — not worth keeping on every phone.
const OFFLINE_SKIP = new Set(['rawdata.json', 'dup_cable_no.json'])

// Writes dist/sw.js from pwa/sw.js with the list of files to keep on the device:
// the built app, the icons/manifest, and every data JSON at the URL the app asks for.
// public/files (document downloads, ~36 MB) is left out; those are saved when opened.
function offlineServiceWorker() {
  return {
    name: 'offline-service-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const built = Object.keys(bundle).filter(f => !f.endsWith('.map')).map(f => `/${f}`)
      const pubDir = path.join(ROOT, 'public')
      const pub = fs.readdirSync(pubDir).filter(f => !f.startsWith('.') && fs.statSync(path.join(pubDir, f)).isFile())
      const statics = pub.filter(f => /\.(svg|png|ico|webmanifest)$/i.test(f)).map(f => `/${f}`)
      const data = pub.filter(f => f.endsWith('.json') && !OFFLINE_SKIP.has(f)).map(f => `/${f}?v=${BUILD_ID}`)
      const list = [...new Set(['/index.html', ...built, ...statics, ...data])]
      const source = fs.readFileSync(path.join(ROOT, 'pwa', 'sw.js'), 'utf8')
        .replace('__BUILD_ID__', JSON.stringify(BUILD_ID))
        .replace('__PRECACHE__', JSON.stringify(list, null, 2))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), offlineServiceWorker()],
  define: {
    __BUILD_ID__: JSON.stringify(BUILD_ID),
  },
})

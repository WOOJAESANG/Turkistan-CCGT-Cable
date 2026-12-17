import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

// Offline support: the service worker keeps the app and its data files on the device.
// Only the deployed build registers it; the dev server removes any worker left behind by
// testing a production build on the same address, so it never serves stale files.
if ('serviceWorker' in navigator) {
  if (import.meta.env.PROD) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then(reg => window.addEventListener('online', () => reg.update().catch(() => {})))
        .catch(err => console.warn('[sw] registration failed', err))
    })
  } else {
    navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister()))
  }
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

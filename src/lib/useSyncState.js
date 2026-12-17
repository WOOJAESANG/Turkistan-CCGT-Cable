import { useEffect, useState } from 'react'
import { getSyncState } from './dataStore'
import { locale } from './i18n'

// Connection / last-sync state from dataStore, re-rendered on every 'sync-state' event.
export function useSyncState() {
  const [s, setS] = useState(getSyncState)
  useEffect(() => {
    const h = () => setS(getSyncState())
    window.addEventListener('sync-state', h)
    return () => window.removeEventListener('sync-state', h)
  }, [])
  return s
}

// "14:30" for today, "16 Dec, 14:30" for an earlier day.
export function fmtSyncTime(iso) {
  if (!iso) return null
  const d = new Date(iso)
  const sameDay = d.toDateString() === new Date().toDateString()
  return d.toLocaleString(locale(), sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

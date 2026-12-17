import { useState, useEffect } from 'react'
import './App.css'
import { supabase } from './lib/supabase'
import { syncAll, hydrateFromDevice, clearOfflineData, getSyncState, markServerUnreachable, subscribeRealtime, unsubscribeRealtime, resetCaches, setCurrentEmail } from './lib/dataStore'
import { requestPersistentStorage } from './lib/offlineStore'
import OfflineBanner from './components/OfflineBanner'
import InstallHint from './components/InstallHint'
import Sidebar from './components/Sidebar'
import Dashboard from './components/Dashboard'
import MasterPlan from './components/MasterPlan'
import CableSchedule from './components/CableSchedule'
import CableMaterial from './components/CableMaterial'
import CableActuals from './components/CableActuals'
import DailyReport from './components/DailyReport'
import Settings from './components/Settings'
import Login from './components/Login'
import { useLang, t } from './lib/i18n'

// With no connection, an access token that has run out cannot be renewed, so Supabase
// reports "no session" even though the sign-in is still stored on the device (it only
// deletes it when the server actually rejects it). Use that stored sign-in so the
// dashboard opens offline; it is renewed the moment the connection is back.
function readStoredSession() {
  try {
    const raw = localStorage.getItem(supabase.auth.storageKey)
    const s = raw ? JSON.parse(raw) : null
    return s?.user && s?.refresh_token ? s : null
  } catch { return null }
}

function App() {
  const [page, setPage] = useState('dashboard')
  const [session, setSession] = useState(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  // Switching language remounts the pages so every label is re-read in the new language.
  const lang = useLang()

  // Auth state
  useEffect(() => {
    // An expired token is renewed before getSession answers, and with no connection Supabase
    // keeps retrying for ~30 s. Don't hold the app on "Loading…" that long: after a short
    // wait open with the stored sign-in; getSession's answer still replaces it when it comes.
    let settled = false
    const fallback = setTimeout(() => {
      const stored = readStoredSession()
      if (stored && !settled) { settled = true; markServerUnreachable(); setSession(stored); setAuthChecked(true) }
    }, 2500)
    supabase.auth.getSession().then(({ data }) => {
      clearTimeout(fallback)
      if (settled && !data.session) return
      settled = true
      setSession(data.session || readStoredSession())
      setAuthChecked(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'SIGNED_OUT') { clearOfflineData(); setSession(null); return }
      setSession(s || readStoredSession())
    })
    return () => sub.subscription.unsubscribe()
  }, [])

  // Show the device copy at once, then refresh from the server; reset on logout
  useEffect(() => {
    if (!session) { setCurrentEmail(null); resetCaches(); unsubscribeRealtime(); return }
    const email = session.user?.email
    setCurrentEmail(email)
    requestPersistentStorage()
    hydrateFromDevice(email).finally(() => syncAll())
    subscribeRealtime()
    return () => { /* keep subscription across page nav */ }
  }, [session])

  // Back online, or back to the app after a while: pull fresh data. Asking for the session
  // also renews an access token that expired while offline.
  useEffect(() => {
    if (!session) return
    const refresh = () => {
      supabase.auth.getSession().then(({ data }) => {
        if (data.session) setSession(prev => prev?.access_token === data.session.access_token ? prev : data.session)
      })
      syncAll()
    }
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      const { lastSync } = getSyncState()
      if (!lastSync || Date.now() - new Date(lastSync).getTime() > 2 * 60 * 1000) refresh()
    }
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [session])

  if (!authChecked) return <div className="boot-loading">{t('Loading…')}</div>
  if (!session) return <Login />

  return (
    <div className={`app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`}>
      <button
        type="button"
        className="mobile-hamburger"
        aria-label={t('Open menu')}
        onClick={() => setMobileOpen(true)}
      >
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="3" y1="12" x2="21" y2="12" />
          <line x1="3" y1="18" x2="21" y2="18" />
        </svg>
      </button>
      {mobileOpen && <div className="mobile-backdrop" onClick={() => setMobileOpen(false)} />}
      <Sidebar
        key={`sb-${lang}`}
        activePage={page}
        onNavigate={p => { setPage(p); setMobileOpen(false) }}
        session={session}
        mobileOpen={mobileOpen}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed(c => !c)}
      />
      <main className="main-content" key={`main-${lang}`}>
        <OfflineBanner />
        <InstallHint />
        {page === 'dashboard' && <Dashboard onNavigate={setPage} />}
        {page === 'masterplan' && <MasterPlan session={session} />}
        {page === 'schedule' && <CableSchedule />}
        {page === 'material' && <CableMaterial />}
        {page === 'actuals' && <CableActuals session={session} />}
        {page === 'daily' && <DailyReport session={session} />}
        {page === 'settings' && session?.user?.user_metadata?.role === 'admin' && <Settings session={session} />}
      </main>
    </div>
  )
}

export default App

import { useSyncState, fmtSyncTime } from '../lib/useSyncState'
import { t, locale } from '../lib/i18n'

// Full-width notice at the top of every page while the server can't be reached.
export default function OfflineBanner() {
  const { offline, lastSync } = useSyncState()
  if (!offline) return null
  const when = fmtSyncTime(lastSync)
  return (
    <div className="offline-banner" role="status">
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <line x1="2" y1="2" x2="22" y2="22" />
        <path d="M5.8 5.8A7 7 0 0 0 6.5 19H17a4.5 4.5 0 0 0 2.9-.9M21.4 15.5A4.5 4.5 0 0 0 17.5 10h-1.3A7 7 0 0 0 9 5.2" />
      </svg>
      <div>
        <strong>{t('Offline')}</strong>
        {' · '}
        {when
          ? t('Showing the data saved on this device (as of {w}).', { w: when })
          : t('No data has been saved on this device yet — connect once to download it.')}
        {' '}
        <span className="offline-banner-note">{t('Saving is turned off until the connection is back.')}</span>
      </div>
    </div>
  )
}

// One line in the sidebar footer: connection state and when the data was last refreshed.
export function SyncStatus() {
  const { offline, lastSync } = useSyncState()
  const when = fmtSyncTime(lastSync)
  return (
    <div className={`sync-status${offline ? ' is-offline' : ''}`} title={lastSync ? new Date(lastSync).toLocaleString(locale()) : ''}>
      <span className="sync-dot" aria-hidden="true" />
      {offline ? t('Offline') : t('Online')}
      {when && <span className="sync-when">· {t('Synced {w}', { w: when })}</span>}
    </div>
  )
}

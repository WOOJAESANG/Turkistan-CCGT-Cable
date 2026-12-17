import { useSyncState, fmtSyncTime } from '../lib/useSyncState'
import { dismissProblems } from '../lib/dataStore'
import { t, locale } from '../lib/i18n'

const FIELD_LABELS = {
  vendor: 'Vendor',
  pulledLength: 'Pulled Length',
  usedDrum: 'Used Drum',
  pulledBy: 'Pulled By',
  pullingDate: 'Pulling Date',
  termDateFrom: 'Termination Date (From)',
  termByFrom: 'Terminated By (From)',
  termDateTo: 'Termination Date (To)',
  termByTo: 'Terminated By (To)',
  lc: 'Line Check',
  act: 'ACT No.',
  pullManpower: 'Pulling Manpower',
  termManpower: 'Termination Manpower',
}

const OfflineIcon = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <line x1="2" y1="2" x2="22" y2="22" />
    <path d="M5.8 5.8A7 7 0 0 0 6.5 19H17a4.5 4.5 0 0 0 2.9-.9M21.4 15.5A4.5 4.5 0 0 0 17.5 10h-1.3A7 7 0 0 0 9 5.2" />
  </svg>
)

// "11BUA51-P001" or "2026-12-17 · Vendor" — the record a change belongs to.
const recordName = p => (p.table === 'daily_manpower' ? p.key.replace('|', ' · ') : p.key)
const shown = v => (v ? `“${v}”` : t('(blank)'))

function problemText(p) {
  const who = p.by || t('someone')
  if (p.kind === 'conflict') {
    return t('{f}: your {mine} was not applied — {who} changed it to {theirs} after your edit.', {
      f: t(FIELD_LABELS[p.field] || p.field), mine: shown(p.mine), who, theirs: shown(p.theirs),
    })
  }
  if (p.kind === 'deleteKept') return t('not deleted — {who} changed it after you deleted it.', { who })
  return `${t('Not saved')} — ${p.msg}`
}

// Notices at the top of every page: no connection, changes waiting to be sent, and changes
// the server did not take.
export default function OfflineBanner() {
  const { offline, lastSync, pending, problems } = useSyncState()
  const when = fmtSyncTime(lastSync)
  return (
    <>
      {offline && (
        <div className="offline-banner" role="status">
          <OfflineIcon />
          <div>
            <strong>{t('Offline')}</strong>
            {' · '}
            {when
              ? t('Showing the data saved on this device (as of {w}).', { w: when })
              : t('No data has been saved on this device yet — connect once to download it.')}
            {' '}
            <span className="offline-banner-note">
              {pending
                ? t('Changes waiting on this device: {n} — they will be sent when the connection is back.', { n: pending })
                : t('Work Log and Daily Report entries you save are kept on this device and sent when the connection is back.')}
            </span>
          </div>
        </div>
      )}
      {!offline && pending > 0 && (
        <div className="offline-banner is-sending" role="status">
          <span className="sync-spinner" aria-hidden="true" />
          <div>{t('Sending changes saved on this device ({n})…', { n: pending })}</div>
        </div>
      )}
      {problems?.length > 0 && (
        <div className="sync-problems" role="alert">
          <div className="sync-problems-head">
            <strong>{t('Saved changes not applied: {n}', { n: problems.length })}</strong>
            <button type="button" className="sync-problems-close" onClick={dismissProblems}>{t('OK')}</button>
          </div>
          <ul>
            {problems.slice(0, 20).map(p => (
              <li key={p.id}><b>{recordName(p)}</b> · {problemText(p)}</li>
            ))}
            {problems.length > 20 && <li>{t('…and {n} more', { n: problems.length - 20 })}</li>}
          </ul>
        </div>
      )}
    </>
  )
}

// One line in the sidebar footer: connection state, unsent changes and when the data was last refreshed.
export function SyncStatus() {
  const { offline, lastSync, pending } = useSyncState()
  const when = fmtSyncTime(lastSync)
  return (
    <div className={`sync-status${offline ? ' is-offline' : ''}`} title={lastSync ? new Date(lastSync).toLocaleString(locale()) : ''}>
      <span className="sync-dot" aria-hidden="true" />
      {offline ? t('Offline') : t('Online')}
      {pending > 0 && <span className="sync-pending">· {t('{n} unsent', { n: pending })}</span>}
      {when && <span className="sync-when">· {t('Synced {w}', { w: when })}</span>}
    </div>
  )
}

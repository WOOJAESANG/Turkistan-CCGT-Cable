import { useState } from 'react'
import { t } from '../lib/i18n'

const DISMISS_KEY = 'install-hint-dismissed'

// iPhone and iPad never offer an "Install" button for a web app — it has to be added from the
// Share menu by hand. Say how, until it is installed or the person closes this.
function needsIosHint() {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) // iPadOS reports as a Mac
  if (!ios) return false
  const installed = navigator.standalone === true || window.matchMedia?.('(display-mode: standalone)').matches
  if (installed) return false
  try { return localStorage.getItem(DISMISS_KEY) !== '1' } catch { return true }
}

const ShareIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-label={t('Share')} role="img" className="install-hint-share">
    <path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" />
    <path d="M7 11H5.5A1.5 1.5 0 0 0 4 12.5v7A1.5 1.5 0 0 0 5.5 21h13a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H17" />
  </svg>
)

export default function InstallHint() {
  const [show, setShow] = useState(needsIosHint)
  if (!show) return null
  const close = () => {
    try { localStorage.setItem(DISMISS_KEY, '1') } catch { /* storage blocked */ }
    setShow(false)
  }
  return (
    <div className="install-hint" role="note">
      <img src="/apple-touch-icon.png" alt="" width="36" height="36" />
      <div className="install-hint-text">
        <strong>{t('Install on this iPhone')}</strong>
        <span>
          {t('Tap')} <ShareIcon /> {t('Share, then “Add to Home Screen”. Open it from the Home Screen icon — it then also works without a connection.')}
        </span>
      </div>
      <button type="button" className="install-hint-close" onClick={close}>{t('Close')}</button>
    </div>
  )
}

import { useEffect, useRef, useState } from 'react'
import { t } from '../lib/i18n'

// Checkbox filter: tick any number of options; none ticked = everything.
// options: [{ value, label }]; value: array of ticked option values.
// countLabel(n) names the selection once more than two are ticked; `search` adds a
// type-to-narrow box for long lists; `align="right"` opens the panel leftwards.
export default function MultiPicker({ options, value, onChange, countLabel, search = false, align = 'left', className = '' }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false) }
    const esc = e => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc) }
  }, [open])
  useEffect(() => { if (!open) setQ('') }, [open])

  const toggle = v => onChange(value.includes(v) ? value.filter(x => x !== v) : [...value, v])
  const labelOf = v => options.find(o => o.value === v)?.label ?? v
  const label = value.length === 0 ? t('All')
    : value.length <= 2 ? value.map(labelOf).join(', ')
    : countLabel(value.length)
  const needle = q.trim().toLowerCase()
  const list = needle ? options.filter(o => String(o.label).toLowerCase().includes(needle)) : options

  return (
    <div className="ca-vp" ref={ref}>
      <button type="button" className={`ca-dr-input ca-vp-btn ${className}${value.length ? ' active' : ''}`}
        aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen(o => !o)}>
        <span className="ca-vp-label">{label}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {open && (
        <div className={`ca-vp-panel${align === 'right' ? ' right' : ''}`} role="listbox" aria-multiselectable="true">
          {search && (
            <input className="ca-vp-search" type="search" autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={t('Search')} />
          )}
          {!needle && (
            <label className="ca-vp-item ca-vp-all">
              <input type="checkbox" checked={value.length === 0} onChange={() => onChange([])} />
              {t('All')}
            </label>
          )}
          {list.map(o => (
            <label key={o.value} className="ca-vp-item">
              <input type="checkbox" checked={value.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.label}
            </label>
          ))}
          {list.length === 0 && <div className="ca-vp-empty">{t('No match')}</div>}
        </div>
      )}
    </div>
  )
}

import { useMemo, useState } from 'react'
import { t, getLang } from '../lib/i18n'
import { isLumpSum } from '../data/cableData'
import MultiPicker from './MultiPicker'

// Pulling, termination and line-check progress per system, for the cables that have a
// deadline: PR, EP-DCS and Early Power. ETC is left out so a large unstarted scope does
// not bury the systems that are actually being chased.
const SCOPE = ['PR', 'EP-DCS', 'Early Power']
const PRI_TONE = { PR: 'pr', 'EP-DCS': 'epdcs', 'Early Power': 'ep', ETC: 'etc' }
// The GT tab compares the four gas turbines, so it takes every priority: GT #12 / #21 / #22
// are ETC and would otherwise never show up here.
const GT_VIEW = 'GT'
const GT_ROWS = ['GT #11', 'GT #12', 'GT #21', 'GT #22']
const inView = (c, pri) => {
  if (isLumpSum(c)) return false
  if (pri === GT_VIEW) return GT_ROWS.includes(rowOf(c.sys).key)
  return SCOPE.includes(c.pri) && (pri === 'All' || c.pri === pri)
}

// I&C systems are written "ENGLISH NAME / РУССКОЕ НАЗВАНИЕ"; group on the English half so
// the same system typed twice (with and without the Russian part) is one row.
const splitName = s => {
  const [en, ...ru] = String(s || '').split(' / ')
  return { en: en.trim() || '(blank)', ru: ru.join(' / ').trim() }
}

// Each discipline's schedule names the same plant system its own way (GT PKG #11, GTG #11,
// GTG#11 FOR BLOCK#1, GTG#11 PACKAGE ...). The site asks "how much is left on GT #11", so
// those names roll up into one plant system; the originals stay one click away.
// First match wins: Hot Water, AIS and the switchgear come first because "HOT WATER #GT 11",
// "MARSHALLING KIOSKS ... FOR GTG11" and "0.4KV SWGR FOR GT/HRSG#1A" would otherwise be
// taken by GT #11 or HRSG. GCB / IPB are tracked as their own equipment (null = keep the
// schedule name as its own row), so they must also come before GT #11.
const GROUPS = [
  [/^HOT WATER/, 'Hot Water'],
  [/^AIS|MARSHALLING KIOSK/, 'AIS 500kV'],
  [/^10KV|DP 10KV/, '10kV SWGR'],
  [/^0\.4KV(?!.*WATER TREATMENT)|SWGR_LEB|TIE FEEDER|TR FEEDER/, '0.4kV SWGR / LEB Feeders'],
  [/^(GCB|IPB)\b/, null],
  [/GT PKG #11|GTG ?#11|GT#11|BLK #1 GTG #1 SYSTEM/, 'GT #11'],
  [/GT PKG #12|GTG ?#12|GT#12|BLK #1 GTG #2 SYSTEM/, 'GT #12'],
  [/GT PKG #21|GTG ?#21|GT#21|BLK #2 GTG #1 SYSTEM/, 'GT #21'],
  [/GT PKG #22|GTG ?#22|GT#22|BLK #2 GTG #2 SYSTEM/, 'GT #22'],
  [/HRSG|HSRG|DIVERTER/, 'HRSG'],
  [/^(COMMON |BLK #1 )?(DCS|SRS)\b/, 'DCS'],
  [/FGSS|FUEL GAS|GAS METERING|^METERING SYSTEM/, 'Fuel Gas (FGSS)'],
  [/CCW|CLOSED COOLING|FIN FAN|FFC/, 'CCW / Fin Fan Cooler'],
  [/AUX(ILIARY)? BOILER/, 'Aux Boiler'],
  [/BSDE?G|EMERGENCY DIESEL/, 'BSDG'],
  [/WATER TREATMENT|WTP|DEMI|POTABLE|RWA|SERVICE WTR/, 'Water Treatment'],
  [/DC UPS|DC & UPS/, 'DC / UPS'],
  [/^PRP|METERING CABINET/, 'Protection Relay / Metering'],
  [/^ELEC/, 'Electrical (I&C)'],
  [/^FMS/, 'FMS'],
]
const groupOf = en => GROUPS.find(([re]) => re.test(en.toUpperCase()))?.[1] || null
// the table row a cable belongs to: a plant-system group, else its own schedule name
const rowOf = sys => {
  const { en, ru } = splitName(sys)
  const group = groupOf(en)
  return { key: group || en.toUpperCase(), en: group || en, ru: group ? '' : ru, grouped: !!group, subEn: en, subRu: ru }
}

const CAT_ORDER = ['Power', 'Control', 'I&C', 'PKG']
const blank = () => ({ n: 0, len: 0, pn: 0, pl: 0, tc: 0, lc: 0 })
const finish = r => ({ ...r, left: r.len - r.pl, pct: r.len ? (r.pl / r.len) * 100 : 0 })

const num = n => Math.round(n).toLocaleString()
const pctOf = (a, b) => (b ? (a / b) * 100 : 0)
// Terminated / Line check cell: the percentage leads, the cable count sits small beside it
const share = (a, b) => (
  <td className="num sys-share"><b>{pctOf(a, b).toFixed(0)}%</b> <small>{num(a)}</small></td>
)

const COLS = [
  ['name', 'System'], ['n', 'Cables'], ['len', 'Design (m)'], ['pn', 'Pulled'],
  ['pl', 'Pulled (m)'], ['left', 'Remaining (m)'], ['pct', 'Pulling %'],
  ['tc', 'Terminated'], ['lc', 'Line check'],
]

export default function SystemProgressSection({ master, fieldData }) {
  const [pri, setPri] = useState('All')
  const [picked, setPicked] = useState([]) // ticked system rows; none = all
  const [sort, setSort] = useState({ key: 'len', desc: true })
  const [open, setOpen] = useState(() => new Set())

  const rows = useMemo(() => {
    if (!master) return []
    const by = new Map()
    for (const c of master) {
      if (!inView(c, pri)) continue
      const { key, en: rowEn, ru: rowRu, grouped, subEn: en, subRu: ru } = rowOf(c.sys)
      let r = by.get(key)
      if (!r) by.set(key, r = { key, en: rowEn, ru: rowRu, pris: {}, cats: {}, subs: new Map(), ...blank() })
      if (!grouped && !r.ru && ru) r.ru = ru
      const subKey = en.toUpperCase()
      let sub = r.subs.get(subKey)
      if (!sub) r.subs.set(subKey, sub = { key: subKey, en, ru, cats: new Set(), ...blank() })
      if (!sub.ru && ru) sub.ru = ru
      const design = Number(c.l) || 0
      const e = fieldData?.[c.n]
      r.pris[c.pri] = (r.pris[c.pri] || 0) + 1
      r.cats[c.g] = (r.cats[c.g] || 0) + 1
      sub.cats.add(c.g)
      for (const x of [r, sub]) {
        x.n++; x.len += design
        // completed = DESIGN length, the same basis as the KPI cards above
        if (e?.pullingDate) { x.pn++; x.pl += design }
        if (e?.termDateFrom && e?.termDateTo) x.tc++
        if (e?.lc === 'Done') x.lc++
      }
    }
    return [...by.values()].map(r => finish({
      ...r,
      subs: [...r.subs.values()].map(finish).sort((a, b) => b.len - a.len),
    }))
  }, [master, fieldData, pri])

  const ru = getLang() === 'ru'
  const label = r => (ru && r.ru) || r.en

  // every system row in the PR / EP-DCS / Early Power scope, whatever priority chip is on,
  // so a ticked system stays in the list when the chip changes (the GT view lists its four)
  const gtView = pri === GT_VIEW
  const pickScope = gtView ? GT_VIEW : 'All'
  const sysOptions = useMemo(() => {
    if (!master) return []
    const m = new Map()
    for (const c of master) {
      if (!inView(c, pickScope)) continue
      const r = rowOf(c.sys)
      const o = m.get(r.key)
      if (!o) m.set(r.key, { value: r.key, en: r.en, ru: r.ru })
      else if (!r.grouped && !o.ru && r.ru) o.ru = r.ru
    }
    return [...m.values()]
      .map(o => ({ value: o.value, label: (ru && o.ru) || o.en }))
      .sort((a, b) => a.label.localeCompare(b.label))
  }, [master, ru, pickScope])

  const shown = useMemo(() => {
    const list = picked.length ? rows.filter(r => picked.includes(r.key)) : rows
    const { key, desc } = sort
    // Terminated / Line check show a percentage first, so they sort by it too
    const val = r => (key === 'name' ? label(r).toLowerCase()
      : key === 'tc' || key === 'lc' ? pctOf(r[key], r.n) : r[key])
    return [...list].sort((a, b) => {
      const x = val(a), y = val(b)
      const d = x < y ? -1 : x > y ? 1 : 0
      return desc ? -d : d
    })
  }, [rows, picked, sort, ru]) // eslint-disable-line react-hooks/exhaustive-deps

  const tot = shown.reduce((a, r) => {
    a.n += r.n; a.len += r.len; a.pn += r.pn; a.pl += r.pl; a.tc += r.tc; a.lc += r.lc
    return a
  }, { n: 0, len: 0, pn: 0, pl: 0, tc: 0, lc: 0 })
  const done = shown.filter(r => r.pn === r.n).length

  if (!master) return null

  // ticked systems belong to one tab or the other, so switching tabs clears them
  const openTab = gt => {
    if (gt === gtView) return
    setPicked([])
    setPri(gt ? GT_VIEW : 'All')
    // the four units read in order (#11, #12, #21, #22); the EP list leads with the largest scope
    setSort(gt ? { key: 'name', desc: false } : { key: 'len', desc: true })
  }

  const toggle = key => setOpen(s => {
    const next = new Set(s)
    if (next.has(key)) next.delete(key); else next.add(key)
    return next
  })
  const cells = r => (
    <>
      <td className="num">{num(r.n)}</td>
      <td className="num">{num(r.len)}</td>
      <td className="num">{num(r.pn)}</td>
      <td className="num">{num(r.pl)}</td>
      <td className="num">{num(r.left)}</td>
      <td className="num"><div className="sys-pct"><Bar p={r.pct} /><span>{r.pct.toFixed(0)}%</span></div></td>
      {share(r.tc, r.n)}
      {share(r.lc, r.n)}
    </>
  )

  const onSort = key => setSort(s => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }))
  const Bar = ({ p }) => (
    <div className="sys-bar"><span style={{ width: `${Math.min(100, p)}%` }} className={p >= 100 ? 'full' : ''} /></div>
  )

  return (
    <section className="sys-prog">
      <div className="sys-tabs" role="tablist">
        {[[false, 'EP'], [true, 'GTG']].map(([gt, l]) => (
          <button key={l} type="button" role="tab" aria-selected={gt === gtView}
            className={`sys-tab${gt === gtView ? ' on' : ''}`} onClick={() => openTab(gt)}>{l}</button>
        ))}
      </div>

      <div className="sys-head">
        <div>
          <h3>{t('Progress by System')}</h3>
          <p>{gtView
            ? t('GT #11 / #12 / #21 / #22 cables of all priorities · completed = design length of cables with a pulling date')
            : t('PR + EP-DCS + Early Power cables · completed = design length of cables with a pulling date')}</p>
        </div>
        <div className="sys-tools">
          {!gtView && (
            <div className="sys-chips" role="group" aria-label={t('Priority')}>
              {['All', ...SCOPE].map(k => (
                <button key={k} type="button" className={`sys-chip${pri === k ? ' on' : ''}`} onClick={() => setPri(k)}>
                  {k === 'All' ? t('All') : k}
                </button>
              ))}
            </div>
          )}
          <div className="sys-pick">
            <span className="ca-dr-label">{t('System')}</span>
            <MultiPicker options={sysOptions} value={picked} onChange={setPicked} search align="right"
              className="sys-pick-btn" countLabel={n => t('{n} systems', { n })} />
            {picked.length > 0 && (
              <button type="button" className="ca-dr-clear" title={t('Clear system filter')} onClick={() => setPicked([])}>✕</button>
            )}
          </div>
        </div>
      </div>

      <div className="sys-kpis">
        <div><span>{t('Systems')}</span><b>{shown.length}</b><small>{t('{n} fully pulled', { n: done })}</small></div>
        <div><span>{t('Cables')}</span><b>{num(tot.n)}</b><small>{num(tot.pn)} {t('pulled')}</small></div>
        <div><span>{t('Pulled (m)')}</span><b>{pctOf(tot.pl, tot.len).toFixed(1)}%</b><small>{num(tot.pl)} / {num(tot.len)} m</small></div>
        <div><span>{t('Terminated')}</span><b>{pctOf(tot.tc, tot.n).toFixed(1)}%</b><small>{num(tot.tc)} / {num(tot.n)}</small></div>
        <div><span>{t('Line check')}</span><b>{pctOf(tot.lc, tot.n).toFixed(1)}%</b><small>{num(tot.lc)} / {num(tot.n)}</small></div>
      </div>

      <div className="sys-table-wrap">
        <table className="sys-table">
          <thead>
            <tr>
              {COLS.map(([k, l]) => (
                <th key={k} className={k === 'name' ? '' : 'num'} onClick={() => onSort(k)} aria-sort={sort.key === k ? (sort.desc ? 'descending' : 'ascending') : 'none'}>
                  {t(l)}{sort.key === k ? (sort.desc ? ' ▾' : ' ▴') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(r => {
              const many = r.subs.length > 1
              const isOpen = open.has(r.key)
              const cats = CAT_ORDER.filter(g => r.cats[g])
              return [
                <tr key={r.key}>
                  <td className="sys-name">
                    {many ? (
                      <button type="button" className="sys-toggle" aria-expanded={isOpen} onClick={() => toggle(r.key)}
                        title={t('Show the {n} schedule system names', { n: r.subs.length })}>
                        <span className="sys-caret">{isOpen ? '▾' : '▸'}</span>{label(r)}
                        <span className="sys-subcount">{r.subs.length}</span>
                      </button>
                    ) : (
                      <span title={r.ru ? `${r.en} / ${r.ru}` : r.en}>{label(r)}</span>
                    )}
                    <span className="sys-tags">
                      {[...SCOPE, 'ETC'].filter(p => r.pris[p]).map(p => (
                        <i key={p} className={`sys-pri sys-pri-${PRI_TONE[p]}`}>{p}{Object.keys(r.pris).length > 1 ? ` ${r.pris[p]}` : ''}</i>
                      ))}
                      <em>{cats.map(g => (cats.length > 1 ? `${t(g)} ${r.cats[g]}` : t(g))).join(' · ')}</em>
                    </span>
                  </td>
                  {cells(r)}
                </tr>,
                ...(isOpen ? r.subs.map(s => (
                  <tr key={`${r.key}|${s.key}`} className="sys-sub">
                    <td className="sys-name">
                      <span title={s.ru ? `${s.en} / ${s.ru}` : s.en}>{label(s)}</span>
                      <span className="sys-tags"><em>{CAT_ORDER.filter(g => s.cats.has(g)).map(g => t(g)).join(' · ')}</em></span>
                    </td>
                    {cells(s)}
                  </tr>
                )) : []),
              ]
            })}
          </tbody>
          <tfoot>
            <tr>
              <td>{t('Total')}</td>
              <td className="num">{num(tot.n)}</td>
              <td className="num">{num(tot.len)}</td>
              <td className="num">{num(tot.pn)}</td>
              <td className="num">{num(tot.pl)}</td>
              <td className="num">{num(tot.len - tot.pl)}</td>
              <td className="num"><div className="sys-pct"><Bar p={pctOf(tot.pl, tot.len)} /><span>{pctOf(tot.pl, tot.len).toFixed(1)}%</span></div></td>
              {share(tot.tc, tot.n)}
              {share(tot.lc, tot.n)}
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  )
}

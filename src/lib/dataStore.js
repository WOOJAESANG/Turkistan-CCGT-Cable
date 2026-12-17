// Data store: Supabase-backed, in-memory cache, sync read API for components.
// Preserves the existing localStorage-style contract:
//   loadFieldData() / loadDaily() are SYNCHRONOUS reads from the cache,
//   writes are async (upsert/delete) + optimistic cache update + event dispatch.
// Realtime channels keep every browser in sync with other users' edits.

import { supabase } from './supabase'
import { offlineGet, offlineSet, offlineClear } from './offlineStore'
import { t } from './i18n'

// =========================================================
// Offline support
// Every table read from the server is also saved on the device. When the app opens it
// shows that saved copy straight away, then replaces it with fresh server data as soon as
// the server answers — so with no connection the last downloaded data is still on screen.
// =========================================================
const TABLES = ['cable_actuals', 'daily_manpower', 'vendors', 'milestone_targets']

let syncState = {
  reachable: true,   // did the last server read succeed
  lastSync: null,    // ISO time of the last successful read of cable_actuals
  fromDevice: false, // the data on screen is the saved copy, not yet refreshed from the server
}
// Changes saved on this device and not yet on the server, and changes the server did not
// take (someone else's later edit won, or it was refused). See "outbox" further down.
let outbox = []
let problems = []
let outboxUser = null
export function getSyncState() {
  const online = typeof navigator === 'undefined' || navigator.onLine !== false
  return { ...syncState, offline: !online || !syncState.reachable, pending: outbox.length, problems }
}
function setSync(patch) {
  syncState = { ...syncState, ...patch }
  window.dispatchEvent(new CustomEvent('sync-state'))
}
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => window.dispatchEvent(new CustomEvent('sync-state')))
  window.addEventListener('offline', () => window.dispatchEvent(new CustomEvent('sync-state')))
}

// Work-log and manpower entries can be saved offline (see "outbox" below). Everything else
// (import, vendors, milestone targets) needs the server, so offline it is refused up front.
export const OFFLINE_SAVE_MSG = 'Offline — saving is not available. Connect to the internet and try again.'
export class OfflineError extends Error {
  constructor() { super(t(OFFLINE_SAVE_MSG)); this.name = 'OfflineError' }
}
export function markServerUnreachable() {
  setSync({ reachable: false })
}
export function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}
function assertOnline() {
  if (isOffline()) throw new OfflineError()
}

const persistTimers = {}
function snapshotOf(table) {
  if (table === 'cable_actuals') return cableCache
  if (table === 'daily_manpower') return dailyCache
  if (table === 'vendors') return vendorCache
  return targetCache
}
// Edits and realtime changes arrive one row at a time; write the table back shortly after.
function persistSoon(table) {
  clearTimeout(persistTimers[table])
  persistTimers[table] = setTimeout(() => offlineSet(table, snapshotOf(table)), 800)
}
function persistNow(table) {
  clearTimeout(persistTimers[table])
  return offlineSet(table, snapshotOf(table))
}

// Fill the caches from the device copy — only for this user, and only where the server
// has not already answered.
export async function hydrateFromDevice(email) {
  // Unsent changes belong to the person who made them; a different sign-in drops them.
  // Loaded once per user — a token renewal re-runs this, and must not overwrite the list
  // in memory with an older copy.
  if (email && outboxUser !== email) {
    const ob = await offlineGet('outbox')
    outboxUser = email
    if (ob && ob.user === email) { outbox = ob.items || []; problems = ob.problems || [] }
    else { outbox = []; problems = []; if (ob) await offlineSet('outbox', null) }
    window.dispatchEvent(new CustomEvent('sync-state'))
  }
  const meta = await offlineGet('meta')
  if (!meta) return false
  if (!email || meta.user !== email) { await clearOfflineData(); return false }
  const [ca, dm, v, mt] = await Promise.all(TABLES.map(offlineGet))
  if (ca && !cableLoaded) {
    cableCache = ca; cableLoaded = true
    window.dispatchEvent(new CustomEvent('cable-field-update', { detail: { source: 'device' } }))
  }
  if (dm && !dailyLoaded) {
    dailyCache = dm; dailyLoaded = true
    window.dispatchEvent(new CustomEvent('cable-daily-update', { detail: { source: 'device' } }))
  }
  if (v && !vendorLoaded) {
    vendorCache = v; vendorLoaded = true
    window.dispatchEvent(new CustomEvent('vendors-update'))
  }
  if (mt && !targetLoaded) {
    targetCache = mt; targetLoaded = true
    window.dispatchEvent(new CustomEvent('milestone-targets-update'))
  }
  if (!syncState.lastSync) setSync({ lastSync: meta.lastSync || null, fromDevice: true })
  return true
}

// Sign-out removes the device copy so the next person on this phone sees nothing.
// Unsent changes are only dropped when the person signs out themselves (after a warning);
// when the server ends the sign-in on its own they are kept, and go out at the next sign-in.
let signingOut = false
export async function clearOfflineData() {
  for (const k of Object.keys(persistTimers)) clearTimeout(persistTimers[k])
  if (signingOut) { outbox = []; problems = []; outboxUser = null }
  await offlineClear(signingOut ? [] : ['outbox'])
  signingOut = false
  setSync({ lastSync: null, fromDevice: false, reachable: true })
}

// Supabase signs out through the server, so with no connection it returns an error and
// keeps the session. Then remove the stored sign-in and the device copy directly.
export async function signOut() {
  if (outbox.length && !window.confirm(t('Changes saved on this device and not sent yet: {n}. Signing out deletes them. Sign out anyway?', { n: outbox.length }))) return
  signingOut = true
  const { error } = await supabase.auth.signOut()
  if (!error) return
  console.warn('[signOut] server unreachable, signing out on this device only', error)
  try { localStorage.removeItem(supabase.auth.storageKey) } catch { /* storage blocked */ }
  await clearOfflineData()
  window.location.reload()
}

let syncing = null
export function syncAll() {
  if (!syncing) {
    // On a connection that is up but not getting through (site Wi-Fi with no internet),
    // requests hang instead of failing. Say "offline" if the server hasn't answered in a while;
    // a successful read switches it back.
    const slow = setTimeout(() => setSync({ reachable: false }), 12000)
    syncing = (async () => {
      // A token that expired offline is renewed only once the server answers (and Supabase
      // waits a minute after a failed renewal before trying again). Reading before that
      // would run as an anonymous user, get back nothing, and wipe the device copy — so
      // wait; the renewal fires TOKEN_REFRESHED, which starts another sync.
      const { data } = await supabase.auth.getSession()
      if (!data.session) { setSync({ reachable: false }); return }
      // Send what was saved on the device first, so the fresh read already includes it.
      await flushOutbox()
      await Promise.all([fetchAllFieldData(), fetchAllDaily(), fetchAllVendors(), fetchAllMilestoneTargets()])
    })().finally(() => { clearTimeout(slow); syncing = null })
  }
  return syncing
}

function currentEmail() {
  const s = supabase.auth.getSession
  // sync accessor via session cached on client
  return supabase.auth._acqCache?.session?.user?.email
    || (typeof window !== 'undefined' && window.__supabaseUserEmail)
    || null
}
export function setCurrentEmail(email) {
  if (typeof window !== 'undefined') window.__supabaseUserEmail = email || null
}

// =========================================================
// cable_actuals
// =========================================================
let cableCache = {}
let cableLoaded = false

function rowToEntry(r) {
  return {
    vendor: (r.vendor || '').trim(),
    pulledLength: r.pulled_length || '',
    usedDrum: r.used_drum || '',
    pulledBy: r.pulled_by || '',
    pullingDate: r.pulling_date || '',
    termDateFrom: r.term_date_from || '',
    termByFrom: r.term_by_from || '',
    termDateTo: r.term_date_to || '',
    termByTo: r.term_by_to || '',
    lc: r.lc || 'Pending',
    act: r.act || '',
    updatedAt: r.updated_at || null,
    updatedBy: r.updated_by || null,
  }
}

function entryToRow(cableNo, e) {
  const dn = v => { const s = v != null ? String(v).trim() : ''; return s || null }
  const tn = v => { const s = v != null ? String(v).trim() : ''; return s || null }
  return {
    cable_no: cableNo,
    vendor: tn(e.vendor),
    pulled_length: tn(e.pulledLength),
    used_drum: tn(e.usedDrum),
    pulled_by: tn(e.pulledBy),
    pulling_date: dn(e.pullingDate),
    term_date_from: dn(e.termDateFrom),
    term_by_from: tn(e.termByFrom),
    term_date_to: dn(e.termDateTo),
    term_by_to: tn(e.termByTo),
    lc: e.lc || 'Pending',
    act: tn(e.act),
    updated_by: currentEmail(),
  }
}

export function loadFieldData() {
  return cableCache
}
export function isFieldDataLoaded() {
  return cableLoaded
}

// PostgREST caps a select at 1000 rows, so a plain select('*') silently returns only the
// first page once a table passes that — the rest of the table reads as if it were empty.
// Every full-table read has to page through explicitly.
export async function fetchAllRows(table, orderBy) {
  const PAGE = 1000
  const out = []
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from(table).select('*').range(from, from + PAGE - 1)
    if (orderBy) q = q.order(orderBy)
    const { data, error } = await q
    if (error) { console.error(`[fetchAllRows] ${table}`, error); return { data: null, error } }
    out.push(...(data || []))
    if (!data || data.length < PAGE) break
  }
  return { data: out, error: null }
}

export async function fetchAllFieldData() {
  const { data, error } = await fetchAllRows('cable_actuals', 'cable_no')
  if (error) { console.error('[fetchAllFieldData]', error); setSync({ reachable: false }); return }
  const next = {}
  for (const r of data || []) next[r.cable_no] = rowToEntry(r)
  cableCache = next
  applyPendingAll('cable_actuals')
  cableLoaded = true
  window.dispatchEvent(new CustomEvent('cable-field-update', { detail: { source: 'fetch' } }))
  const now = new Date().toISOString()
  setSync({ reachable: true, lastSync: now, fromDevice: false })
  const user = currentEmail()
  if (user) { await persistNow('cable_actuals'); await offlineSet('meta', { user, lastSync: now }) }
}

// Resolves 'sent' once the server has it, or 'queued' when it is kept on the device to send
// later; rejects if the server refused it (the screen then shows the server's value again).
export function updateFieldEntry(cno, patch) {
  return queueChange('cable_actuals', cno, patch)
}

// Bulk import path. Writing 500 rows as 500 separate requests trips Supabase's rate limit
// partway through — the failures are the connection being refused, not the data — so rows
// go up in chunks, each retried as a unit.
//
// Column each import field writes to; a field the file omits is left at whatever the
// server currently holds.
const IMPORT_COLUMNS = {
  vendor: 'vendor', pulledLength: 'pulled_length', usedDrum: 'used_drum',
  pulledBy: 'pulled_by', pullingDate: 'pulling_date', termDateFrom: 'term_date_from',
  termByFrom: 'term_by_from', termDateTo: 'term_date_to', termByTo: 'term_by_to',
  lc: 'lc', act: 'act',
}

export async function bulkUpsertFieldEntries(items, onProgress) {
  const CHUNK = 100
  assertOnline()

  // Re-read first, so the local view of these cables matches the server before we touch
  // them and the caller's verification compares against reality.
  await fetchAllFieldData()

  // An upsert replaces the whole row, so a column the file omits would come back as its
  // default — that is what blanked entries made from another tab. Each row is therefore
  // built from the values just fetched, with only the file's own fields laid over the top,
  // and still goes up in batches (per-row PATCHes would hit the rate limit again).
  const rows = items.map(({ cno, patch }) => {
    const server = cableCache[cno] || {}
    const row = { ...entryToRow(cno, server), updated_by: currentEmail() }
    for (const [field, column] of Object.entries(IMPORT_COLUMNS)) {
      if (!(field in patch)) continue
      const s = patch[field] != null ? String(patch[field]).trim() : ''
      row[column] = s || null
    }
    return row
  })
  // Only reflect the file locally once the request for it has gone out successfully.
  const applyToCache = slice => {
    for (const r of slice) {
      const item = items.find(x => x.cno === r.cable_no)
      if (item) cableCache = { ...cableCache, [r.cable_no]: { ...(cableCache[r.cable_no] || {}), ...item.patch } }
    }
  }

  const failed = []
  for (let i = 0; i < rows.length; i += CHUNK) {
    const slice = rows.slice(i, i + CHUNK)
    let ok = false
    for (let attempt = 1; attempt <= 4 && !ok; attempt++) {
      const { error } = await supabase.from('cable_actuals').upsert(slice)
      if (!error) { ok = true; break }
      console.error(`[bulkUpsert] chunk ${i / CHUNK + 1} attempt ${attempt}`, error)
      if (attempt < 4) await new Promise(r => setTimeout(r, 600 * attempt))
    }
    if (ok) applyToCache(slice)
    else failed.push(...slice.map(r => r.cable_no))
    onProgress?.(Math.min(i + CHUNK, rows.length), rows.length)
  }
  window.dispatchEvent(new CustomEvent('cable-field-update', { detail: { source: 'bulk' } }))
  persistSoon('cable_actuals')
  return failed
}

export function deleteFieldEntry(cno) {
  return queueDelete('cable_actuals', cno)
}

// =========================================================
// daily_manpower (date × vendor)
// =========================================================
let dailyCache = {}
let dailyLoaded = false

function dailyRowToEntry(r) {
  return {
    date: r.work_date,
    vendor: r.vendor,
    pullManpower: r.pull_manpower || '',
    termManpower: r.term_manpower || '',
    updatedAt: r.updated_at || null,
    updatedBy: r.updated_by || null,
    _id: r.id,
  }
}

export function loadDaily() {
  return dailyCache
}
export function isDailyLoaded() {
  return dailyLoaded
}

export async function fetchAllDaily() {
  const { data, error } = await fetchAllRows('daily_manpower', 'work_date')
  if (error) { console.error('[fetchAllDaily]', error); return }
  const next = {}
  for (const r of data || []) next[`${r.work_date}|${r.vendor}`] = dailyRowToEntry(r)
  dailyCache = next
  applyPendingAll('daily_manpower')
  dailyLoaded = true
  window.dispatchEvent(new CustomEvent('cable-daily-update', { detail: { source: 'fetch' } }))
  if (currentEmail()) await persistNow('daily_manpower')
}

export function saveDailyEntry(date, vendor, patch) {
  return queueChange('daily_manpower', `${date}|${vendor}`, patch)
}

export function deleteDailyEntry(key) {
  return queueDelete('daily_manpower', key)
}

// =========================================================
// Outbox — saving with or without a connection
// Every work-log and manpower edit is first kept on the device as the list of fields that
// changed, then sent. With no connection it waits, and goes out as soon as the server answers
// again. Each field is checked against the server before it is written: when someone else
// changed that same field after this edit was made, their value stays and the clash is listed
// for the person to see. Different fields of the same cable never clash.
// =========================================================
const norm = v => (v == null ? '' : String(v).trim())
const splitDailyKey = key => { const i = key.indexOf('|'); return [key.slice(0, i), key.slice(i + 1)] }
const REQUEST_TIMEOUT_MS = 15000

const SPECS = {
  cable_actuals: {
    fields: IMPORT_COLUMNS,
    get: () => cableCache,
    set: c => { cableCache = c },
    event: 'cable-field-update',
    detail: key => ({ cno: key }),
    where: (q, key) => q.eq('cable_no', key),
    toEntry: rowToEntry,
    blank: () => ({}),
    newRow: (key, e) => entryToRow(key, e),
  },
  daily_manpower: {
    fields: { pullManpower: 'pull_manpower', termManpower: 'term_manpower' },
    get: () => dailyCache,
    set: c => { dailyCache = c },
    event: 'cable-daily-update',
    detail: key => ({ key }),
    where: (q, key) => { const [d, v] = splitDailyKey(key); return q.eq('work_date', d).eq('vendor', v) },
    toEntry: dailyRowToEntry,
    blank: key => { const [date, vendor] = splitDailyKey(key); return { date, vendor, pullManpower: '', termManpower: '' } },
    newRow: (key, e) => {
      const [d, v] = splitDailyKey(key)
      return { work_date: d, vendor: v, pull_manpower: norm(e.pullManpower) || null, term_manpower: norm(e.termManpower) || null, updated_by: currentEmail() }
    },
  },
}

let outboxSeq = 0
const newId = () => `${Date.now().toString(36)}-${(outboxSeq++).toString(36)}`
const findItem = (table, key) => outbox.find(o => o.table === table && o.key === key)

function saveOutbox() {
  offlineSet('outbox', { user: outboxUser, items: outbox, problems })
  window.dispatchEvent(new CustomEvent('sync-state'))
}

// What the screen shows for one record: the server's version with this device's unsent change on top.
function withPending(table, key, entry) {
  const item = findItem(table, key)
  if (!item) return entry
  if (item.op === 'delete') return undefined
  return { ...(entry || SPECS[table].blank(key)), ...item.patch }
}
function setEntry(table, key, entry) {
  const s = SPECS[table]
  const next = { ...s.get() }
  if (entry) next[key] = entry; else delete next[key]
  s.set(next)
  window.dispatchEvent(new CustomEvent(s.event, { detail: { ...s.detail(key), data: entry || null } }))
}
function applyPendingAll(table) {
  const s = SPECS[table]
  let next = null
  for (const o of outbox) {
    if (o.table !== table) continue
    next = next || { ...s.get() }
    const e = withPending(table, o.key, next[o.key])
    if (e) next[o.key] = e; else delete next[o.key]
  }
  if (next) s.set(next)
}
// A row from the server (realtime or a write's answer), with any unsent change kept on top.
function applyServerRow(table, key, row) {
  setEntry(table, key, withPending(table, key, row ? SPECS[table].toEntry(row) : undefined))
  persistSoon(table)
}

async function queueChange(table, key, patch) {
  const s = SPECS[table]
  const current = s.get()[key]
  const now = new Date().toISOString()
  const fields = Object.keys(patch).filter(f => f in s.fields)
  let item = findItem(table, key)
  let take
  if (item && item.op === 'delete') {
    // Deleted, then entered again before it was sent: write every field of the new entry.
    Object.assign(item, { op: 'patch', patch: {}, base: {}, fieldAt: {} })
    for (const f of fields) item.base[f] = norm(item.row?.[f])
    take = fields
  } else {
    // Only the fields this edit actually changes (plus ones already waiting to be sent).
    take = fields.filter(f => (item && f in item.patch) || norm(patch[f]) !== norm(current?.[f]))
    if (!take.length) return item ? settle(item) : 'sent'
    if (!item) {
      item = { id: newId(), table, key, op: 'patch', patch: {}, base: {}, fieldAt: {}, row: current ? { ...current } : null, at: now, rev: 0 }
      outbox.push(item)
    }
    // The value each field had before it was first changed here — to spot someone else's edit.
    for (const f of take) if (!(f in item.patch)) item.base[f] = norm(current?.[f])
  }
  for (const f of take) {
    item.patch[f] = patch[f]
    item.fieldAt[f] = now
  }
  item.at = now
  item.rev++
  setEntry(table, key, { ...(current || s.blank(key)), ...patch })
  persistSoon(table)
  saveOutbox()
  return settle(item)
}

async function queueDelete(table, key) {
  const current = SPECS[table].get()[key]
  if (!current) return 'sent'
  const now = new Date().toISOString()
  let item = findItem(table, key)
  if (item) Object.assign(item, { op: 'delete', patch: {}, base: {}, fieldAt: {}, at: now })
  else { item = { id: newId(), table, key, op: 'delete', patch: {}, base: {}, fieldAt: {}, row: { ...current }, at: now, rev: 0 }; outbox.push(item) }
  item.rev++
  setEntry(table, key, undefined)
  persistSoon(table)
  saveOutbox()
  return settle(item)
}

// Try to send now; tell the caller whether it reached the server or is waiting on the device.
async function settle(item) {
  if (!isOffline()) await flushOutbox()
  if (item.rejected) throw new Error(item.rejected)
  return outbox.includes(item) ? 'queued' : 'sent'
}

let flushing = null
let retryTimer = null
export function flushOutbox() {
  if (!flushing) flushing = runFlush().finally(() => { flushing = null })
  return flushing
}

async function runFlush() {
  if (!outbox.length || isOffline()) return
  const me = currentEmail()
  if (!me || me !== outboxUser) return
  const { data } = await supabase.auth.getSession()
  if (!data.session) return
  clearTimeout(retryTimer)
  const tried = new Map()   // item → the revision last sent, so later edits to it go out too
  for (;;) {
    const item = outbox.find(o => tried.get(o) !== o.rev)
    if (!item) break
    const rev = item.rev
    const sent = { op: item.op, patch: { ...item.patch } }
    tried.set(item, rev)
    let res
    try { res = await sendItem(item) } catch (err) { console.warn('[outbox] send failed', err); res = { retry: true } }
    if (res.retry) {
      setSync({ reachable: false })
      // A connection that is up but not getting through never fires "online" again; keep trying.
      retryTimer = setTimeout(() => syncAll(), 30000)
      break
    }
    setSync({ reachable: true })
    const at = new Date().toISOString()
    for (const c of res.conflicts || []) problems.push({ id: newId(), table: item.table, key: item.key, at, ...c })
    if (res.rejected) {
      item.rejected = res.rejected
      problems.push({ id: newId(), table: item.table, key: item.key, at, kind: 'rejected', msg: res.rejected })
    }
    if (item.rev === rev || res.rejected) {
      outbox = outbox.filter(o => o !== item)
    } else if (sent.op === 'patch' && item.op === 'patch') {
      // Edited again while this was on its way: what was just written is now the base.
      for (const f of Object.keys(sent.patch)) item.base[f] = norm(sent.patch[f])
      if (!item.row) item.row = { ...sent.patch }
    } else if (sent.op === 'delete') {
      item.row = null
    }
    if (res.serverRow !== undefined) applyServerRow(item.table, item.key, res.serverRow)
    saveOutbox()
  }
}

const isRetryable = r => r.status === 0 || r.status === 401 || r.status === 408 || r.status === 429 || r.status >= 500

async function sendItem(item, attempt = 0) {
  const s = SPECS[item.table]
  const me = currentEmail()
  const signal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  const read = await s.where(supabase.from(item.table).select('*'), item.key).abortSignal(signal()).maybeSingle()
  if (read.error) return isRetryable(read) ? { retry: true } : { rejected: read.error.message }
  const server = read.data
  const changedAt = row => Date.parse(row.updated_at || 0)

  if (item.op === 'delete') {
    if (!server) return { serverRow: null }
    // Someone changed it after it was deleted here (or, for a record made on this device,
    // someone else made it): keep theirs.
    const theirsLater = item.row ? changedAt(server) > Date.parse(item.at) : server.updated_by !== me
    if (theirsLater) return { serverRow: server, conflicts: [{ kind: 'deleteKept', by: server.updated_by, theirsAt: server.updated_at }] }
    const del = await s.where(supabase.from(item.table).delete(), item.key).abortSignal(signal())
    if (del.error) return isRetryable(del) ? { retry: true } : { rejected: del.error.message, serverRow: server }
    return { serverRow: null }
  }

  const theirs = server ? s.toEntry(server) : null
  const cols = {}
  const conflicts = []
  for (const [f, raw] of Object.entries(item.patch)) {
    const mine = norm(raw)
    const now = norm(theirs?.[f])
    if (mine === now) continue
    const base = item.base[f] ?? ''
    if (server && now !== base && changedAt(server) > Date.parse(item.fieldAt[f] || item.at)) {
      conflicts.push({ kind: 'conflict', field: f, mine, theirs: now, by: server.updated_by, theirsAt: server.updated_at })
      continue
    }
    cols[s.fields[f]] = mine || (f === 'lc' ? 'Pending' : null)
  }
  if (!Object.keys(cols).length) return { serverRow: server, conflicts }

  const res = server
    ? await s.where(supabase.from(item.table).update({ ...cols, updated_by: me }), item.key).select().abortSignal(signal())
    : await supabase.from(item.table).insert(s.newRow(item.key, { ...(item.row || {}), ...item.patch })).select().abortSignal(signal())
  if (res.error) {
    if (isRetryable(res)) return { retry: true }
    // Someone created the same record a moment ago: read it again and update it instead.
    if (res.error.code === '23505' && !attempt) return sendItem(item, 1)
    return { rejected: res.error.message, serverRow: server }
  }
  if (!res.data?.length) return { rejected: t('The server did not accept this change.'), serverRow: server }
  return { serverRow: res.data[0], conflicts }
}

export function dismissProblems() {
  problems = []
  saveOutbox()
}

// =========================================================
// Realtime subscriptions
// =========================================================
let channel = null

export function subscribeRealtime() {
  if (channel) return
  channel = supabase
    .channel('cable-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'cable_actuals' }, payload => {
      // Unsent changes made on this device stay on top of what arrives.
      if (payload.eventType === 'DELETE') {
        const cno = payload.old?.cable_no
        if (cno && cableCache[cno]) applyServerRow('cable_actuals', cno, null)
      } else if (payload.new) {
        applyServerRow('cable_actuals', payload.new.cable_no, payload.new)
      }
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'daily_manpower' }, payload => {
      // The delete event carries only the row id, so find the entry by it.
      if (payload.eventType === 'DELETE') {
        const r = payload.old
        const key = r && (r.work_date ? `${r.work_date}|${r.vendor}` : Object.keys(dailyCache).find(k => dailyCache[k]._id === r.id))
        if (key && dailyCache[key]) applyServerRow('daily_manpower', key, null)
      } else if (payload.new) {
        const r = payload.new
        applyServerRow('daily_manpower', `${r.work_date}|${r.vendor}`, r)
      }
    })
    .subscribe()
}

export function unsubscribeRealtime() {
  if (channel) { supabase.removeChannel(channel); channel = null }
}

export function resetCaches() {
  cableCache = {}; dailyCache = {}; cableLoaded = false; dailyLoaded = false
  vendorCache = []; vendorLoaded = false
  targetCache = {}; targetLoaded = false
}

// =========================================================
// milestone_targets (Cable Master Plan — editable target dates)
// Falls back to this browser's localStorage until the Supabase
// table exists, so the page works either way.
// =========================================================
let targetCache = {}
let targetLoaded = false
const TARGET_LS_KEY = 'milestone-targets'

function readTargetLS() {
  try { return JSON.parse(localStorage.getItem(TARGET_LS_KEY)) || {} } catch { return {} }
}
function writeTargetLS() {
  try { localStorage.setItem(TARGET_LS_KEY, JSON.stringify(targetCache)) } catch { /* ignore */ }
}

export function loadMilestoneTargets() { return targetCache }
export function isMilestoneTargetsLoaded() { return targetLoaded }

export async function fetchAllMilestoneTargets() {
  const { data, error } = await fetchAllRows('milestone_targets')
  if (error) {
    // Offline with a device copy already on screen: keep it.
    if (targetLoaded) return
    targetCache = readTargetLS()
  } else {
    const next = {}
    for (const r of data || []) next[r.milestone] = r.target_date
    targetCache = next
    if (currentEmail()) persistNow('milestone_targets')
  }
  targetLoaded = true
  window.dispatchEvent(new CustomEvent('milestone-targets-update'))
}

export async function saveMilestoneTarget(milestone, date) {
  assertOnline()
  targetCache = { ...targetCache, [milestone]: date }
  writeTargetLS()
  window.dispatchEvent(new CustomEvent('milestone-targets-update'))
  const { error } = await supabase.from('milestone_targets').upsert({
    milestone,
    target_date: date,
    updated_by: currentEmail(),
    updated_at: new Date().toISOString(),
  })
  if (error) console.error('[saveMilestoneTarget] saved locally only:', error.message)
  persistSoon('milestone_targets')
}

export async function resetMilestoneTarget(milestone) {
  assertOnline()
  const next = { ...targetCache }
  delete next[milestone]
  targetCache = next
  writeTargetLS()
  window.dispatchEvent(new CustomEvent('milestone-targets-update'))
  const { error } = await supabase.from('milestone_targets').delete().eq('milestone', milestone)
  if (error) console.error('[resetMilestoneTarget] removed locally only:', error.message)
  persistSoon('milestone_targets')
}

// =========================================================
// vendors (Settings → 업체 마스터)
// =========================================================
let vendorCache = []
let vendorLoaded = false

export function loadVendors() { return vendorCache }
export function isVendorsLoaded() { return vendorLoaded }
export function activeVendorNames() {
  return vendorCache.filter(v => v.active).map(v => v.name)
}

export async function fetchAllVendors() {
  const { data, error } = await fetchAllRows('vendors', 'name')
  if (error) { console.error('[fetchAllVendors]', error); return }
  vendorCache = data || []
  vendorLoaded = true
  window.dispatchEvent(new CustomEvent('vendors-update'))
  if (currentEmail()) persistNow('vendors')
}

export async function addVendor(name) {
  const clean = String(name || '').trim()
  if (!clean) throw new Error('업체명을 입력하세요')
  assertOnline()
  const { data, error } = await supabase.from('vendors').insert({ name: clean }).select().single()
  if (error) throw error
  vendorCache = [...vendorCache, data].sort((a, b) => a.name.localeCompare(b.name))
  window.dispatchEvent(new CustomEvent('vendors-update'))
  persistSoon('vendors')
  return data
}

export async function updateVendor(id, patch) {
  assertOnline()
  const { data, error } = await supabase.from('vendors').update(patch).eq('id', id).select().single()
  if (error) throw error
  vendorCache = vendorCache.map(v => v.id === id ? data : v)
  window.dispatchEvent(new CustomEvent('vendors-update'))
  persistSoon('vendors')
}

export async function deleteVendor(id) {
  assertOnline()
  const { error } = await supabase.from('vendors').delete().eq('id', id)
  if (error) throw error
  vendorCache = vendorCache.filter(v => v.id !== id)
  window.dispatchEvent(new CustomEvent('vendors-update'))
  persistSoon('vendors')
}

// =========================================================
// Activity log (recent edits across both tables)
// =========================================================
export async function fetchRecentActivity(limit = 30) {
  const [{ data: c }, { data: d }] = await Promise.all([
    supabase.from('cable_actuals')
      .select('cable_no, vendor, updated_at, updated_by')
      .order('updated_at', { ascending: false }).limit(limit),
    supabase.from('daily_manpower')
      .select('work_date, vendor, updated_at, updated_by')
      .order('updated_at', { ascending: false }).limit(limit),
  ])
  const rows = []
  for (const r of c || []) rows.push({ kind: 'cable', ref: r.cable_no, vendor: r.vendor, at: r.updated_at, by: r.updated_by })
  for (const r of d || []) rows.push({ kind: 'daily', ref: `${r.work_date} · ${r.vendor}`, vendor: r.vendor, at: r.updated_at, by: r.updated_by })
  rows.sort((a, b) => (b.at || '').localeCompare(a.at || ''))
  return rows.slice(0, limit)
}

// =========================================================
// Full snapshot fetch (Data Export)
// =========================================================
export async function fetchAllForExport() {
  const [ca, dm, v] = await Promise.all([
    fetchAllRows('cable_actuals', 'cable_no'),
    fetchAllRows('daily_manpower', 'work_date'),
    fetchAllRows('vendors', 'name'),
  ])
  return {
    cableActuals: ca.data || [],
    dailyManpower: dm.data || [],
    vendors: v.data || [],
  }
}

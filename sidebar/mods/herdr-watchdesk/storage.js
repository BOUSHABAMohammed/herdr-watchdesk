import { checking, notify, setShared, shared } from 'herdr'

export const STORE = 'herdr-watchdesk.v1'
// Dialogs run with props, so Herdr gives them a separate localStorage.
// The sidebar publishes what they need here.
export const MIRROR = 'herdr-watchdesk.dialogState'
// Herdr 0.1.21 rejects a stored value above 1 MiB. Stay well below it.
export const BUDGET = 768 * 1024
export function utf8Bytes(text) {
  let n = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c < 0x80) n += 1
    else if (c < 0x800) n += 2
    else if (c >= 0xd800 && c <= 0xdbff) { n += 4; i++ }
    else n += 3
  }
  return n
}

export const fits = (text, budget = BUDGET) => text.length <= budget / 3 ||
  (text.length <= budget && (!/[^\x00-\x7f]/.test(text) || utf8Bytes(text) <= budget))

// Evict derived data only, on a copy: the event log, then ended records without replies.
// Replies (with their scroll bookmarks), templates, roles, pins and hidden
// spaces are protected. Returns null when the protected data alone is over budget.
export function compact(data, budget = BUDGET) {
  const copy = { ...data, records: { ...data.records } }
  let text = JSON.stringify(copy)
  if (fits(text, budget)) return { text, copy, evicted: false }
  copy.journal = undefined
  text = JSON.stringify(copy)
  if (fits(text, budget)) return { text, copy, evicted: true }
  for (const [id, record] of Object.entries(copy.records)) {
    if (record.ended && !record.results?.length) delete copy.records[id]
  }
  text = JSON.stringify(copy)
  return fits(text, budget) ? { text, copy, evicted: true } : null
}

function warn(view, message) {
  if (view.storageError === message) return
  view.storageError = message
  if (message) notify({ title: 'Watchdesk · Preferences not saved', body: message, level: 'warning' })
}

// Apply an eviction to memory only after the smaller state was written.
function applyEviction(view, copy) {
  if (copy.journal === undefined && view.state.journal) view.state.journal = []
  for (const id of Object.keys(view.state.records || {})) {
    if (!copy.records[id]) delete view.state.records[id]
  }
}

const UNAVAILABLE = JSON.stringify({ unavailable: true })

// Close and history dialogs read this. Each publication carries a rising revision.
// view.mirrorRev is the last revision known to be readable, or -1 while publishing fails
// or the state is too large. The sidebar passes it to dialogs in their props, so a dialog
// never trusts an older mirror even when no marker could be written.
function publish(view, data) {
  // Terminals in a Watchdesk move are never offered for termination.
  const moving = Object.keys(data.pendingMoves || {})
  const body = JSON.stringify({ records: data.records, hiddenSpaces: data.hiddenSpaces, pins: data.pins,
    ...(moving.length ? { moving } : {}) })
  const content = fits(body) ? body : UNAVAILABLE
  if (view.mirrored === content) return
  const rev = Math.max((view.lastRev || 0) + 1, Date.now())
  const text = content === UNAVAILABLE ? UNAVAILABLE : '{"rev":' + rev + ',' + body.slice(1)
  try {
    setShared(MIRROR, text)
    view.mirrored = content
    view.lastRev = rev
    view.mirrorRev = content === UNAVAILABLE ? -1 : rev
  } catch {
    view.mirrored = null
    view.mirrorRev = -1
    try { setShared(MIRROR, UNAVAILABLE) } catch {}
  }
}

// The dialog's state is unknown unless the mirror is at least as new as the sidebar's
// last good revision when the dialog opened.
export function mirrorUnknown(state, mirrorRev) {
  if (state.unavailable || mirrorRev === -1) return true
  return typeof mirrorRev === 'number' && !(state.rev >= mirrorRev)
}

export function persist(view, data, budget = BUDGET) {
  if (checking()) return false
  const result = compact(data, budget)
  if (!result) {
    warn(view, 'Saved state is above the storage limit. Changes stay in memory until space is available.')
  } else if (view.saved === result.text) {
    // Reverting an oversized change can restore the last durable value.
    warn(view, null)
  } else {
    try {
      localStorage.setItem(STORE, result.text)
      view.saved = result.text
      if (result.evicted) applyEviction(view, result.copy)
      warn(view, null)
    } catch (error) {
      warn(view, 'Herdr refused to save Watchdesk state: ' + String(error?.message || error).slice(0, 160))
    }
  }
  publish(view, data)
  // True means an unchanged timer retry would do no work, NOT that the
  // data is durable. A deterministic size refusal keeps its warning and
  // the unavailable marker. I/O failures must always be retried.
  if (view.mirrored == null) return false
  return !result || (!result.evicted && !view.storageError && view.saved === result.text)
}

export function readStore(dialog) {
  if (checking()) return {}
  try {
    const raw = dialog ? shared(MIRROR) : localStorage.getItem(STORE)
    if (typeof raw === 'string') return JSON.parse(raw)
  } catch {}
  return dialog ? { unavailable: true } : {}
}

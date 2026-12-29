import { bookmark, latestOnly, recordSeenTurn } from './history.js'
import { spaceLocations } from './projects.js'

export const labels = {
  blocked: 'Needs you',
  failed: 'Failed',
  working: 'Working',
  done: 'Completed',
  idle: 'Idle',
  unknown: 'Unknown',
}
export const groups = Object.keys(labels)
export const attention = (s) => s === 'blocked' || s === 'failed'
/**
 * @typedef {{records: Record<string,object>, folds: Record<string,boolean>, pins: Record<string,boolean>,
 * hiddenSpaces: string[], page: string, last?: string, concentrate?: string, roles?: object,
 * muted?: object, snoozes?: object, filters?: string[], teams?: object[], journal?: object[], readAt?: number}} FocusState
 */
/** @returns {FocusState} */
export const emptyState = () => ({ records: {}, folds: {}, pins: {}, hiddenSpaces: [], page: 'Spaces' })

export function statusLabel(status, waitKind) {
  if (status === 'blocked' && (waitKind === 'question' || waitKind === 'action')) return 'Needs input'
  if (status === 'blocked' && waitKind === 'permission') return 'Needs approval'
  return labels[status] || labels.unknown
}

// AgentInfo.done is unread on this client. For helpers outside agents(),
// use the core's seen turn as in t3-inbox/tree.js. A saved review isn't a receipt.
function unlistedStatus(t, pane) {
  const status = t.status ?? pane?.status
  const seen = t.labels?.['herdr.seen']
  if (status === 'done' && t.turn > 0 && Number(seen) >= t.turn) return 'idle'
  return status
}

// Preserve Herdr's done -> idle on consultation even if the core still says done.
function liveState(t, agent, pane) {
  const status = agent?.status ?? unlistedStatus(t, pane)
  const since = agent?.since || t.status_ms
  if (status === 'done' && t.status === 'working' && agent?.since != null && t.status_ms > agent.since)
    return { status: t.status, since: t.status_ms }
  if (!agent || !t.status || status === t.status || (status !== 'blocked' && t.status !== 'blocked'))
    return { status, since }
  if (agent.since != null && t.status_ms != null && agent.since > t.status_ms)
    return { status, since }
  return { status: t.status, since: t.status_ms }
}

// As in t3-inbox/facts.js, a report can outlive the state it describes.
// Only a current block can identify a question or permission request.
function waitKind(t, status) {
  if (status !== 'blocked' || t.status !== 'blocked' || t.report?.state !== 'blocked') return
  const kind = t.report.kind
  if (kind === 'question' || kind === 'permission') return kind
}

function statusOf(t, status) {
  if (
    t.status === 'error' ||
    t.status === 'failed' ||
    (t.state === 'finished' && Number.isInteger(t.exit_code) && t.exit_code !== 0)
  )
    return 'failed'
  if (status === 'done' || (status === 'blocked' && t.state === 'finished')) return 'idle'
  return groups.includes(status) ? status : 'unknown'
}

function isAgent(t, agent, program) {
  if (agent || t.parent || program?.agent) return true
  if (program?.shell && !t.report?.app) return false
  return !!(t.report?.app || ['working', 'blocked', 'error', 'failed', 'idle', 'done'].includes(t.status))
}

function isCodex(t, pane, agent, program) {
  const app = t.report?.app || agent?.app || pane?.app || program?.key || program?.name
  return typeof app === 'string' && app.toLowerCase() === 'codex'
}

// Codex can queue input while background work continues. Its explicit title
// marker signals attention, but doesn't distinguish a question from approval.
// The CLI blinks between [ ! ] and [ . ]; both phases are the same request.
const actionTitle = title => /^\[ ?[!.] ?\] Action Required(?: \||$)/.test(title)

const liveTitle = (t, agent, pane) => t.title || agent?.title || pane?.title || ''

// refreshTitles checks for an action marker transition on the effective title.
// Keep pane titles (also used by tab previews), reports, receipts and other fields.
export function modelInput(data) {
  const withoutTitle = x => ({ ...x, title: undefined })
  return JSON.stringify([data.spaces, data.panes, data.agents.map(withoutTitle), data.terminals.map(withoutTitle), data.ready])
}

// The structural key includes addresses and array order. Bind the same last
// occurrence as collect(), including pane-only items with a synthetic raw.
export function titleSources(model, data) {
  const index = (list, key) => new Map(list.map((x, i) => [x[key], i]))
  const terminals = index(data.terminals, 'address'), agents = index(data.agents, 'address')
  const panes = index(data.panes, 'terminal')
  const sources = []
  for (const item of model.items.values()) {
    if (!item.raw) continue
    sources.push({ item, terminal: terminals.get(item.id), agent: agents.get(item.id), pane: panes.get(item.id) })
  }
  return sources
}

export function refreshTitles(cache, data) {
  for (const { item, terminal, agent, pane } of cache.sources) {
    const t = data.terminals[terminal] ?? item.raw
    item.raw = t
    const title = liveTitle(t, data.agents[agent], data.panes[pane])
    if (item.terminalTitle === title) continue
    if (actionTitle(item.terminalTitle) !== actionTitle(title)) return false
    item.terminalTitle = title
    item.title = String(t.report?.task || title)
    cache.model.labels.delete(item)
    const tab = cache.model.tabs.get(item.tab)
    if (tab?.preview?.terminal === item.id) cache.model.labels.delete(tab)
  }
  return true
}

function entry(t, pane, agent) {
  const program = t.program ?? pane?.program ?? agent?.program
  const customName = pane?.name || agent?.pane_name || t.name
  const name = customName || t.template || program?.name || agent?.app || t.address
  const terminalTitle = liveTitle(t, agent, pane)
  const title = t.report?.task || terminalTitle
  const { status: liveStatus, since } = liveState(t, agent, pane)
  const codex = isCodex(t, pane, agent, program)
  const action = codex && t.state === 'live' && liveStatus === 'working' && t.status === 'working' && actionTitle(terminalTitle)
  const status = action ? 'blocked' : statusOf(t, liveStatus)
  return {
    id: t.address,
    name,
    program,
    codexCwd: codex && pane && !t.address.includes('/') ? pane.cwd || t.cwd : undefined,
    title: String(title),
    customName,
    cwd: pane?.cwd || t.cwd,
    app: program?.name || agent?.app || t.report?.app || pane?.app,
    terminalTitle,
    liveStatus,
    parent: t.parent,
    tab: pane?.tab ?? agent?.tab,
    pane: pane?.pane,
    active: pane?.focused,
    agent: isAgent(t, agent, program),
    scroll: pane?.scroll,
    status,
    waitKind: action ? 'action' : waitKind(t, status),
    since: action ? undefined : since,
    ended: t.state === 'finished',
    raw: t,
    results: [],
    children: [],
  }
}

function locate(item, items, records, seen = new Set()) {
  if (item.tab || seen.has(item.id)) return item.tab
  seen.add(item.id)
  const parent = items.get(item.parent)
  if (parent) item.tab = locate(parent, items, records, seen)
  // A live helper can outlast its parent. Keep only an already observed
  // relationship, never infer ownership from names or the active project.
  const previous = records[item.id]
  const orphan = !parent && item.parent && previous?.parent === item.parent &&
    records[item.parent]?.tab === previous.tab
  if (!item.tab && (item.ended || orphan)) item.tab = previous?.tab
  return item.tab
}

function recordResult(item, record, now, readRows) {
  const t = item.raw
  const done = item.status === 'idle' && (t.status === 'done' || item.liveStatus === 'done')
  const finished = item.ended && t.exit_code === 0
  const stamp = t.turn || t.status_ms || item.since
  const fresh = done && (!record.done || (stamp && stamp !== record.stamp))
  if (fresh || (finished && !record.ended && !record.done && !record.reviewedTurn)) {
    const at = (done && item.since) || t.finished_ms || now
    record.results = latestOnly([{
      at,
      ...bookmark(item, readRows),
      codexCwd: item.codexCwd && (done && item.since ? item.codexCwd : null),
      title: item.title.slice(0, 180) || item.name,
      key: at + '-' + (t.turn ?? 0),
    }, ...record.results])
  }
  if (item.liveStatus === 'working') record.reviewedTurn = false
  if (done) record.reviewedTurn = true
  record.done = done
  record.stamp = stamp
}

function observe(item, records, now, readRows) {
  const { id, name, parent, tab, ended, status } = item
  const record = (records[id] ??= { results: [] })
  if (record.dismissed && ended) item.status = 'idle'
  recordResult(item, record, now, readRows)
  recordSeenTurn(item, record.results)
  item.newReply = !ended && item.status === 'idle' && item.liveStatus === 'done'
  item.since ||= status === record.status ? record.since : now
  Object.assign(record, { name, parent, tab, ended, status: item.status, since: item.since })
  item.results = record.results
}

function collect(data, records) {
  const panes = new Map(data.panes.filter((p) => p.terminal).map((p) => [p.terminal, p]))
  const agents = new Map(data.agents.map((a) => [a.address, a]))
  const raw = new Map(data.terminals.map((t) => [t.address, t]))
  for (const [address, pane] of panes) {
    if (!raw.has(address)) raw.set(address, { address, status: pane.status, program: pane.program })
  }
  const items = new Map()
  for (const [id, t] of raw) {
    if (t.state === 'finished' && !records[id] && !panes.has(id)) continue
    const item = entry(t, panes.get(id), agents.get(id))
    items.set(id, item)
  }
  for (const item of items.values()) locate(item, items, records)
  return items
}

function restore(records, items, tabs, ready, moving, live) {
  for (const [id, r] of Object.entries(records)) {
    // A live terminal without a place in a tab is detached: keep its replies untouched.
    if (!items.has(id) && live.has(id)) continue
    if (!tabs.has(r.tab)) {
      // A transfer detaches terminals for a moment. Keep their replies.
      if (ready && !moving?.tabs?.has(r.tab)) delete records[id]
      continue
    }
    if (items.has(id)) continue
    if (ready) r.ended = true
    if (!r.ended && !r.results.length) continue
    const status = r.ended && r.status !== 'blocked' ? r.status : 'unknown'
    items.set(id, { ...r, id, agent: true, children: [], status })
  }
}

export function tabLabel(tab) {
  return !tab.named && /^\d+$/.test(tab.name) ? 'Task ' + tab.name : tab.name
}

function attach(item, items, tabs) {
  const tab = tabs.get(item.tab)
  // Each terminal has one owning tab, even when also listed under a parent in another tab.
  if (item.newReply) tab.newReplies++
  const parent = items.get(item.parent)
  const visited = new Set([item.id])
  const path = [tab.space.name, tabLabel(tab)]
  let p = parent
  while (p && !visited.has(p.id)) {
    visited.add(p.id)
    path.push(p.name)
    p = items.get(p.parent)
  }
  item.crumb = [...path.slice(0, 2), ...path.slice(2).reverse()].join(' / ')
  if (parent && !p) parent.children.push(item)
  if (!parent || p || item.tab !== parent.tab) tab.children.push(item)
  if (item.ended && item.dismissed) item.status = 'idle'
  item.history = item.ended && !item.pane && !item.results.length && item.status !== 'failed'
}

function structure(spaces, panes) {
  const tabs = new Map()
  const location = spaceLocations(spaces, panes)
  const members = new Map()
  const previews = new Map()
  for (const pane of panes) {
    if (!members.has(pane.tab)) members.set(pane.tab, [])
    members.get(pane.tab).push(pane)
    if (pane.focused || !previews.has(pane.tab)) previews.set(pane.tab, pane)
  }
  const roots = spaces.map((s) => {
    const space = {
      id: s.id, name: s.name, kind: 'space', active: s.active,
      machine: s.machine, folder: s.folder, location: location(s), children: [],
    }
    for (const t of s.tabs) {
      const native = members.get(t.id) || []
      const tab = {
        members: native, lastTab: s.tabs.length === 1, incomplete: t.panes != null && t.panes !== native.length,
        id: t.id, kind: 'tab', active: s.active && t.active, name: t.name, named: t.named,
        preview: previews.get(t.id), space, children: [], newReplies: 0,
      }
      tabs.set(t.id, tab)
      space.children.push(tab)
    }
    return space
  })
  return { tabs, roots }
}

export function snapshot(data, state, now = Date.now()) {
  const { tabs, roots } = structure(data.spaces, data.panes)
  const items = collect(data, state.records)
  reconcile(items, tabs, state, data, now)
  for (const item of items.values()) attach(item, items, tabs)
  distinguishPeers(items)
  const agents = [...items.values()].filter((i) => i.agent && !i.history)
  // Row labels for this model, keyed by item. See describe().
  return { roots, tabs, items, agents, labels: new WeakMap() }
}

function reconcile(items, tabs, state, data, now) {
  for (const [id, item] of items) {
    if (!tabs.has(item.tab)) {
      items.delete(id)
      continue
    }
    if (item.agent) observe(item, state.records, now, data.terminalRows)
    else if (state.records[id]?.results.length) {
      item.agent = true
      item.results = state.records[id].results
      item.status = 'idle'
    } else delete state.records[id]
  }
  const live = new Set(data.terminals.filter(t => t.state === 'live').map(t => t.address))
  restore(state.records, items, tabs, data.ready, state.transferring, live)
}

function distinguishPeers(items) {
  const names = new Map()
  for (const item of items.values()) {
    const key = item.tab + '/' + item.name
    const other = names.get(key)
    if (other) {
      other.suffix = ' · ' + other.id
      item.suffix = ' · ' + item.id
    }
    names.set(key, item)
  }
}

// Keep one blocked group and count. Mixed reasons cannot share a specific label.
export function commonWaitKind(waiting) {
  const first = waiting[0]?.waitKind
  return first && waiting.every((i) => i.waitKind === first) ? first : undefined
}

export function totals(list, owner = undefined, visibleTabs = undefined) {
  /** @type {Record<string, number> & {waitKind?: string}} */
  const counts = { blocked: 0, failed: 0, working: 0, done: 0, idle: 0, unknown: 0 }
  const seen = new Set()
  const waiting = []
  function add(i, parent) {
    // Prefer the native task, but keep an alias's alert if its task is outside the tree.
    if (parent && !parent.kind && parent.tab !== i.tab && visibleTabs?.has(i.tab)) return
    if (seen.has(i.id)) return
    seen.add(i.id)
    if (i.agent && !i.history) {
      if (!i.ended && i.status === 'blocked') waiting.push(i)
      if (!i.ended || i.status === 'failed') counts[i.status]++
      if (i.newReply) counts.done++
    }
    for (const child of i.children) add(child, i)
  }
  for (const item of list) add(item, owner)
  if (waiting.length) counts.waitKind = commonWaitKind(waiting)
  return counts
}

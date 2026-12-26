import { showTasks } from './reviewStack.js'
import { agents, checking, exec, machines, openOverlay, panes, run, settings, spaces, terminals } from 'herdr'
import { hasUnseenBookmark, recordSeenTurn } from './history.js'
import { snapshot } from './model.js'
import { mirrorUnknown } from './storage.js'
import { shutdownPlan } from './shutdown.js'

const SAMPLE_MS = 30000
const PINNED = 'herdr.pinned'

export const machineOf = address => address.includes('/') ? address.slice(0, address.indexOf('/')) : null

// The running agent program. Another agent in the same terminal and process is a different target.
export const programId = t => JSON.stringify([t?.program?.key ?? t?.program?.name ?? null, t?.report?.app ?? null])

// As in model.js: a reporting program or a known agent, never a plain shell.
function isAgent(t) {
  if (t.program?.agent || t.report?.app) return true
  if (t.program?.shell) return false
  return ['working', 'blocked', 'error', 'failed', 'idle', 'done'].includes(t.status)
}

// A current read receipt does not prove that earlier replies were seen.
export function facts(t, records = {}) {
  const status = t.status === 'error' || t.status === 'failed' ? 'failed'
    : t.status === 'working' || t.status === 'blocked' ? t.status
    : t.status === 'idle' || t.status === 'done' ? 'idle' : 'unknown'
  const kind = t.report?.state === 'blocked' && t.report.kind
  const unseen = Number.isSafeInteger(t.turn) && t.turn > 0 && t.labels?.['herdr.seen'] !== String(t.turn)
  const saved = !!records[t.address]?.results?.length && hasUnseenBookmark(records[t.address])
  return {
    status, waitKind: status === 'blocked' && (kind === 'question' || kind === 'permission') ? kind : undefined,
    unread: unseen || saved, nativePin: t.labels?.[PINNED] === '1',
  }
}

const normalPath = path => typeof path === 'string' && path ? path.replace(/\\/g, '/').replace(/\/+$/, '') || '/' : ''

function folderMatch(cwd, path) {
  if (!cwd || !path) return false
  return cwd === path || cwd.startsWith(path === '/' ? '/' : path + '/')
}

// Watchdesk moves in progress, from the sidebar's state or from the mirror a dialog reads.
function moving(state) {
  return new Set([...Object.keys(state.pendingMoves || {}), ...(Array.isArray(state.moving) ? state.moving : [])])
}

// The owning space of an ancestor with a pane, else the deepest space folder, else the folder name.
function project(t, model) {
  const seen = new Set()
  let parent = model.items.get(t.parent)
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id)
    const space = model.tabs.get(parent.tab)?.space
    if (space) return { name: space.name, space: space.id }
    parent = model.items.get(parent.parent)
  }
  const machine = machineOf(t.address)
  const cwd = normalPath(t.cwd)
  let best, bestPath = ''
  for (const space of model.roots) {
    // The native space folder first. A folder derived from panes is missing for mixed spaces.
    const path = normalPath(space.folder) || normalPath(space.location?.path)
    if ((space.machine ?? null) !== machine || !folderMatch(cwd, path)) continue
    if (!best || path.length > bestPath.length) [best, bestPath] = [space, path]
  }
  if (best) return { name: best.name, space: best.id }
  const folder = String(t.cwd || '').replace(/[\\/]+$/, '').split(/[\\/]/).pop()
  return { name: folder || '~' }
}

// As in model.js for helpers outside agents(): a done turn the core has seen is idle. Mark the
// matching saved bookmark seen, as attached agents do; older unseen bookmarks stay unread.
function reconcileSeen(t, record) {
  if (!record?.results?.length) return
  const seen = Number(t.labels?.['herdr.seen'])
  const liveStatus = t.status === 'done' && t.turn > 0 && seen >= t.turn ? 'idle' : t.status
  recordSeenTurn({ raw: t, liveStatus, ended: false }, record.results)
}

/**
 * Apply matching read receipts to the saved bookmarks of live terminals without a pane, on
 * every update and whatever the page, so no receipt is missed before Agents opens.
 * @param {{terminals: Record<string, any>[], panes: {terminal: string|null}[]}} data
 */
export function reconcileDetachedReceipts(data, records) {
  if (!records) return
  const shown = new Set(data.panes.map(p => p.terminal).filter(Boolean))
  for (const t of data.terminals)
    if (t.state === 'live' && !shown.has(t.address) && records[t.address]) reconcileSeen(t, records[t.address])
}

function entry(t, model, records) {
  reconcileSeen(t, records?.[t.address])
  const program = t.program
  const name = t.name || t.template || program?.name || t.report?.app || t.address
  const since = t.status === 'working' ? null : t.status_ms ?? t.created_ms ?? null
  return {
    id: t.address, name, title: String(t.report?.task || t.title || ''), program, app: program?.name || t.report?.app,
    cwd: t.cwd, machine: machineOf(t.address), project: project(t, model), since, created: t.created_ms,
    pid: t.pid, foreground: t.foreground?.pid ?? null, programId: programId(t), parent: t.parent, ...facts(t, records), raw: t,
  }
}

const rank = d => d.status === 'blocked' || d.status === 'failed' ? 0 : d.unread ? 1 : 2
const order = (a, b) => Number(b.nativePin) - Number(a.nativePin) || rank(a) - rank(b) ||
  (a.since ?? Infinity) - (b.since ?? Infinity) || a.id.localeCompare(b.id)

/**
 * Live agents without a pane that no live parent owns, each followed by its live helpers
 * without a pane (depth 1 and more). A helper of an agent with a pane stays in that tree.
 * Their machine's layout must be ready, so a pane that is still loading never makes a
 * terminal look detached. Watchdesk moves in progress park terminals for a moment: leave them out.
 * @param {{terminals: Record<string, any>[], panes: {terminal: string|null}[], machines: {name: string|null, layout: string}[]}} data
 */
export function detachedAgents(data, model, state) {
  const ready = new Set(data.machines.filter(m => m.layout === 'ready').map(m => m.name ?? null))
  const shown = new Set(data.panes.map(p => p.terminal).filter(Boolean))
  const live = new Map(data.terminals.filter(t => t.state === 'live').map(t => [t.address, t]))
  const away = moving(state)
  const eligible = t => !shown.has(t.address) && ready.has(machineOf(t.address)) && !away.has(t.address) && isAgent(t)
  const children = new Map()
  for (const t of live.values()) {
    if (!t.parent || !live.has(t.parent)) continue
    if (!children.has(t.parent)) children.set(t.parent, [])
    children.get(t.parent).push(t)
  }
  const list = [], seen = new Set()
  const add = (d, depth) => {
    seen.add(d.id)
    list.push(Object.assign(d, { depth }))
    const kids = (children.get(d.id) || []).filter(t => !seen.has(t.address) && eligible(t))
      .map(t => Object.assign(entry(t, model, state.records), { project: d.project })).sort(order)
    for (const kid of kids) add(kid, depth + 1)
  }
  const roots = [...live.values()].filter(t => !(t.parent && live.has(t.parent)) && eligible(t))
  for (const d of roots.map(t => entry(t, model, state.records)).sort(order)) add(d, 0)
  return list
}

// terminal.kill ends sub-agents too, but spares a branch whose first sub-agent has a pane
// or a herdr.space label.
export function killScope(address, list, paneList) {
  const shown = new Set(paneList.map(p => p.terminal).filter(Boolean))
  const children = new Map()
  for (const t of list) {
    if (t.state !== 'live' || !t.parent) continue
    if (!children.has(t.parent)) children.set(t.parent, [])
    children.get(t.parent).push(t)
  }
  const out = [], seen = new Set([address])
  const visit = id => {
    for (const child of children.get(id) || []) {
      if (seen.has(child.address) || shown.has(child.address) || child.labels?.['herdr.space']) continue
      seen.add(child.address)
      out.push(child)
      visit(child.address)
    }
  }
  visit(address)
  return out
}

/** @param {string} text */
export function processTree(text) {
  const rss = new Map(), kids = new Map()
  for (const line of text.split('\n')) {
    const [pid, ppid, kb] = line.trim().split(/\s+/).map(Number)
    if (![pid, ppid, kb].every(Number.isSafeInteger)) continue
    rss.set(pid, kb)
    if (!kids.has(ppid)) kids.set(ppid, [])
    kids.get(ppid).push(pid)
  }
  return { rss, kids }
}

// Resident memory of a process and its descendants, in KiB.
export function treeKb({ rss, kids }, root) {
  if (!rss.has(root)) return
  let total = 0
  const seen = new Set(), stack = [root]
  while (stack.length) {
    const pid = stack.pop()
    if (seen.has(pid)) continue
    seen.add(pid)
    total += rss.get(pid) || 0
    stack.push(...(kids.get(pid) || []))
  }
  return total
}

export function formatMemory(kb) {
  if (!Number.isFinite(kb)) return
  if (kb >= 1048576) return (kb / 1048576).toFixed(1) + ' GB'
  return Math.max(1, Math.round(kb / 1024)) + ' MB'
}

// One `ps` per machine at most every 30 s, for the rows on screen only. A new agent waits for
// its machine's next sample. List order never triggers a sample.
export function sampleMemory(view, list, cx, now = Date.now()) {
  if (checking() || !list.length) return
  const memory = view.detachedMemory ??= { pending: false, at: new Map(), byId: new Map() }
  if (memory.pending) return
  const byMachine = new Map()
  for (const d of list) {
    if (!byMachine.has(d.machine)) byMachine.set(d.machine, [])
    byMachine.get(d.machine).push(d)
  }
  for (const machine of [...byMachine.keys()])
    if (now - (memory.at.get(machine) ?? -Infinity) < SAMPLE_MS) byMachine.delete(machine)
  if (!byMachine.size) return
  memory.pending = true
  cx.spawn(async c => {
    for (const [machine, items] of byMachine) {
      let tree
      try {
        const result = await exec('ps', ['-Ao', 'pid=,ppid=,rss='], { on: machine ?? undefined, timeout: 5000 })
        if (result.code === 0) tree = processTree(result.stdout)
      } catch {}
      for (const d of items)
        memory.byId.set(d.id, { pid: d.pid, kb: tree && Number.isSafeInteger(d.pid) ? treeKb(tree, d.pid) : undefined })
      memory.at.set(machine, Date.now())
    }
    const listed = new Set(list.map(d => d.id))
    for (const id of memory.byId.keys()) if (!listed.has(id)) memory.byId.delete(id)
    memory.pending = false
    c.notify()
  })
}

export function memoryOf(view, d) {
  const sample = view.detachedMemory?.byId.get(d.id)
  if (!sample) return view.detachedMemory?.pending ? '…' : undefined
  return sample.pid === d.pid ? formatMemory(sample.kb) : undefined
}

// Recheck the exact terminal and that it is still detached before any action. A reused address
// never matches. Neither does a terminal whose layout is loading, that is being moved, or that
// it or a live ancestor now shows in a pane.
export function current(d, state = {}) {
  const list = terminals()
  const t = list.find(x => x.address === d.id)
  if (!t || t.state !== 'live' || t.created_ms !== d.created || t.pid !== d.pid) return
  // The agent can exit to a shell in the same terminal.
  if ((t.foreground?.pid ?? null) !== (d.foreground ?? null) || programId(t) !== d.programId || !isAgent(t)) return
  if (!machines().some(m => (m.name ?? null) === machineOf(d.id) && m.layout === 'ready')) return
  if (moving(state).has(d.id)) return
  const shown = new Set(panes().map(p => p.terminal).filter(Boolean))
  const live = new Map(list.filter(x => x.state === 'live').map(x => [x.address, x]))
  const seen = new Set()
  for (let x = t; x && !seen.has(x.address); x = live.get(x.parent)) {
    seen.add(x.address)
    if (shown.has(x.address)) return
  }
  return t
}

export function peek(d, state) {
  if (current(d, state)) run('terminal.peek', { terminal: d.id })
}

// Herdr needs a space on the agent's machine to keep it in: open one in its folder first.
export function reattach(d, state) {
  if (!current(d, state)) return
  const machine = d.machine ?? null
  showTasks()
  if (!spaces().some(s => (s.machine ?? null) === machine))
    run('space.new', { folder: d.cwd || undefined, ...(machine ? { machine } : {}) })
  run('terminal.keep', { terminal: d.id })
}

export function togglePin(d, state) {
  const t = current(d, state)
  if (t) run('terminal.pin', { terminal: d.id, pinned: t.labels?.[PINNED] !== '1' })
}

export function requestTerminate(view, d) {
  if (!current(d, view.state)) return
  // The dialog may not see the sidebar's moves: check every terminal that would stop here too.
  const away = moving(view.state)
  if (killScope(d.id, terminals(), panes()).some(t => away.has(t.address))) return
  view.menu = view.choice = null
  view.flush?.()
  const size = globalThis.window?.viewport_size?.()
  const zoom = Number(settings().zoom) || 1
  const fit = (max, span) => span ? Math.max(1, Math.min(max, span / zoom - 32)) : max
  openOverlay({ mod: 'herdr-watchdesk', kind: 'dialog', modal: true,
    width: fit(510, size?.width), height: fit(360, size?.height),
    props: { detachedTarget: { terminal: d.id, created: d.created, pid: d.pid, foreground: d.foreground ?? null,
      program: d.programId, mirrorRev: view.mirrorRev ?? -1 } } })
}

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many)
}

function warnings(d, scope, unknown) {
  const all = [d, ...scope]
  const count = fn => all.filter(fn).length
  const parts = []
  if (d.unread) parts.push('This agent has unreviewed replies. Review before terminating.')
  const helpers = scope.filter(s => s.unread).length
  if (helpers) parts.push(plural(helpers, 'sub-agent has', 'sub-agents have') + ' unreviewed replies.')
  if (unknown) parts.push('Saved replies and moves unknown: the sidebar could not share its state. Terminating is unavailable until it can.')
  const working = count(i => i.status === 'working'), waiting = count(i => i.status === 'blocked')
  if (working) parts.push(plural(working, 'agent', 'agents') + ' still working.')
  if (waiting) parts.push(plural(waiting, 'agent', 'agents') + ' waiting for you.')
  if (d.nativePin) parts.push('Pinned in Herdr.')
  const pinned = scope.filter(s => s.nativePin).length
  if (pinned) parts.push(plural(pinned, 'sub-agent is', 'sub-agents are') + ' pinned in Herdr.')
  return parts.join(' ')
}

// Read a disposable snapshot. No writes, navigation or read receipts.
export function inspectDetached(target, load) {
  const data = { spaces: spaces(), panes: panes(), terminals: terminals(), agents: agents(), machines: machines(), ready: false }
  const state = load()
  const model = snapshot(data, state, 0)
  const d = detachedAgents(data, model, state).find(x => x.id === target.terminal)
  if (!d || d.created !== target.created || d.pid !== target.pid) return
  if (target.foreground !== undefined && d.foreground !== target.foreground) return
  if (target.program !== undefined && d.programId !== target.program) return
  const unknown = mirrorUnknown(state, target.mirrorRev)
  const scope = killScope(d.id, data.terminals, data.panes).map(t => ({ id: t.address, ...facts(t, state.records), raw: t }))
  // Never stop a terminal that Watchdesk is moving, even as a sub-agent.
  const away = moving(state)
  if (scope.some(t => away.has(t.id))) return
  const stopping = scope.length ? ' ' + plural(scope.length, 'sub-agent', 'sub-agents') + ' will also stop.' : ''
  // Identity and activity of every terminal that would stop: a replaced process changes it.
  const observed = [d, ...scope].map(i => [i.id, i.raw.created_ms, i.raw.pid, i.raw.foreground?.pid, programId(i.raw), i.status, i.waitKind,
    i.unread, i.nativePin, i.raw.turn, i.raw.status_ms, i.raw.labels?.['herdr.seen']])
  return {
    title: d.name, context: [d.project.name, d.machine, d.cwd].filter(Boolean).join('  /  '),
    reference: [d.id, d.pid && 'PID ' + d.pid].filter(Boolean).join('  /  '),
    warnings: warnings(d, scope, unknown),
    reason: [shutdownPlan([d, ...scope], false).hint,
      'Terminating ends the program and loses unsaved terminal input.' + stopping + ' This cannot be undone.'].filter(Boolean).join(' '),
    revision: JSON.stringify([d.id, d.created, d.pid, observed, unknown]),
    // Without the sidebar's state, unread replies and moves cannot be ruled out.
    canTerminate: !unknown,
    item: d,
  }
}

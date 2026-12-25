import { hc, machines, notify, panes, run, spaces, terminals } from 'herdr'
import { ensureTerminal, keepSpaces } from './keepSpace.js'
import { roleKey } from './supervision.js'
import { showTasks } from './reviewStack.js'
import { memberIds } from './colors.js'
import { isPinned, shownFolder, visibleProjects } from './projects.js'
import { spaceLabels } from './presentation.js'

const WAIT = 5000
const STEP = 80

const localReady = () => machines().some((m) => m.name === null && m.layout === 'ready')

export function nativeSpaceOf(tabId) {
  return spaces().find((s) => s.tabs.some((t) => t.id === tabId))
}

// ---------- Reordering ----------

// Herdr's space.move takes the final 1-based position. Replay the wanted order
// one step at a time, only for spaces that are out of place.
function applySpaceOrder(wanted) {
  const current = spaces().map((s) => s.id)
  if (wanted.length !== current.length) return
  for (let n = 0; n < wanted.length; n++) {
    if (current[n] === wanted[n]) continue
    current.splice(current.indexOf(wanted[n]), 1)
    current.splice(n, 0, wanted[n])
    run('space.move', { id: wanted[n], index: n + 1 })
  }
}

function sameMachine(ids) {
  const all = spaces()
  const owners = new Set(ids.map((id) => all.find((s) => s.id === id)?.machine ?? null))
  return owners.size === 1 && ids.every((id) => all.some((s) => s.id === id))
}

export function canReorderProjects(state, source, target) {
  if (!source || !target || source.id === target.id) return false
  if (isPinned(source, state) !== isPinned(target, state)) return false
  return sameMachine([...memberIds(source), ...memberIds(target)])
}

// Move every member of `source` as one block before or after `target`'s block.
// `visible` is the tree's project order: "after" lands right before the next visible project,
// so a step never jumps over a project whose members interleave with the target's.
export function reorderProjects(state, source, target, after, visible = []) {
  if (!canReorderProjects(state, source, target)) return false
  const moving = memberIds(source)
  const anchor = memberIds(target)
  const order = spaces().map((s) => s.id).filter((id) => !moving.includes(id))
  const positions = anchor.map((id) => order.indexOf(id)).filter((n) => n >= 0)
  if (!positions.length) return false
  let at = after ? Math.max(...positions) + 1 : Math.min(...positions)
  if (after) {
    const rest = visible.filter((p) => p.id !== source.id)
    const next = rest[rest.findIndex((p) => p.id === target.id) + 1]
    const nextAt = next ? Math.min(...memberIds(next).map((id) => order.indexOf(id)).filter((n) => n >= 0)) : Infinity
    if (nextAt < at && nextAt > Math.min(...positions)) at = nextAt
  }
  order.splice(at, 0, ...spaces().map((s) => s.id).filter((id) => moving.includes(id)))
  applySpaceOrder(order)
  return true
}

// The project next to `project` in the tree's order.
export function neighbourProject(list, project, step) {
  const at = list.findIndex((p) => p.id === project.id)
  return at < 0 ? null : list[at + step] || null
}

export function canReorderTabs(state, source, target) {
  if (!source || !target || source.id === target.id) return false
  if (Boolean(state.pins[source.id]) !== Boolean(state.pins[target.id])) return false
  const owner = nativeSpaceOf(source.id)
  return !!owner && owner.id === nativeSpaceOf(target.id)?.id
}

// Place `source` before or after `target` within their native space.
export function reorderTab(state, source, target, after) {
  if (!canReorderTabs(state, source, target)) return false
  const ids = nativeSpaceOf(source.id).tabs.map((t) => t.id).filter((id) => id !== source.id)
  const at = ids.indexOf(target.id) + (after ? 1 : 0)
  run('tab.move', { id: source.id, index: at + 1 })
  return true
}

// Sibling tabs as the tree shows them: the project's tabs, pinned first.
export function neighbourTab(project, state, tab, step) {
  if (!project) return null
  const pinned = (i) => Number(!!state.pins[i.id])
  const list = [...project.children].sort((a, b) => pinned(b) - pinned(a))
  const at = list.findIndex((t) => t.id === tab.id)
  return at < 0 ? null : list[at + step] || null
}

// ---------- Moving terminals between spaces ----------

function freshTabId() {
  const used = new Set(spaces().flatMap((s) => s.tabs.map((t) => t.id)))
  for (;;) {
    let id = 'tb'
    for (let n = 0; n < 32; n++) id += Math.floor(Math.random() * 16).toString(16)
    if (!used.has(id)) return id
  }
}

async function until(cx, test, ms = WAIT) {
  const end = Date.now() + ms
  for (;;) {
    const value = test()
    if (value) return value
    if (Date.now() > end) return null
    await cx.sleep(STEP)
  }
}

const paneOf = (address) => panes().find((p) => p.terminal === address)

// What can move: a live local terminal shown in a pane.
function movable(address) {
  if (typeof address !== 'string' || address.includes('/')) return false
  const live = terminals().find((t) => t.address === address)
  return live?.state === 'live' && !!paneOf(address)
}

function localSpace(id) {
  const space = spaces().find((s) => s.id === id)
  return space && !space.machine ? space : null
}

// Check a whole tab before anything is parked.
export function tabProblem(tabId) {
  const owner = nativeSpaceOf(tabId)
  if (!owner) return 'The task is gone.'
  if (owner.machine) return 'Only tasks on this computer can move.'
  const tab = owner.tabs.find((t) => t.id === tabId)
  const members = panes().filter((p) => p.tab === tabId)
  if (!members.length || tab.panes !== members.length) return 'The task is still loading.'
  if (members.some((p) => !p.terminal)) return 'This task has a panel pane. Only terminals can move.'
  if (!members.every((p) => movable(p.terminal))) return 'A terminal in this task is not live.'
}

export function paneProblem(item) {
  if (!item?.pane || item.ended) return 'Only live panes can move.'
  if (!movable(item.id)) return 'Only live terminals on this computer can move.'
}

// A one-line hint for the drop preview and picker.
export function moveWarning(kind, sourceTabId, intoExisting) {
  const owner = nativeSpaceOf(sourceTabId)
  const count = panes().filter((p) => p.tab === sourceTabId).length
  const notes = []
  const empties = kind === 'tab' || count <= 1
  if (owner && empties && owner.tabs.length === 1) notes.push((keepSpaces() ? 'Leaves a terminal in ' : 'Closes space ') + owner.name)
  if ((kind === 'tab' && count > 1) || intoExisting) notes.push('Splits rearranged')
  return notes.join(' · ')
}

// Rekey roles of moved panes and their pane-less helpers. One role key matches one move.
function migrateRoles(state, moves) {
  const roles = state.roles
  if (!roles) return
  for (const key of Object.keys(roles)) {
    let parts
    try { parts = JSON.parse(key) } catch { continue }
    const m = moves.find((m) => parts[0] === m.fromTab && (parts[1] === m.fromPane || m.helpers.has(parts[1])))
    if (!m?.toTab) continue
    const next = parts[1] === m.fromPane
      ? roleKey({ tab: m.toTab, pane: m.toPane })
      : JSON.stringify([m.toTab, parts[1], parts[2]])
    if (next === key) continue
    roles[next] = roles[key]
    delete roles[key]
  }
}

// Pane-less helpers follow their parent. A child with its own pane stays where it is,
// and so do its helpers.
function helpersOf(address) {
  const all = terminals()
  const shown = new Set(panes().map((p) => p.terminal).filter(Boolean))
  const out = new Set()
  const walk = (id) => {
    for (const t of all) {
      if (t.parent !== id || out.has(t.address) || shown.has(t.address)) continue
      out.add(t.address)
      walk(t.address)
    }
  }
  walk(address)
  return out
}

async function kept(address) {
  const result = await hc(['get', '--json', address]).catch(() => null)
  if (!result || result.code !== 0) return false
  try { return JSON.parse(result.stdout).keep === true } catch { return false }
}

const keepOn = (address) => hc(['keep', address]).then((r) => r.code === 0).catch(() => false)

function sameLive(m) {
  return terminals().some(t => t.address === m.address && t.state === 'live' && t.created_ms === m.created)
}

// A timeout is not a cancellation. A still-visible original pane is not proof
// of recovery until we have observed the park complete.
async function recover(cx, m) {
  if (!localReady() || !sameLive(m)) return null
  const attached = paneOf(m.address)
  if (m.awaiting && attached?.pane === m.fromPane && attached.tab === m.fromTab) return null
  m.awaiting = false
  if (!attached) {
    await hc(['label', m.address, 'herdr.space=' + m.fromSpace, 'herdr.tab=' + m.fromTab]).catch(() => null)
  }
  // Even if relabeling failed, keep the process alive.
  if (!sameLive(m) || !await keepOn(m.address)) return null
  const pane = await until(cx, () => paneOf(m.address))
  if (!pane || !await kept(m.address) || !sameLive(m)) return null
  if (paneOf(m.address)?.pane !== pane.pane || !localReady()) return null
  m.toTab = pane.tab
  m.toPane = pane.pane
  if (m.name) run('pane.rename', { pane: pane.pane, name: m.name })
  if (pane.tab === m.fromTab) restoreNames(m)
  return pane
}

function checkpoint(v, m) {
  const pending = v.state.pendingMoves ??= {}
  pending[m.address] = { ...m, helpers: [...m.helpers], awaiting: true }
  v.flush()
  if (v.storageError) throw Error('Cannot save recovery details.')
}

async function park(v, cx, m, check) {
  if (keepSpaces() && panes().filter(p => p.tab === m.fromTab).length === 1) {
    await ensureTerminal(m.fromSpace, m.fromTab, cx)
    const why = check()
    if (why || !sameLive(m) || paneOf(m.address)?.pane !== m.fromPane) throw Error(why || 'The source changed.')
  }
  checkpoint(v, m)
  run('terminal.park', { terminal: m.address })
  m.parked = m.awaiting = true
  if (!await until(cx, () => !paneOf(m.address), 8000)) throw Error('park')
  m.awaiting = v.state.pendingMoves[m.address].awaiting = false
  v.flush()
  if (!sameLive(m)) throw Error('Terminal identity changed.')
}

// A recreated source tab or space comes back unnamed.
function restoreNames(m) {
  const space = spaces().find((s) => s.id === m.fromSpace)
  const tab = space?.tabs.find((t) => t.id === m.fromTab)
  if (m.tabNamed && tab && tab.name !== m.tabName) run('tab.rename', { id: m.fromTab, name: m.tabName })
  if (m.spaceNamed && space && space.name !== m.spaceName) run('space.rename', { id: m.fromSpace, name: m.spaceName })
}

async function moveOne(v, cx, m, dest, check) {
  const p = paneOf(m.address)
  if (!p || p.tab !== m.fromTab || p.pane !== m.fromPane || !movable(m.address)) throw Error('changed')
  const why = check()
  if (why) throw Error(why)
  if (!sameLive(m)) throw Error('Terminal identity changed.')
  await park(v, cx, m, check)
  const late = check(true)
  if (late) throw Error(late)
  const label = await hc(['label', m.address, 'herdr.space=' + dest.space, 'herdr.tab=' + dest.tab])
  if (label.code !== 0 || !sameLive(m)) throw Error('label')
  if (!(await keepOn(m.address)) || !(await kept(m.address))) throw Error('keep')
  // Adopted panes keep an "adopt:p:<terminal>" id. It is a real, stable pane id.
  const pane = await until(cx, () => {
    const p = paneOf(m.address)
    return p && p.tab === dest.tab ? p : null
  })
  if (!pane || !sameLive(m)) throw Error('adopt')
  m.toTab = dest.tab
  m.toPane = pane.pane
  dest.existing = true
  if (m.name) run('pane.rename', { pane: pane.pane, name: m.name })
}

const fail = (body) => notify({ title: 'Cannot move', body, level: 'warning' })

const created = (address) => terminals().find((t) => t.address === address)?.created_ms ?? null

// What the person chose to move, as [pane, terminal, created] triples, for comparing later.
export function snapshotPanes(list) {
  return list.map((p) => [p.pane, p.terminal || 'mod:' + p.mod, p.terminal ? created(p.terminal) : '', p.tab]).map(String).sort()
}

const sameSet = (a, b) => a.length === b.length && a.every((x, n) => x === b[n])

function captureMoves(v, addresses, destSpace) {
  const moves = []
  for (const address of addresses) {
    if (v.state.pendingMoves?.[address]) throw Error('Still waiting for the earlier move of ' + address)
    if (created(address) == null) throw Error('Cannot verify terminal identity: ' + address)
    const p = paneOf(address)
    if (!movable(address) || !p) throw Error('A terminal is no longer live: ' + address)
    const owner = nativeSpaceOf(p.tab)
    // Same-space transfers are out of scope: tabs reorder there instead.
    if (!owner || owner.id === destSpace) throw Error('Choose another space.')
    if (v.state.hiddenSpaces?.includes(owner.id)) throw Error('The source space is hidden.')
    const tab = owner.tabs.find((t) => t.id === p.tab)
    moves.push({
      address, created: created(address), name: p.name, fromTab: p.tab, fromPane: p.pane, fromSpace: owner.id, focused: p.focused,
      helpers: helpersOf(address), tabName: tab?.name, tabNamed: tab?.named, spaceName: owner.name, spaceNamed: owner.named,
    })
  }
  return moves
}

async function resolveFailure(v, cx, m, dest, done) {
  if (m.parked) {
    const pane = await recover(cx, m).catch(() => null)
    if (!pane) {
      v.state.pendingMoves[m.address].awaiting = m.awaiting
      return true
    }
    if (pane.tab === dest.tab) done.push(m)
    else migrateRoles(v.state, [m])
  }
  if (v.state.pendingMoves) delete v.state.pendingMoves[m.address]
  return false
}

function reportFailure(m, pending, count, reason) {
  const progress = count ? count + ' moved.' : 'Nothing moved.'
  const body = pending ? 'Recovery pending for ' + m.address + '. Watchdesk will retry.'
    : progress + (reason.includes(' ') ? ' ' + reason : '')
  notify({ title: 'Move stopped', body, level: 'error' })
}

/**
 * Move terminals into `destSpace`, in `destTab` when given, else into one fresh tab.
 * `wholeTab`: move every terminal of that tab (its name, pin and folds follow).
 * `expect`: snapshotPanes() of what was chosen. A source that changed since is refused,
 * before anything is parked and again before each park.
 */
export async function transfer(v, cx, { addresses = [], destSpace, destTab = null, wholeTab = null, focus, expect = null }) {
  if (v.moving || v.recovering) return notify({ title: 'Move in progress', level: 'warning' })
  if (!localReady()) return fail('Herdr is still loading this computer.')
  const destination = () => {
    const space = localSpace(destSpace)
    if (!space || v.state.hiddenSpaces?.includes(destSpace)) return 'The destination space is gone, hidden or on another machine.'
    if ((destTab || dest?.existing) && !space.tabs.some((t) => t.id === (destTab || dest.tab))) return 'The destination task is gone.'
  }
  let dest = null
  const early = destination()
  if (early) return fail(early)
  let sourceTab = null
  if (wholeTab) {
    const problem = tabProblem(wholeTab)
    if (problem) return fail(problem)
    sourceTab = spaces().flatMap((s) => s.tabs).find((t) => t.id === wholeTab)
    addresses = panes().filter((p) => p.tab === wholeTab).map((p) => p.terminal)
  }
  const chosen = snapshotPanes(panes().filter((p) => addresses.includes(p.terminal)))
  if (expect && !sameSet(chosen, expect)) return fail('The source changed. Choose again.')
  let moves
  try { moves = captureMoves(v, addresses, destSpace) }
  catch (error) { return fail(error.message) }
  if (!moves.length) return
  dest = { space: destSpace, tab: destTab || freshTabId(), existing: !!destTab }
  // Before each park: the destination still stands and a whole tab still holds what is left.
  // After a park the current terminal has left the source tab too.
  const check = (parked = false) => {
    if (!localReady()) return 'Herdr is reloading this computer.'
    const why = destination()
    if (why || !wholeTab) return why
    const left = snapshotPanes(panes().filter((p) => p.tab === wholeTab))
    const gone = new Set(done.map((m) => m.address))
    if (parked) gone.add(current?.address)
    const expected = chosen.filter((x) => !gone.has(x.split(',')[1]))
    if (!sameSet(left, expected)) return 'The source task changed.'
  }
  let current = null
  v.moving = true
  protectMoves(v.state, moves)
  const done = []
  try {
    for (const m of moves) {
      current = m
      try {
        await moveOne(v, cx, m, dest, check)
        done.push(m)
        delete v.state.pendingMoves[m.address]
      } catch (error) {
        const pending = await resolveFailure(v, cx, m, dest, done)
        reportFailure(m, pending, done.length, error.message || '')
        break
      }
    }
    const evacuated = done.length === moves.length && !panes().some((p) => p.tab === wholeTab)
    const whole = wholeTab && evacuated ? { id: wholeTab, tab: sourceTab } : null
    if (done.length) {
      finish(v, done, whole, Object.values(v.state.pendingMoves || {}))
      settle(v, done, dest, focus, !!whole)
    }
  } finally {
    v.moving = false
    protectMoves(v.state)
    v.flush()
  }
}

function protectMoves(state, batch = []) {
  const list = [...Object.values(state.pendingMoves || {}), ...batch]
  state.transferring = list.length ? {
    tabs: new Set(list.map(m => m.fromTab)),
    spaces: new Set(list.map(m => m.fromSpace)),
  } : null
}

function needsRecovery(state, m) {
  const live = terminals().find(t => t.address === m.address)
  if (!live) return false // A reconnect can temporarily omit a live terminal.
  if (live.state === 'finished' || (live.created_ms != null && live.created_ms !== m.created)) {
    delete state.pendingMoves[m.address]
    return false
  }
  const p = paneOf(m.address)
  return live.state === 'live' && !(m.awaiting && p?.pane === m.fromPane && p.tab === m.fromTab)
}

async function retryMove(v, cx, entry) {
  const m = { ...entry, helpers: new Set(entry.helpers) }
  const pane = await recover(cx, m).catch(() => null)
  entry.awaiting = m.awaiting
  if (!pane) return
  migrateRoles(v.state, [m])
  for (const id of [m.address, ...m.helpers]) {
    const record = v.state.records[id]
    if (record) record.tab = m.toTab
  }
  delete v.state.pendingMoves[m.address]
  notify({ title: 'Terminal recovered', body: m.address + ' is attached and kept.' })
}

// Called before snapshot pruning, including the first frame after a reload.
export function reconcileUnresolved(v, cx) {
  const state = v.state
  if (v.moving || v.recovering || !state.pendingMoves) return
  protectMoves(state)
  if (!state.transferring || !localReady() || Date.now() < v.retryAfter) return
  const work = Object.values(state.pendingMoves).filter(m => needsRecovery(state, m))
  protectMoves(state)
  if (!work.length) return
  v.recovering = true
  cx.spawn(async c => {
    try {
      for (const m of work) await retryMove(v, c, m)
    } finally {
      v.recovering = false
      v.retryAfter = Date.now() + 5000
      protectMoves(state)
      v.flush()
      c.notify()
    }
  })
}

function finish(v, done, whole, lost = []) {
  const state = v.state
  migrateRoles(state, done)
  const records = state.records
  for (const m of done) {
    for (const id of [m.address, ...m.helpers]) if (records[id]) records[id].tab = m.toTab
  }
  // An emptied source tab is about to close: its remaining saved replies (ended helpers
  // already gone from the core) follow the last terminal that left it.
  for (const m of done) {
    if (panes().some((p) => p.tab === m.fromTab) || lost.some((l) => l.fromTab === m.fromTab)) continue
    const skip = new Set(lost.flatMap((l) => [l.address, ...l.helpers]))
    for (const [id, r] of Object.entries(records)) if (r.tab === m.fromTab && !skip.has(id)) r.tab = m.toTab
  }
  if (!whole || lost.some(m => m.fromTab === whole.id)) return
  const tab = done[0].toTab
  if (whole.tab?.named) run('tab.rename', { id: tab, name: whole.tab.name })
  if (state.pins[whole.id]) {
    state.pins[tab] = true
    delete state.pins[whole.id]
  }
  for (const prefix of ['', 'history:', 'team:']) {
    if (!(prefix + whole.id in state.folds)) continue
    state.folds[prefix + tab] = state.folds[prefix + whole.id]
    delete state.folds[prefix + whole.id]
  }
  for (const r of Object.values(records)) if (r.tab === whole.id) r.tab = tab
}

function settle(v, done, dest, focus, whole) {
  const target = done.find((m) => m.focused) || done[0]
  const project = visibleProjects(v.model.roots, v.state, v.options).find((p) => memberIds(p).includes(dest.space))
  v.state.folds[project?.id ?? dest.space] = false
  // A whole tab keeps its own fold; a moved pane needs its tab open to be seen.
  if (!whole) v.state.folds[dest.tab] = false
  if (v.query) v.clear()
  v.state.concentrate = null
  showTasks()
  run('space.select', { id: dest.space })
  run('tab.select', { id: dest.tab })
  if (target.toPane) run('pane.focus', { pane: target.toPane })
  v.target = focus === 'tab' || whole ? dest.tab : target.address
  v.explicitReveal = false
}

// ---------- Destinations for the keyboard picker and drops ----------

// Other visible local native spaces, labelled with their group when grouped.
export function destinations(v, sourceSpaceId) {
  const out = []
  for (const project of visibleProjects(v.model.roots, v.state, v.options)) {
    const ids = memberIds(project)
    ids.forEach((id, n) => {
      const space = v.model.roots.find((s) => s.id === id)
      if (!space || space.machine || id === sourceSpaceId) return
      const suffix = ids.length > 1 ? ' · Space ' + (n + 1) : ''
      out.push({ space, name: space.name + suffix })
    })
  }
  const folder = shownFolder(spaces(), panes())
  const labels = spaceLabels(out.map(d => ({ id: d.space.id, name: d.name, path: folder(d.space.id) })))
  return out.map((d, n) => ({ space: d.space, label: labels[n] }))
}

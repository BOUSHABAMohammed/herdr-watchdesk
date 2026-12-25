import { hasOlderUnread, hasUnseenBookmark } from './history.js'
import { agents, run, layout, layoutOptions, machines, notify, openOverlay, panes, settings, setShared, spaces, terminals } from 'herdr'
import { keepSpaces } from './keepSpace.js'
import { translate } from './strings.js'
import { idleGuard } from './idleGuard.js'
import { tabLinks } from './archivedTabs.js'
import { snapshot, tabLabel } from './model.js'
import { visibleItem } from './rows.js'
import { describe } from './presentation.js'
import { hideTip } from './tips.js'
import { mirrorUnknown } from './storage.js'
import { programId } from './detached.js'
import { shutdownPlan } from './shutdown.js'

export function closeKind(item) {
  if (item.kind === 'tab') return 'tab'
  if (!item.kind && item.pane && !item.ended) return 'pane'
}

// Bind to the native layout, including mod panes that have no row in Watchdesk.
// A replacement terminal can reuse a pane ID, even in the same tab.
export function identity(model, tab) {
  const members = tab.members.map(p => [
    p.pane, p.terminal, p.mod, model.items.get(p.terminal)?.raw?.created_ms, model.items.get(p.terminal)?.raw?.pid,
  ]).sort((a, b) => a[0].localeCompare(b[0]))
  return JSON.stringify([tab.space.machine, tab.space.id, tab.id, tab.lastTab, members])
}

/** @param {string} [agentGuard] @param {boolean} [fromAgents] */
export function requestClose(view, item, agentGuard = undefined, fromAgents = false) {
  const kind = closeKind(item)
  const tab = kind === 'tab' ? item : view.model.tabs.get(item.tab)
  if (!kind || !tab?.id || view.temporaryTab === tab.id || view.model.archived?.has(tab.id)) return
  hideTip(view)
  view.menu = view.choice = null
  view.handle.focus()
  view.flush?.()
  const target = { kind, tab: tab.id, guard: identity(view.model, tab) }
  if (kind === 'pane') Object.assign(target, { pane: item.pane, terminal: item.id })
  // Bind the process too: a replacement terminal can reuse the address and creation time,
  // and the agent can exit to the shell of the same terminal.
  if (kind === 'pane' && Number.isSafeInteger(item.raw?.pid)) target.pid = item.raw.pid
  if (kind === 'pane' && fromAgents) Object.assign(target, { foreground: item.raw?.foreground?.pid ?? null, program: programId(item.raw) })
  if (view.mirrorRev !== undefined) target.mirrorRev = view.mirrorRev
  if (agentGuard || fromAgents) Object.assign(target, { fromAgents: true, mirrorRev: view.mirrorRev ?? -1 })
  if (agentGuard) target.idleGuard = agentGuard
  target.initial = foregroundGuard(view.model, tab, target)
  routeClose(target)
}

function foregroundGuard(model, tab, target) {
  return JSON.stringify(tab.members.filter(p => !target.pane || p.pane === target.pane).map(p => {
    const t = model.items.get(p.terminal)?.raw
    return [p.pane, t?.foreground?.pid, programId(t), t?.status, t?.status_ms, t?.turn]
  }))
}

// Send only the bound target and guards, never terminal contents. The layout's
// always-mounted command listener owns the job, not a temporary dialog.
export function queueClose(target, approval = undefined) {
  const payload = encodeURIComponent(JSON.stringify({ target, approval })).replace(/\./g, '%2E')
  run('herdr-watchdesk.graceful:' + payload)
}

function routeClose(target) {
  if (layoutOptions().confirm_safe_close === false && (!target.idleGuard || target.fromAgents))
    return queueClose(target)
  openClose(target)
}

/** @param {object} target */
export function openClose(target, retry = undefined) {
  const size = globalThis.window?.viewport_size?.()
  const zoom = Number(settings().zoom) || 1
  const width = size ? Math.min(510, Math.max(1, size.width / zoom - 32)) : 510
  const height = size ? Math.min(width < 460 ? 520 : 440, Math.max(1, size.height / zoom - 32)) : 440
  openOverlay({ mod: 'herdr-watchdesk', kind: 'dialog', modal: true, width, height, props: { closeTarget: target, ...(retry ? { retry } : {}) } })
}

// Follow helpers only until their first real pane. Never include a sibling split.
function descendantOf(model, pane, i) {
  const seen = new Set()
  while (i && !i.pane && i.tab === pane.tab && !seen.has(i.id)) {
    seen.add(i.id)
    i = model.items.get(i.parent)
  }
  return i?.id === pane.id
}

function relatedAgents(model, tab, pane) {
  const all = model.agents.filter(i => i.tab === tab.id)
  if (!pane || tab.members.length === 1) return all
  return all.filter(i => descendantOf(model, pane, i))
}

function reviewTarget(list) {
  for (const group of ['blocked', 'failed', 'done', 'working', 'idle', 'unknown']) {
    const match = list.find(i => group === 'done' ? i.newReply || hasUnseenBookmark(i) :
      i.status === group && (!i.ended || group === 'failed'))
    // Only current unread turns appear in Inbox. A saved warning alone
    // must lead to the agent's actual group, not an empty Done list.
    if (match) return { group: group === 'done' && !match.newReply ? (match.ended ? 'ended' : match.status) : group, id: match.id }
  }
}

export function closeWarnings(list, unknown = false) {
  const count = fn => list.filter(fn).length
  const waiting = count(i => i.status === 'blocked')
  const working = count(i => i.status === 'working' && !i.ended)
  const failed = count(i => i.status === 'failed')
  const fresh = count(i => i.newReply)
  const saved = list.some(hasUnseenBookmark)
  const parts = [working + ' working', waiting + ' waiting', failed + ' failed']
  const questions = count(i => i.status === 'blocked' && i.waitKind === 'question')
  const permissions = count(i => i.status === 'blocked' && i.waitKind === 'permission')
  if (questions) parts.push('Needs input (' + questions + ')')
  if (permissions) parts.push('Needs approval (' + permissions + ')')
  if (fresh) parts.push(fresh + (fresh === 1 ? ' new reply' : ' new replies'))
  if (unknown) parts.push('Unreviewed replies unknown: the sidebar could not share its saved state. Check Inbox before closing')
  else if (saved) parts.push(list.some(hasOlderUnread)
    ? 'Unreviewed replies · Older replies may be unread.' : 'Unreviewed replies')
  return parts.join(' · ')
}

function consequences(tab, pane) {
  const n = tab.members.length
  if (pane && n > 1) return 'Only this terminal will stop. Other panes will stay open.'
  const text = pane ? 'This is the last pane. Closing it stops its terminal and closes the task.'
    : 'All terminals in this task will stop. ' + n + (n === 1 ? ' pane will close.' : ' panes will close.')
  if (!tab.lastTab) return text
  return text + (keepSpaces() ? ' A fresh terminal will keep this space open.' : ' This also closes the space.')
}

// The model intentionally presents saved replies on returned shells as agents.
// Keep those records for archiving, but not as live shutdown targets.
function returnedTerminal(i, infos, pane) {
  const t = i.raw
  // The pane label can outlive Pi. A reviewed bookmark makes the sidebar
  // keep an agent row even when the original shell is back in front.
  const shell = t?.program?.shell && t.pid > 1 && t.pid === t.foreground?.pid
  return t?.state === 'live' && !t.program?.agent && !t.parent && !t.status && !t.report?.app &&
    !infos.has(i.id) && !pane?.status && (shell || (!pane?.program?.agent && !pane?.app))
}

const busy = s => s === 'working' || s === 'blocked'

// The freshest activity among the model, the core, AgentInfo and the pane. The model can keep
// an older state for a moment. When the core and AgentInfo disagree, the newer one wins;
// without times to compare, waiting wins.
function activity(i, info, pane) {
  const core = i.ended ? null : i.raw?.status
  const states = [i.status, core, info?.status, pane?.status].filter(busy)
  if (!states.length) return i.status
  if (states.every(s => s === states[0])) return states[0]
  if (busy(core) && busy(info?.status) && core !== info.status &&
      Number.isFinite(i.raw?.status_ms) && Number.isFinite(info.since))
    return i.raw.status_ms >= info.since ? core : info.status
  return 'blocked'
}

// strict: only the pane's own agent and helpers count for warnings and revalidation. The tab's
// other saved replies (history and orphans that only keep an old tab) still drive archiving.
function describeClose(model, tab, pane, unknown, agentList = [], strict = false, pins = {}) {
  const infos = new Map(agentList.map(a => [a.address, a]))
  const panesOf = new Map(tab.members.filter(p => p.terminal).map(p => [p.terminal, p]))
  const related = relatedAgents(model, tab, pane)
  const scoped = strict && pane ? related.filter(i => descendantOf(model, pane, i)) : related
  const outsideUnread = strict ? related.filter(i => !scoped.includes(i) && unreadWarning(i))
    .map(i => [i.id, i.raw?.turn, i.results.filter(r => !r.seen).map(r => r.key)]) : []
  const returned = i => returnedTerminal(i, infos, panesOf.get(i.id))
  const savedOnly = i => ((i.ended && !i.pane && i.status !== 'failed') || returned(i)) &&
    !pins[i.id] && i.raw?.labels?.['herdr.pinned'] !== '1' && !unreadWarning(i)
  const list = scoped.filter(i => !savedOnly(i)).map(i => {
    const status = activity(i, infos.get(i.id), panesOf.get(i.id))
    return status === i.status ? i : { ...i, status, waitKind: status === 'blocked' ? i.waitKind : undefined }
  })
  const options = layoutOptions()
  const space = tab.space
  const path = pane?.cwd || space.location?.path || tab.preview?.cwd
  const title = pane ? describe(pane, model).title : tabLabel(tab)
  const context = [space.name, pane && tabLabel(tab), space.machine, path].filter(Boolean).join('  /  ')
  const reference = [space.id, tab.id, pane?.pane].filter(Boolean).join('  /  ')
  const state = list.map(i => {
    const info = infos.get(i.id)
    return [i.id, i.status, i.waitKind, i.newReply, i.raw?.turn, i.raw?.status_ms, i.raw?.status, i.raw?.created_ms, i.raw?.pid,
      i.ended, returned(i) ? null : i.raw?.foreground?.pid, hasUnseenBookmark(i), i.results.length, i.results[0]?.key, info?.seq, info?.since, info?.status,
      info?.pinned, panesOf.get(i.id)?.status, returned(i) ? null : programId(i.raw), i.raw?.labels?.['herdr.seen'], i.raw?.labels?.['herdr.pinned']]
  }).sort((a, b) => a[0].localeCompare(b[0]))
  const members = (pane ? [pane] : tab.members.filter(p => p.terminal).map(p => model.items.get(p.terminal)))
  const sessions = members.map(i => i?.raw)
  const safe = !unknown && !space.machine && members.length > 0 && members.length === (pane ? 1 : tab.members.length) && ![space.id, tab.id].some(id => pins[id]) &&
    sessions.every(t => t?.state === 'live' && t.created_ms && Number.isSafeInteger(t.pid) && t.pid > 1 && !pins[t.address] && t.labels?.['herdr.pinned'] !== '1' &&
      (list.some(i => i.id === t.address) || (t.program?.shell && !t.report?.app && !t.status && t.pid === t.foreground?.pid))) &&
    list.every(i => !i.ended && i.status === 'idle' && !unreadWarning(i) && !pins[i.id] &&
      !infos.get(i.id)?.pinned && infos.get(i.id)?.status === 'idle' && panesOf.get(i.id)?.status === 'idle')
  const plan = shutdownPlan(list, safe)
  // An interactive shell loop can rotate child PIDs faster than replacement
  // startup. Bind its root (identity), not each transient non-agent child,
  // for explicit closes. Agent process identity is always included in state.
  const processes = safe ? sessions.map(t => [t?.address, t?.foreground?.pid, programId(t)]) : []
  return {
    spaceId: space.id, plan, sessions, pending: members.filter(i => panesOf.get(i?.id)?.status).map(i => i.id), verified: safe,
    outsideUnread: JSON.stringify(outsideUnread), safe: safe && !outsideUnread.length && (!list.length || plan.automatic),
    replacement: keepSpaces() && tab.lastTab && (!pane || tab.members.length === 1) ? space.id : null,
    title, context, reference, reason: consequences(tab, pane),
    warnings: closeWarnings(list, unknown) + (outsideUnread.length ? ' · Closing this task also removes other unreviewed replies.' : ''),
    // Ended panes may still appear in Spaces while their Agents group is off.
    // Never offer a Review shortcut to a group that cannot show the target.
    review: reviewTarget(list.filter(i => visibleItem(i, options) && (!i.ended || i.status === 'failed' || options.show_ended))),
    archive: related.length > 0 && options.warn !== false && options.conversations === true,
    processGuard: JSON.stringify([safe, processes]),
    revision: JSON.stringify([title, context, state, unknown, keepSpaces(), plan.automatic, outsideUnread]),
    agents: list,
  }
}

// A current read receipt does not prove that earlier replies were seen.
/** @param {Record<string, any>} item */
function unreadWarning(item) {
  const t = item.raw
  // A restored record has saved bookmarks but no terminal.
  const unseen = !!t && t.turn > 0 && t.labels?.['herdr.seen'] !== String(t.turn)
  if (!item.newReply && !hasUnseenBookmark(item) && !unseen) return ''
  return hasOlderUnread(item) ? 'Check older replies in the agent conversation before closing. ' :
    'This agent has unreviewed replies. Check Inbox before closing. '
}

function terminalStamp(t) {
  return JSON.stringify([!!t, t?.created_ms, t?.pid, t?.foreground?.pid, t?.turn, t?.state, t?.status_ms])
}

// Only the sidebar can mutate bookmarks. Publish pending changes before comparing
// the dialog's revision, including when a new reply arrived in transit.
export function acknowledgeOlder(view, payload) {
  let request
  try { request = JSON.parse(decodeURIComponent(payload)) } catch { return }
  if (!request || typeof request.id !== 'string' || !(request.rev > 0)) return
  view.flush()
  const record = view.state.records[request.id]
  if (view.storageError || view.mirrorRev !== request.rev || !hasOlderUnread(record) ||
      request.stamp !== terminalStamp(terminals().find(t => t.address === request.id))) return
  const results = record.results
  record.results = [results[0]]
  view.flush()
  if (view.storageError || view.mirrorRev === -1) {
    record.results = results
    view.flush()
  }
}

// Read a disposable snapshot. No writes, navigation, terminal output or review acknowledgements.
export function inspectClose(target, load, replacing = false) {
  const state = load()
  const info = inspectTarget(target, state, replacing)
  if (!info || !state.rev || mirrorUnknown(state, target.mirrorRev)) return info
  const older = info.agents.filter(hasOlderUnread).map(i => ({ id: i.id, rev: state.rev, stamp: terminalStamp(i.raw) }))
  return { ...info, older }
}

function inspectTarget(target, state, replacing) {
  const data = { spaces: spaces(), panes: panes(), terminals: terminals(), agents: agents(), ready: false }
  // Missing core timestamps must not turn each inspection into a new completion.
  const model = snapshot(data, state, 0)
  if (target.kind === 'space') return inspectSpace(target, model, data, state)
  const tab = model.tabs.get(target.tab)
  if (!tab?.id || !tab.members.length || tab.incomplete || tabLinks(data).get(tab.id)?.hidden) return
  const hidden = state.hiddenSpaces?.includes(tab.space.id)
  if (hidden && !target.idleGuard && !target.fromChrome && !target.fromAgents) return
  if (machines().some(m => m.name === tab.space.machine && m.layout !== 'ready')) return
  // A verified replacement changes only the last-tab flag on the original target.
  if (replacing) tab.lastTab = true
  if (identity(model, tab) !== target.guard) return
  const unknown = mirrorUnknown(state, target.mirrorRev)
  if (target.idleGuard && target.kind !== 'pane') return
  if (target.kind === 'tab') {
    const info = describeClose(model, tab, null, unknown, data.agents, false, state.pins)
    if (target.initial !== foregroundGuard(model, tab, target)) info.safe = false
    return info
  }
  const item = model.items.get(target.terminal)
  if (target.kind !== 'pane' || !target.pane || item?.pane !== target.pane ||
      item.tab !== tab.id || (item.ended && !target.fromChrome)) return
  if (target.pid !== undefined && item.raw?.pid !== target.pid) return
  // From Agents the pane must still run the same agent program, not the shell it left.
  const t = item.raw
  if (target.fromAgents && (!item.agent || (t?.program?.shell && !t?.report?.app))) return
  if (target.foreground !== undefined && (t?.foreground?.pid ?? null) !== target.foreground) return
  if (target.program !== undefined && programId(t) !== target.program) return
  if (target.idleGuard) {
    if (!machines().some(m => !m.name && m.layout === 'ready')) return
    if (unknown || idleGuard(data, state, tab, item, target.fromAgents) !== target.idleGuard) return
  }
  const info = describeClose(model, tab, item, target.idleGuard ? false : unknown, data.agents, !!(target.fromAgents || target.strict), state.pins)
  if (target.initial !== foregroundGuard(model, tab, target)) info.safe = false
  if (target.fromAgents) agentNotes(info, item, tab, state, data.agents.find(a => a.address === item.id))
  else if (target.idleGuard) info.reason += ' Unsaved terminal input will be lost.'
  if (hidden && (target.idleGuard || target.fromAgents)) {
    info.context = translate({ options: layoutOptions() }, 'Hidden space') + ' · ' + info.context
    info.review = undefined
    info.archive = false
  }
  return info
}

// A pane closed from Agents: any agent, any state. Warn about unread replies and pins.
function agentNotes(info, item, tab, state, agent) {
  const native = item.raw?.labels?.['herdr.pinned'] === '1' || agent?.pinned === true
  const pins = [item.id, tab.id, tab.space.id].map(id => !!state.pins?.[id])
  // Helpers that stop with this pane: their native receipts and pins count too.
  const helpers = info.agents.filter(i => i.id !== item.id && !i.ended)
  const unread = helpers.filter(i => unreadWarning(i)).length
  const pinned = helpers.filter(i => i.raw?.labels?.['herdr.pinned'] === '1' || state.pins?.[i.id]).length
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many)
  const notes = unreadWarning(item) + (native || pins.includes(true) ? 'Pinned. ' : '') +
    (unread ? plural(unread, 'helper has', 'helpers have') + ' unreviewed replies. ' : '') +
    (pinned ? plural(pinned, 'helper is', 'helpers are') + ' pinned. ' : '')
  info.reason = notes + info.reason + ' Unsaved terminal input will be lost.'
  info.revision += JSON.stringify([notes, native, pins])
}

// Keys resolve the active target once. Buttons and menus always pass an explicit ID.
/** @param {string} command @param {Function} load */
function reviewing(node) {
  if (!node || node.hidden) return false
  if (node.id === 'review-stack' && node.active === 'review-preview') return true
  return node.children?.some(child => (node.type !== 'stack' || child.id === node.active) && reviewing(child))
}

export function closeCommand(command, load) {
  const match = /^close-(tab|pane)(?::(.+))?$/.exec(command)
  if (!match) return
  const [, kind, id] = match
  // Untargeted shortcuts belong to the visible review, never its hidden terminal.
  if (!id && reviewing(layout())) {
    try { setShared('watchdesk.git.selection', null) } catch { /* Close even when storage is full. */ }
    return run('layout.select', { stack: 'review-stack', child: 'main' })
  }
  const pane = kind === 'pane' && panes().find(p => id ? p.pane === id : p.focused)
  if (kind === 'pane' && !pane) return
  const tabId = pane ? pane.tab : id || spaces().find(s => s.active)?.tabs.find(t => t.active)?.id
  const owner = spaces().find(s => s.tabs.some(t => t.id === tabId))
  if (!owner) return
  if (pane && !pane.terminal && panes().some(p => p.tab === tabId && p.pane !== pane.pane))
    return run('pane.close', { pane: pane.pane })
  const state = load()
  const model = snapshot({ spaces: spaces(), panes: panes(), agents: agents(), terminals: terminals(), ready: false }, state, 0)
  const tab = model.tabs.get(tabId)
  if (!tab || tab.incomplete || !tab.members.length) return unavailable()
  const item = pane && model.items.get(pane.terminal)
  const replace = keepSpaces() && tab.lastTab && (!pane || tab.members.length === 1)
  if (!replace && layoutOptions().confirm_safe_close !== true) {
    const related = relatedAgents(model, tab, item)
    const info = related.length && describeClose(model, tab, item, mirrorUnknown(state, state.rev ?? -1), agents(), false, state.pins)
    if (!info || (info.safe && !info.agents.length && !info.archive))
      return pane ? run('pane.close', { pane: pane.pane }) : run('tab.close', { id: tabId })
  }
  // A lone mod pane has no terminal. Closing its tab has the same effect.
  const target = { kind: pane?.terminal ? 'pane' : 'tab', tab: tabId, pane: pane?.pane, terminal: pane?.terminal,
    guard: identity(model, tab), mirrorRev: state.rev ?? -1, fromChrome: true }
  routeClose({ ...target, initial: foregroundGuard(model, tab, target) })
}

function unavailable() {
  notify({ title: 'Close paused', body: 'Terminal layout unavailable. Try again when it finishes loading.', level: 'warning' })
}

export function requestSpaceClose(view, id) {
  const owner = spaces().find(s => s.id === id)
  if (!owner) return
  const model = snapshot({ spaces: spaces(), panes: panes(), terminals: terminals(), agents: agents(), ready: false },
    { ...view.state, records: JSON.parse(JSON.stringify(view.state?.records || {})) }, 0)
  const tabs = owner.tabs.map(t => model.tabs.get(t.id))
  if (tabs.some(t => !t || t.incomplete)) return unavailable()
  const reports = agents()
  if (!tabs.some(t => describeClose(model, t, null, false, reports, false, view.state?.pins).agents.length))
    return run('space.close', { id })
  view.flush?.()
  openClose({ kind: 'space', space: id, guard: JSON.stringify(tabs.map(t => identity(model, t))), mirrorRev: view.mirrorRev })
}

function inspectSpace(target, model, data, state) {
  const owner = data.spaces.find(s => s.id === target.space)
  if (!owner || machines().some(m => m.name === owner.machine && m.layout !== 'ready')) return
  const tabs = owner.tabs.map(t => model.tabs.get(t.id))
  if (tabs.some(t => !t || t.incomplete) || JSON.stringify(tabs.map(t => identity(model, t))) !== target.guard) return
  const unknown = mirrorUnknown(state, target.mirrorRev)
  const parts = tabs.map(t => describeClose(model, t, null, unknown, data.agents, false, state.pins))
  const list = parts.flatMap(p => p.agents)
  const plan = shutdownPlan(list, parts.every(p => p.safe))
  return { space: true, spaceId: owner.id, title: owner.name, context: owner.machine || '', reference: owner.id,
    warnings: closeWarnings(list, unknown), reason: plan.automatic
      ? 'Quit agents first ends these sessions now. Cancelling Herdr’s subsequent space confirmation will not restore them.'
      : 'All tasks in this space will close. Herdr will ask for confirmation.',
    processGuard: JSON.stringify(parts.map(p => p.processGuard)),
    revision: JSON.stringify(parts.map(p => p.revision)), agents: list, sessions: parts.flatMap(p => p.sessions),
    plan, pending: parts.flatMap(p => p.pending), verified: parts.every(p => p.verified), safe: false }
}

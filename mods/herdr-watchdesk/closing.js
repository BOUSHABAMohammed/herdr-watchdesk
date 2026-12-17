import { agents, run, layoutOptions, machines, openOverlay, panes, settings, spaces, terminals } from 'herdr'
import { keepSpaces } from './keepSpace.js'
import { translate } from './strings.js'
import { idleGuard } from './idleGuard.js'
import { tabLinks } from './archivedTabs.js'
import { snapshot, tabLabel } from './model.js'
import { visibleItem } from './rows.js'
import { describe } from './presentation.js'
import { hideTip } from './tips.js'
import { mirrorUnknown } from './storage.js'

export function closeKind(item) {
  if (item.kind === 'tab') return 'tab'
  if (!item.kind && item.pane && !item.ended) return 'pane'
}

// Bind to the native layout, including mod panes that have no row in Watchdesk.
// A replacement terminal can reuse a pane ID, even in the same tab.
export function identity(model, tab) {
  const members = tab.members.map(p => [
    p.pane, p.terminal, p.mod, model.items.get(p.terminal)?.raw?.created_ms,
  ]).sort((a, b) => a[0].localeCompare(b[0]))
  return JSON.stringify([tab.space.machine, tab.space.id, tab.id, tab.lastTab, members])
}

/** @param {string} [agentGuard] */
export function requestClose(view, item, agentGuard = undefined) {
  const kind = closeKind(item)
  const tab = kind === 'tab' ? item : view.model.tabs.get(item.tab)
  if (!kind || !tab?.id || view.temporaryTab === tab.id || view.model.archived?.has(tab.id)) return
  hideTip(view)
  view.menu = view.choice = null
  view.handle.focus()
  view.flush?.()
  const target = { kind, tab: tab.id, guard: identity(view.model, tab) }
  if (kind === 'pane') Object.assign(target, { pane: item.pane, terminal: item.id })
  if (view.mirrorRev !== undefined) target.mirrorRev = view.mirrorRev
  if (agentGuard) Object.assign(target, { idleGuard: agentGuard, fromAgents: true, mirrorRev: view.mirrorRev ?? -1 })
  openClose(target)
}

/** @param {object} target */
function openClose(target) {
  const size = globalThis.window?.viewport_size?.()
  const zoom = Number(settings().zoom) || 1
  const width = size ? Math.min(510, Math.max(1, size.width / zoom - 32)) : 510
  const height = size ? Math.min(width < 460 ? 396 : 332, Math.max(1, size.height / zoom - 32)) : 332
  openOverlay({ mod: 'herdr-watchdesk', kind: 'dialog', modal: true, width, height, props: { closeTarget: target } })
}

function relatedAgents(model, tab, pane) {
  const all = model.agents.filter(i => i.tab === tab.id)
  if (!pane || tab.members.length === 1) return all
  // Follow helpers only until their first real pane. Never include a sibling split.
  return all.filter(i => {
    const seen = new Set()
    while (i && !i.pane && i.tab === tab.id && !seen.has(i.id)) {
      seen.add(i.id)
      i = model.items.get(i.parent)
    }
    return i?.id === pane.id
  })
}

function reviewTarget(list) {
  for (const group of ['blocked', 'failed', 'done', 'working', 'idle', 'unknown']) {
    const match = list.find(i => group === 'done' ? i.newReply || i.results.length :
      i.status === group && (!i.ended || group === 'failed'))
    if (match) return { group, id: match.id }
  }
}

export function closeWarnings(list, showCounts, unknown = false) {
  const count = fn => list.filter(fn).length
  const waiting = count(i => i.status === 'blocked')
  const working = count(i => i.status === 'working' && !i.ended)
  const failed = count(i => i.status === 'failed')
  const fresh = count(i => i.newReply)
  const saved = list.reduce((n, i) => n + i.results.length, 0)
  const parts = [working + ' working', waiting + ' waiting', failed + ' failed']
  const questions = count(i => i.status === 'blocked' && i.waitKind === 'question')
  const permissions = count(i => i.status === 'blocked' && i.waitKind === 'permission')
  if (questions) parts.push('Needs input (' + questions + ')')
  if (permissions) parts.push('Needs approval (' + permissions + ')')
  if (fresh) parts.push(fresh + (fresh === 1 ? ' new reply' : ' new replies'))
  if (unknown) parts.push('Unreviewed replies unknown: the sidebar could not share its saved state. Check Inbox before closing')
  else if (showCounts) parts.push(saved + ' unreviewed')
  else if (saved) parts.push('Unreviewed replies')
  return parts.join(' · ')
}

function consequences(tab, pane) {
  const n = tab.members.length
  if (pane && n > 1) return 'Only this terminal will stop. Other panes will stay open.'
  const text = pane ? 'This is the last pane. Closing it stops its terminal and closes the tab.'
    : 'All terminals in this tab will stop. ' + n + (n === 1 ? ' pane will close.' : ' panes will close.')
  if (!tab.lastTab) return text
  return text + (keepSpaces() ? ' A fresh terminal will keep this space open.' : ' This also closes the space.')
}

function describeClose(model, tab, pane, unknown) {
  const list = relatedAgents(model, tab, pane)
  const options = layoutOptions()
  const space = tab.space
  const path = pane?.cwd || space.location?.path || tab.preview?.cwd
  const title = pane ? describe(pane, model).title : tabLabel(tab)
  const context = [space.name, pane && tabLabel(tab), space.machine, path].filter(Boolean).join('  /  ')
  const reference = [space.id, tab.id, pane?.pane].filter(Boolean).join('  /  ')
  const state = list.map(i => [i.id, i.status, i.waitKind, i.newReply, i.raw?.turn, i.raw?.status_ms,
    i.ended, i.raw?.foreground?.pid, i.results.length, i.results[0]?.key]).sort((a, b) => a[0].localeCompare(b[0]))
  return {
    replacement: keepSpaces() && tab.lastTab && (!pane || tab.members.length === 1) ? space.id : null,
    title, context, reference, reason: consequences(tab, pane),
    warnings: closeWarnings(list, options.review_rows !== false, unknown),
    review: reviewTarget(list.filter(i => visibleItem(i, options))), archive: list.length > 0 && options.warn !== false && options.conversations === true,
    revision: JSON.stringify([title, context, state, unknown, keepSpaces()]),
  }
}

// Warn even when the sidebar hides reply counts or Herdr has already marked a turn seen.
/** @param {Record<string, any>} item */
function unreadWarning(item) {
  const t = item.raw
  const unseen = t.turn > 0 && t.labels?.['herdr.seen'] !== String(t.turn)
  if (!item.newReply && !item.results.length && !unseen) return ''
  return 'This agent has unreviewed replies. Check Inbox before closing. '
}

// Read a disposable snapshot. No writes, navigation, terminal output or review acknowledgements.
export function inspectClose(target, load, replacing = false) {
  const data = { spaces: spaces(), panes: panes(), terminals: terminals(), agents: agents(), ready: false }
  // Missing core timestamps must not turn each inspection into a new completion.
  const state = load()
  const model = snapshot(data, state, 0)
  const tab = model.tabs.get(target.tab)
  if (!tab?.id || !tab.members.length || tab.incomplete || tabLinks(data).get(tab.id)?.hidden) return
  const hidden = state.hiddenSpaces?.includes(tab.space.id)
  if (hidden && !target.idleGuard && !target.fromChrome) return
  if (machines().some(m => m.name === tab.space.machine && m.layout !== 'ready')) return
  // A verified replacement changes only the last-tab flag on the original target.
  if (replacing) tab.lastTab = true
  if (identity(model, tab) !== target.guard) return
  const unknown = mirrorUnknown(state, target.mirrorRev)
  if (target.idleGuard && target.kind !== 'pane') return
  if (target.kind === 'tab') return describeClose(model, tab, null, unknown)
  const item = model.items.get(target.terminal)
  if (target.kind !== 'pane' || !target.pane || item?.pane !== target.pane ||
      item.tab !== tab.id || item.ended) return
  if (target.idleGuard) {
    if (!machines().some(m => !m.name && m.layout === 'ready')) return
    if (unknown || idleGuard(data, state, tab, item, target.fromAgents) !== target.idleGuard) return
    const info = describeClose(model, tab, item, false)
    if (hidden) info.context = translate({ options: layoutOptions() }, 'Hidden space') + ' · ' + info.context
    const warning = target.fromAgents ? unreadWarning(item) : ''
    info.reason = warning + info.reason + ' Unsaved terminal input will be lost.'
    if (warning) info.revision += warning
    if (hidden) { info.review = undefined; info.archive = false }
    return info
  }
  return describeClose(model, tab, item, unknown)
}

// Keys resolve the active target once. Buttons and menus always pass an explicit ID.
/** @param {string} command @param {Function} load */
export function closeCommand(command, load) {
  const match = /^close-(tab|pane)(?::(.+))?$/.exec(command)
  if (!match) return
  const [, kind, id] = match
  const pane = kind === 'pane' && panes().find(p => id ? p.pane === id : p.focused)
  if (kind === 'pane' && !pane) return
  const tabId = pane ? pane.tab : id || spaces().find(s => s.active)?.tabs.find(t => t.active)?.id
  const owner = spaces().find(s => s.tabs.some(t => t.id === tabId))
  if (!owner) return
  if (!keepSpaces() || owner.tabs.length > 1 || (pane && owner.tabs[0].panes > 1))
    return pane ? run('pane.close', { pane: pane.pane }) : run('tab.close', { id: tabId })
  const state = load()
  const model = snapshot({ spaces: spaces(), panes: panes(), agents: agents(), terminals: terminals(), ready: false }, state, 0)
  const tab = model.tabs.get(tabId)
  if (!tab?.lastTab || tab.incomplete || !tab.members.length) return
  // A lone mod pane has no terminal. Closing its tab has the same effect.
  openClose({ kind: pane?.terminal ? 'pane' : 'tab', tab: tabId, pane: pane?.pane, terminal: pane?.terminal,
    guard: identity(model, tab), mirrorRev: state.rev ?? -1, fromChrome: true })
}

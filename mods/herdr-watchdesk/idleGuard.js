import { hasUnseenBookmark } from './history.js'

/** @typedef {Record<string, any>} Entry
 * @typedef {{agents: import('herdr').AgentInfo[], terminals: Entry[]}} Data
 * @typedef {{pins: Record<string, boolean>, hiddenSpaces: string[]}} State
 * @typedef {{space: Entry, id: string, incomplete: boolean, members: import('herdr').PaneInfo[]}} Tab */
// Herdr 0.1.21 may omit terminal.status_ms even with a valid AgentInfo.since.
// Looking at a completion keeps the original timestamp.
/** @param {number} agentSince @param {number} terminalSince */
export function idleSince(agentSince, terminalSince) {
  return Math.max(agentSince, terminalSince ?? agentSince)
}

/** @param {string} app */
function provider(app) {
  if (app === 'claude-code' || app === 'claude') return 'claude'
  if (app === 'codex' || app === 'pi') return app
}

/** @param {import('herdr').AgentInfo} a @param {import('herdr').PaneInfo} p @param {Entry} item */
function sameAgent(a, p, item) {
  const t = item.raw
  const app = provider(a.app)
  return app && provider(t.report?.app) === app && provider(item.program?.key) === app &&
    item.program.agent && !item.program.shell && (!p.app || provider(p.app) === app) &&
    Number.isSafeInteger(t.foreground?.pid) && t.foreground.pid > 0 &&
    Number.isSafeInteger(a.seq) && Number.isSafeInteger(t.turn) && t.turn >= 0
}

/** @param {import('herdr').AgentInfo} a @param {import('herdr').PaneInfo} p @param {Entry} t */
function reviewed(a, p, t) {
  if (a.status !== 'idle' || p.status !== 'idle' || t.report?.state !== t.status) return false
  if (t.turn === 0) return t.status === 'idle'
  return ['idle', 'done'].includes(t.status) && t.labels?.['herdr.seen'] === String(t.turn)
}

/** @param {Data} data @param {Tab} tab @param {Entry} item */
function protectedPane(data, tab, item) {
  if (!tab || tab.space.machine || tab.incomplete || !item.pane || item.id.includes('/') ||
      item.ended || item.parent || item.status !== 'idle' || item.raw?.state !== 'live') return true
  return data.terminals.some(x => x.parent === item.id && x.state !== 'finished')
}

// Only the manual Agents action can confirm a focused, pinned or unread pane.
/** @param {State} state @param {Tab} tab @param {Entry} item @param {import('herdr').AgentInfo} a @param {import('herdr').PaneInfo} p */
function reviewEligible(state, tab, item, a, p) {
  if (item.active || p.focused || a.focused || item.newReply || hasUnseenBookmark(item)) return false
  if (a.pinned || item.raw.labels?.['herdr.pinned'] === '1') return false
  if (!state.pins || [item.id, tab.id, tab.space.id].some(id => state.pins[id])) return false
  return reviewed(a, p, item.raw)
}

/** @param {Entry} a @param {Entry} p @param {Entry} t */
function manuallyClosable(a, p, t) {
  return [a.status, p.status, t.status, t.report?.state].every(s => s === 'idle' || s === 'done')
}

// Compare the same snapshot fields at selection, confirmation and dispatch.
/** @param {Data} data @param {State} state @param {Tab} tab @param {Entry} item */
export function idleGuard(data, state, tab, item, fromAgents = false, now = Date.now()) {
  if (protectedPane(data, tab, item)) return
  const t = item.raw
  const a = data.agents.find(x => x.address === item.id)
  const p = tab.members.find(x => x.terminal === item.id && x.pane === item.pane)
  if (!p || !a || a.pane !== item.pane || a.tab !== tab.id || a.space !== tab.space.id) return
  if (!sameAgent(a, p, item)) return
  if (fromAgents ? !manuallyClosable(a, p, t) : !reviewEligible(state, tab, item, a, p)) return
  if (!Number.isFinite(t.created_ms) || !Number.isFinite(a.since) ||
      (t.status_ms != null && !Number.isFinite(t.status_ms))) return
  const since = idleSince(a.since, t.status_ms)
  if (a.since < t.created_ms || t.created_ms <= 0 || now - since < (fromAgents ? 0 : 3600000)) return
  return JSON.stringify([item.id, a.app, t.created_ms, t.foreground.pid, t.foreground.name,
    a.seq, a.since, t.status_ms, t.status, t.turn, state.hiddenSpaces?.includes(tab.space.id)])
}

import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const cx = { focus_handle: () => ({ focus() {}, is_focused: () => false }), notify() {} }
let view, terminal, agent

beforeEach(() => {
  terminal = { address: 'a', state: 'live', program: { name: 'Codex', agent: true }, turn: 1,
    title: 'Portfolio', status: 'idle', status_ms: 1, report: { app: 'codex', state: 'idle' } }
  agent = { address: 'a', app: 'codex', status: 'idle', since: 1 }
  reset({
    spaces: [{ id: 's', name: 'portfolio', active: true, tabs: [{ id: 't', active: true, name: '1' }] }],
    panes: [{ tab: 't', pane: 'p', terminal: 'a', focused: true, cwd: '/portfolio' }],
    terminals: [terminal], agents: [agent],
    options: { banner: true, counts: true, review_rows: false, density: 'detailed' },
  })
  view = new Focus()
  view.init({}, cx)
})

function elements(tree) {
  if (typeof tree === 'string') return []
  return [tree, ...tree.childNodes.flatMap(elements)]
}
function rendered(id) {
  const tree = view.render(cx)
  return elements(tree).find((el) => el.elementId === id)
}
function text(el) {
  return typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
}
function report(status, kind) {
  terminal.status = agent.status = status
  agent.since = ++terminal.status_ms
  terminal.report = { app: 'codex', state: status, kind }
  return rendered('row2')
}

test('live Codex question, answer, resumed work and idle do not leak the red indicator or change reviews', () => {
  const start = report('working')
  assert.match(text(start), /Working/)
  const queue = view.state.records.a.results
  queue.push({ key: 'prior', title: 'An older question?', at: 1 })
  const waiting = report('blocked', 'question')
  assert.match(waiting.accessible, /Needs input/)
  const label = elements(waiting).find((el) => typeof el.text === 'string' && el.text.startsWith('Needs input'))
  assert.equal(label.tint, '#e5484d')
  assert.equal(view.counts.blocked, 1)
  assert.doesNotMatch(text(waiting), /to review/)
  assert.match(text(report('working')), /Working/)
  assert.equal(view.counts.blocked, 0)
  assert.equal(rendered('alertblocked'), undefined)
  assert.match(text(report('idle')), /Idle/)
  assert.deepEqual(view.state.records.a.results, [{ key: 'prior', title: 'An older question?', at: 1 }])
  assert.deepEqual(calls, [])
})

const actionTitle = '[!] Action Required | Implement feature'

test('queued Codex question takes priority while background work continues', () => {
  pane.options.density = 'watchdesk'
  assert.match(text(report('working')), /Working/)
  const alerts = []
  view.alert = changed => alerts.push(...changed.map(i => i.id))
  terminal.title = actionTitle
  const row = rendered('row2')
  assert.match(text(row), /Needs input/)
  assert.equal(spinners(row).length, 0)
  assert.equal(view.counts.working, 0)
  assert.equal(view.counts.blocked, 1)
  assert.equal(view.inboxCount, 1)
  assert.equal(view.model.items.get('a').liveStatus, 'working')
  assert.match(text(rendered('alertblocked')), /Needs input/)
  view.state.folds.t = true
  assert.ok(elements(rendered('row1')).some(e => e.hint === 'Needs input · 1' && e.tint === '#e5484d'))
  view.state.hiddenSpaces = ['s']
  view.state.page = 'Inbox'
  const inbox = text(rendered('focus-list'))
  assert.match(inbox, /Needs input.*Inspect/)
  assert.doesNotMatch(inbox, /Quick reply/)
  assert.equal(view.list[0].id, 'group:blocked')
  assert.deepEqual(alerts, ['a'])

  // Answering need not change the turn, working timestamp or report.
  terminal.title = 'Implement feature'
  rendered('focus-list')
  assert.equal(view.inboxCount, 0)
  assert.equal(view.counts.blocked, 0)
  assert.equal(view.counts.working, 1)
  assert.equal(rendered('alertblocked'), undefined)
  assert.deepEqual(view.state.records.a.results, [])
  assert.deepEqual(calls, [])
})

test('queued Codex question stays blocked through both phases of the CLI title animation', () => {
  report('working')
  const alerts = []
  view.alert = changed => alerts.push(...changed.map(i => i.id))
  for (const phase of ['[ ! ]', '[ . ]', '[ ! ]']) {
    terminal.title = phase + ' Action Required | Implement feature'
    assert.match(text(rendered('row2')), /Needs input/)
    assert.equal(view.counts.blocked, 1)
    assert.equal(view.inboxCount, 1)
  }
  assert.deepEqual(alerts, ['a'])
  terminal.title = 'Implement feature'
  assert.match(text(rendered('row2')), /Working/)
  assert.equal(view.inboxCount, 0)
})

test('Codex action marker uses the effective live title, not a task or masked title', () => {
  report('working')
  terminal.report.task = actionTitle
  agent.title = actionTitle
  assert.match(text(rendered('row2')), /Working/)
  terminal.title = ''
  assert.match(text(rendered('row2')), /Needs input/)
  agent.title = 'Work'
  assert.match(text(rendered('row2')), /Working/)
  for (const title of ['Action Required', 'Help with [!] Action Required | task', '[!] Action Required later', 'Continue?']) {
    terminal.title = title
    assert.match(text(rendered('row2')), /Working/)
  }
  terminal.title = actionTitle
  terminal.report.app = agent.app = 'pi'
  terminal.program.name = 'Pi'
  assert.match(text(rendered('row2')), /Working/)
})

test('Codex title fallback never replaces reported approvals, failures, completion or idle', () => {
  terminal.title = actionTitle
  assert.match(text(report('working')), /Needs input/)
  assert.match(text(report('blocked', 'permission')), /Needs approval/)
  assert.match(text(report('error')), /Failed/)
  assert.match(text(report('done')), /Turn complete/)
  assert.match(text(report('idle')), /Idle/)
  terminal.state = 'finished'
  report('working')
  assert.equal(view.counts.blocked, 0)
})

test('a completed async simulation and ordinary final questions never request input', () => {
  for (const message of ['Which layout?\n- A\n- B\n- C\nSimulation prompt sent. No changes will be made.',
    'Should I continue?', 'Ready', 'No further action required.']) {
    terminal.title = message
    terminal.turn++
    report('working')
    const done = report('done')
    assert.match(text(done), /Turn complete/)
    assert.equal(view.counts.blocked, 0)
    const seen = report('idle')
    assert.match(text(seen), /Idle/)
    assert.doesNotMatch(text(seen), /Needs input/)
    assert.equal(view.counts.blocked, 0)
  }
  assert.equal(view.counts.done, 0)
  assert.deepEqual(calls, [])
})

test('reasons only qualify a current block, and approvals and errors are distinct', () => {
  assert.match(text(report('blocked', 'permission')), /Needs approval/)
  assert.match(text(report('blocked')), /Needs you/)
  terminal.report = { app: 'codex', state: 'idle', kind: 'question' }
  assert.doesNotMatch(text(rendered('row2')), /Needs input/)
  report('idle')
  terminal.report = { app: 'codex', state: 'blocked', kind: 'question' }
  assert.match(text(rendered('row2')), /Idle/)
  assert.equal(view.counts.blocked, 0)
  assert.match(text(report('error', 'question')), /Failed/)
  assert.equal(view.counts.failed, 1)
})

test('fresh terminal and agent reports win in both directions, with no stale blocker once answered', () => {
  report('working')
  Object.assign(terminal, { status: 'blocked', status_ms: 20, report: { state: 'blocked', kind: 'question' } })
  assert.match(text(rendered('row2')), /Needs input/)
  Object.assign(agent, { status: 'working', since: 30 })
  assert.match(text(rendered('row2')), /Working/)
  Object.assign(agent, { status: 'blocked', since: 35 })
  Object.assign(terminal, { status: 'idle', status_ms: 40 })
  assert.match(text(rendered('row2')), /Idle/)
  assert.equal(view.counts.blocked, 0)
  assert.deepEqual(calls, [])
})

test('live question appears in the Agents group, banner and folded counts, even on a narrow sidebar', () => {
  view.narrow = true
  report('blocked', 'question')
  view.state.folds.t = true
  const folded = rendered('row1')
  assert.ok(elements(folded).some((e) => e.hint === 'Needs input · 1' && e.tint === '#e5484d'))
  assert.match(text(rendered('alertblocked')), /Needs input/)
  view.state.page = 'Agents'
  assert.match(text(rendered('row0')), /Needs input/)
  assert.match(text(rendered('row1')), /Needs input/)
  assert.equal(view.list[0].id, 'group:blocked')
  assert.equal(view.list[0].count, 1)
  assert.deepEqual(calls, [])
})

test('a direct answer clears the wait without an intermediate working event, even with old metadata', () => {
  report('blocked', 'question')
  const stale = terminal.report
  agent.status = terminal.status = 'idle'
  agent.since = ++terminal.status_ms
  const idle = rendered('row2')
  assert.equal(terminal.report, stale)
  assert.match(text(idle), /Idle/)
  assert.equal(view.counts.blocked, 0)
  assert.equal(view.counts.done, 0)
  assert.deepEqual(calls, [])
})

test('a current question takes precedence over stale done without creating a review', () => {
  Object.assign(agent, { status: 'done', since: 10 })
  Object.assign(terminal, { status: 'blocked', status_ms: 20, report: { state: 'blocked', kind: 'question' } })
  assert.match(text(rendered('row2')), /Needs input/)
  assert.equal(view.counts.done, 0)
  report('working')
  report('done')
  report('idle')
  assert.equal(view.counts.done, 0)
  assert.equal(view.counts.blocked, 0)
})

test('mixed waits share one counter but each row keeps its actual reason', () => {
  pane.options.helpers = true
  pane.terminals.push({ address: 'b', parent: 'a', status: 'blocked', state: 'live',
    report: { state: 'blocked', kind: 'permission', app: 'claude-code' } })
  report('blocked', 'question')
  assert.equal(view.counts.blocked, 2)
  assert.match(text(rendered('alertblocked')), /Needs you · 2/)
  view.state.page = 'Agents'
  const page = rendered('focus-list')
  assert.match(text(page), /Needs you.*2/)
  assert.match(text(page), /Needs approval/)
  assert.match(text(page), /Needs input/)
  view.query = 'claude-code'
  assert.match(text(rendered('row0')), /Needs approval/)
  assert.equal(view.list[0].count, 1)
})

test('a finished or detached agent never appears as waiting based on an old report', () => {
  report('blocked', 'question')
  terminal.state = 'finished'
  const tree = rendered('focus-list')
  assert.doesNotMatch(text(tree), /Needs input/)
  assert.equal(view.counts.blocked, 0)
  Object.assign(view.state.records.a, { ended: true, status: 'blocked', results: [{ key: 'saved', at: 10 }] })
  pane.panes = []
  pane.agents = []
  pane.terminals = []
  assert.doesNotMatch(text(rendered('focus-list')), /Needs input/)
  assert.equal(view.counts.blocked, 0)
  assert.equal(view.counts.done, 0)
  assert.deepEqual(calls, [])
})

const spinners = el => elements(el).filter(child => child.asset === 'mods/workspace-chrome/spinner.svg')

function checkWorking(count, rowId = 'row1') {
  const row = rendered(rowId)
  const loaders = spinners(row)
  assert.equal(loaders.length, count ? 1 : 0)
  const badge = elements(row).find(el => el.hint === 'Working · ' + count)
  if (!count) {
    assert.ok(!elements(row).some(el => typeof el.hint === 'string' && el.hint.startsWith('Working · ')))
    return
  }
  assert.equal(badge.accessible, badge.hint)
  assert.ok(badge.childNodes.includes('●' + count))
  assert.ok(badge.childNodes.includes(loaders[0]))
  assert.equal(loaders[0].spinMs, 900)
  assert.equal(loaders[0].tint, badge.tint)
}

test('one spinner follows the working count across agents, helpers and transitions', () => {
  const helper = { address: 'helper', parent: 'a', status: 'idle' }
  pane.terminals.push(helper)
  view.state.folds.t = true
  checkWorking(0)
  report('working')
  checkWorking(1)
  helper.status = 'working'
  checkWorking(2)
  report('blocked', 'question')
  checkWorking(1)
  assert.ok(elements(rendered('row1')).some(e => e.hint === 'Needs input · 1'))
  helper.status = 'done'
  checkWorking(0)
  report('working')
  checkWorking(1)
  report('idle')
  checkWorking(0)
  Object.assign(helper, { status: 'working', state: 'finished' })
  checkWorking(0)
  assert.deepEqual(calls, [])
})

test('working animation stays with the tab counter when narrow and the agent when expanded', () => {
  const [agentLoader] = spinners(report('working'))
  assert.equal(agentLoader.spinMs, 900)
  assert.equal(spinners(rendered('row1')).length, 0)
  view.state.folds.t = true
  view.narrow = true
  checkWorking(1)
  pane.options.counts = false
  checkWorking(0)
  pane.options.counts = true
  view.state.folds.s = true
  checkWorking(1, 'row0')
  pane.options.counts = false
  checkWorking(0, 'row0')
})

test('only the lowest visible row shows working status and spins', () => {
  pane.options.density = 'watchdesk'
  const [agentLoader] = spinners(report('working'))
  assert.equal(agentLoader.spinMs, 900)
  for (const id of ['row0', 'row1']) {
    assert.equal(spinners(rendered(id)).length, 0)
    assert.ok(!elements(rendered(id)).some(e => e.hint === 'Working · 1'))
  }
  view.state.folds.t = true
  checkWorking(1)
  assert.equal(spinners(rendered('row0')).length, 0)
  view.state.folds.s = true
  checkWorking(1, 'row0')
  assert.equal(rendered('row1'), undefined)
})

test('separate panes share one animation per folded tab, independent of other tabs', () => {
  pane.spaces[0].tabs.push({ id: 'second', name: '2' })
  pane.panes.push({ tab: 't', pane: 'p2', terminal: 'b' }, { tab: 'second', pane: 'p3', terminal: 'c' })
  const peer = { address: 'b', status: 'working' }
  pane.terminals.push(peer, { address: 'c', status: 'working' })
  view.state.folds.t = view.state.folds.second = true
  report('working')
  checkWorking(2)
  assert.equal(spinners(rendered('row2')).length, 1)
  peer.status = 'idle'
  checkWorking(1)
  report('done')
  checkWorking(0)
  assert.equal(spinners(rendered('row2')).length, 1)
})

test('folded space keeps one accessible spinner until the last working agent stops', () => {
  pane.spaces[0].tabs.push({ id: 't2', name: '2' })
  pane.panes.push({ tab: 't2', pane: 'p2', terminal: 'b', cwd: '/portfolio' })
  const peer = { address: 'b', status: 'working' }
  const helper = { address: 'helper', parent: 'b', status: 'working' }
  pane.terminals.push(peer, helper)
  view.state.folds.s = true
  report('working')
  checkWorking(3, 'row0')
  report('blocked', 'question')
  checkWorking(2, 'row0')
  peer.status = 'failed'
  view.narrow = true
  checkWorking(1, 'row0')
  const labels = elements(rendered('row0')).map(e => e.accessible)
  assert.ok(labels.includes('Needs input · 1'))
  assert.ok(labels.includes('Failed · 1'))
  helper.state = 'finished'
  checkWorking(0, 'row0')
  report('working')
  checkWorking(1, 'row0')
  report('done')
  checkWorking(0, 'row0')
  pane.options.review_rows = true
  assert.ok(elements(rendered('row0')).some(e => e.accessible === '1 agent finished · Not read yet'))
  assert.deepEqual(calls, [])
})

test('folded projects deduplicate aliases and isolate same-named spaces with different paths', () => {
  pane.options.group_spaces = true
  pane.spaces.push(
    { id: 'same', name: 'portfolio', tabs: [{ id: 't2', name: '1' }] },
    { id: 'other', name: 'portfolio', tabs: [{ id: 't3', name: '1' }] },
  )
  pane.panes.push(
    { tab: 't2', pane: 'p2', terminal: 'b', cwd: '/portfolio/' },
    { tab: 't3', pane: 'p3', terminal: 'c', cwd: '/elsewhere/portfolio' },
  )
  const linked = { address: 'b', status: 'working' }
  const other = { address: 'c', status: 'idle' }
  pane.terminals.push(linked, other)
  view.state.folds.s = true
  report('working')
  assert.deepEqual(view.list.map(r => r.id), ['s', 'other'])
  checkWorking(2, 'row0')
  checkWorking(0, 'row1')
  view.state.hiddenSpaces = ['same']
  checkWorking(1, 'row0')
  view.state.hiddenSpaces = []
  linked.parent = 'a'
  checkWorking(2, 'row0')
  other.status = 'working'
  report('idle')
  checkWorking(1, 'row0')
  checkWorking(1, 'row1')
  linked.status = 'idle'
  checkWorking(0, 'row0')
  checkWorking(1, 'row1')
  view.state.folds.other = false
  checkWorking(0, 'row1')
  checkWorking(1, 'row2')
  assert.deepEqual(calls, [])
})

import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const cx = { focus_handle: () => ({ focus() {}, is_focused: () => false }), notify() {}, stop_propagation() {} }
let view

function start() {
  view = new Focus()
  view.init({}, cx)
}

beforeEach(() => {
  reset({
    options: { empty: true, counts: true, helpers: false, review_rows: false, density: 'detailed' },
    spaces: [
      { id: 'home', name: 'Portfolio', active: true, tabs: [{ id: 'work', active: true, name: '1' }] },
      { id: 's', name: 'Store', tabs: [{ id: 't', name: '3', active: true }, { id: 'u', name: '4' }] },
    ],
    panes: [], terminals: [], agents: [],
  })
  add('other', 'work', '/portfolio')
  add('a', 't')
  add('b', 't')
  add('c', 'u')
  start()
})

function add(id, tab, cwd = '/work/store') {
  pane.panes.push({ tab, terminal: id, pane: 'pane-' + id, cwd, focused: id === 'other' })
  pane.agents.push({ address: id, tab, status: 'idle', since: 1 })
  pane.terminals.push({ address: id, title: 'Discussion ' + id, status: 'idle', turn: 1, status_ms: 1 })
}

const terminal = id => pane.terminals.find(t => t.address === id)
const agent = id => pane.agents.find(t => t.address === id)
const render = () => view.render(cx)
const elements = el => typeof el === 'string' ? [] : [el, ...el.childNodes.flatMap(elements)]
const text = el => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')

function line(id) {
  const tree = render()
  const at = view.list.findIndex(r => r.id === id && !r.alias)
  assert.ok(at >= 0, id)
  return elements(tree).find(el => el.elementId === 'row' + at)
}

function report(id, status, kind) {
  const t = terminal(id)
  if (status === 'done') t.turn++
  Object.assign(t, { status, status_ms: t.status_ms + 1, report: { state: status, kind } })
  Object.assign(agent(id), { status, since: t.status_ms })
}

function badge(id, expected) {
  const row = line(id)
  const badges = elements(row).filter(el => el.elementId === 'new-reply-' + id)
  assert.equal(badges.length, expected ? 1 : 0, id)
  if (!expected) {
    assert.doesNotMatch(text(row), /\b\d+ done\b/)
    return
  }
  const label = expected === true ? 'Finished · Not read yet' : expected === 1 ? '1 agent finished · Not read yet' : expected + ' agents finished · Not read yet'
  assert.equal(text(badges[0]), expected === true ? 'Done' : expected + ' done')
  assert.equal(badges[0].accessible, label)
  assert.equal(badges[0].hint, label + ' · Click to open')
  // Nothing may follow the badge, or hover buttons would push it.
  assert.equal(row.childNodes.at(-1).elementId, 'new-reply-' + id)
  assert.ok(row.accessible.includes(label))
}

test('Watchdesk keeps completion accessible without a redundant line or a jump on read', () => {
  pane.options.density = 'watchdesk'
  view.state.folds = { s: false, t: false, u: false }
  terminal('c').parent = 'a'
  report('c', 'done')
  const done = line('c')
  assert.match(text(done), /Done/)
  assert.doesNotMatch(text(done), /Turn complete/)
  assert.match(done.accessible, /Turn complete/)
  const alias = view.list.findIndex(r => r.alias && r.id === 'c')
  assert.match(text(elements(render()).find(el => el.elementId === 'row' + alias)), /Turn complete/)
  view.state.folds.u = true
  const pill = elements(line('u')).find(el => el.elementId === 'new-reply-u')
  assert.match(pill.hint, /Opens the oldest unread reply/)
  assert.match(pill.accessible, /Opens the oldest unread reply/)
  view.state.folds.u = false
  agent('c').status = 'idle'
  assert.doesNotMatch(text(line('c')), /Turn complete|Done/)
})

test('agent disclosures precede the title even at narrow widths and on hover', () => {
  pane.options.density = 'watchdesk'
  pane.options.row_actions = 'hover'
  view.state.folds = { s: false, t: false, a: false }
  terminal('c').parent = 'a'
  for (const narrow of [false, true]) {
    view.narrow = narrow
    const parent = line('a')
    assert.match(text(parent), /▾.*Discussion a/)
    parent.hoverChange(true, cx)
    assert.match(text(line('a')), /▾.*Discussion a/)
    parent.hoverChange(false, cx)
    assert.doesNotMatch(text(line('b')), /▾|▸/)
  }
})

test('one badge per agent across tabs, folds and native consultation of one split pane', () => {
  report('a', 'done')
  report('b', 'done')
  report('c', 'done')
  badge('s', 3)
  badge('home', 0)
  assert.doesNotMatch(text(render()), /to review|Mark all|Reply ·|success/i)
  view.toggle(view.list.find(r => r.id === 's'))
  badge('s', 0)
  badge('t', 2)
  badge('u', 1)
  view.toggle(view.list.find(r => r.id === 't'))
  badge('s', 0)
  badge('t', 0)
  badge('u', 1)
  badge('a', true)
  badge('b', true)
  const records = structuredClone(view.state.records)
  // Looking at the parent space or a different pane is not a read receipt.
  pane.spaces[0].active = false
  pane.spaces[1].active = true
  pane.panes[0].focused = false
  pane.panes[2].focused = true
  badge('s', 0)
  assert.deepEqual(view.state.records, records)
  // AgentInfo changes on consultation. The core can still say done at the same timestamp.
  agent('b').status = 'idle'
  badge('b', false)
  badge('a', true)
  badge('t', 0)
  badge('s', 0)
  badge('u', 1)
  assert.deepEqual(view.state.records.b.results, records.b.results)
  report('b', 'done')
  badge('b', true)
  badge('s', 0)
  badge('t', 0)
  view.toggle(view.list.find(r => r.id === 't'))
  badge('t', 2)
  assert.equal(view.state.records.b.results.length, 2)
  agent('b').status = agent('a').status = 'idle'
  badge('t', 0)
  badge('s', 0)
  view.toggle(view.list.find(r => r.id === 's'))
  badge('s', 1)
  agent('c').status = 'idle'
  badge('s', 0)
  assert.deepEqual(calls, [])
})

test('old review entries, ended terminals and stale core states do not create new replies', () => {
  view.state.folds = { s: false, t: false }
  report('a', 'done')
  agent('a').status = 'idle'
  badge('a', false)
  assert.equal(view.state.records.a.results.length, 1)
  report('b', 'done')
  terminal('b').state = 'finished'
  badge('b', false)
  badge('s', 0)
  report('a', 'working')
  report('a', 'done')
  badge('a', true)
  terminal('a').status = 'working'
  terminal('a').status_ms++
  badge('a', false)
  assert.match(text(line('a')), /Working/)
  report('a', 'blocked', 'question')
  badge('a', false)
  assert.match(text(line('a')), /Needs input/)
  report('a', 'blocked', 'permission')
  badge('a', false)
  assert.match(text(line('a')), /Needs approval/)
  report('a', 'failed')
  badge('a', false)
  badge('s', 0)
})

test('grouped project sums native owners once, ignores hidden members and separates identical names', () => {
  pane.options.group_spaces = true
  pane.spaces.push(
    { id: 'same', name: 'Store', tabs: [{ id: 'x', name: '3' }] },
    { id: 'distinct', name: 'Store', tabs: [{ id: 'y', name: '3' }] },
  )
  add('d', 'x', '/work/store/')
  add('e', 'y', '/another/store')
  terminal('d').parent = 'a'
  report('a', 'done')
  report('d', 'done')
  badge('s', 2)
  badge('distinct', 0)
  view.state.folds.s = false
  badge('t', 1)
  badge('x', 1)
  report('e', 'done')
  badge('distinct', 1)
  view.state.folds.s = true
  view.state.hiddenSpaces = ['same']
  badge('s', 1)
  agent('a').status = 'idle'
  badge('s', 0)
  badge('distinct', 1)
})

test('unlisted helper uses the native seen turn and can signal again without a new timestamp', () => {
  view.state.folds = { s: false, t: false }
  const helper = { address: 'h', parent: 'a', status: 'done', turn: 7, labels: { 'herdr.seen': '6' } }
  pane.terminals.push(helper)
  badge('h', true)
  badge('t', 0)
  helper.labels['herdr.seen'] = '7'
  render()
  assert.ok(!view.list.some(r => r.id === 'h'))
  badge('s', 0)
  helper.turn++
  badge('h', true)
  badge('s', 0)
  view.state.folds.a = true
  badge('a', 1)
  elements(line('a')).find(el => el.elementId === 'new-reply-a').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['terminal.peek', { terminal: 'h' }]])
  badge('t', 0)
  report('a', 'done')
  badge('a', 2)
  view.query = 'h'
  badge('h', true)
  badge('a', true)
  badge('t', 0)
  assert.equal(view.state.records.h.results.length, 2)
})

test('a folded helper does not replace the compact parent status or count an alias', () => {
  pane.options.team_density = 'compact'
  view.state.folds = { s: false, t: false, a: true, u: true }
  terminal('c').parent = 'a'
  report('c', 'done')
  report('a', 'working')
  badge('a', 0)
  badge('u', 1)
  pane.terminals.push({ address: 'h', parent: 'a', status: 'done', turn: 1 })
  badge('a', 1)
  assert.match(text(line('a')), /Working/)
  report('a', 'blocked', 'question')
  badge('a', 1)
  assert.match(text(line('a')), /Needs input/)
})

test('compact cross-task aliases show plain completion status without a duplicate badge', () => {
  pane.options.team_density = 'compact'
  view.state.folds = { s: false, t: false, a: false, u: false }
  terminal('c').parent = 'a'
  report('c', 'done')
  const tree = elements(render())
  const index = view.list.findIndex(r => r.alias && r.id === 'c')
  const alias = tree.find(e => e.elementId === 'row' + index)
  assert.match(text(alias), /Done/)
  assert.equal(tree.filter(e => e.elementId === 'new-reply-c').length, 1)
})

test('only folded Spaces branches summarize visible activity, including mixed folds', () => {
  report('a', 'working')
  report('b', 'blocked', 'question')
  report('c', 'failed')
  for (const density of ['watchdesk', 'detailed', 'compact']) {
    pane.options.density = density
    view.state.folds = { s: true, t: true, u: true }
    assert.match(text(line('s')), /\?1.*!1.*●1/)
    view.state.folds.s = false
    assert.doesNotMatch(text(line('s')), /[?!●]1/)
    assert.match(text(line('t')), /\?1.*●1/)
    assert.match(text(line('u')), /!1/)
    view.state.folds.t = false
    assert.doesNotMatch(text(line('t')), /[?●]1|1 working|1 waiting/)
    assert.match(text(line('u')), /!1/)
    assert.match(text(line('b')), /Needs input/)
  }
})

test('hidden workers roll up once through hidden parents, never through cross-task aliases', () => {
  pane.options.density = 'watchdesk'
  view.state.folds = { s: false, t: false, u: true }
  pane.terminals.push({ address: 'h', parent: 'a', status: 'working' },
    { address: 'nested', parent: 'h', status: 'working' })
  terminal('c').parent = 'a'
  report('c', 'working')
  assert.match(text(line('a')), /●2/)
  view.query = 'Discussion a'
  assert.match(text(line('a')), /●2/)
  view.query = ''
  assert.doesNotMatch(text(line('t')), /●\d/)
  assert.match(text(line('u')), /●1/)
  view.state.folds.a = true
  assert.match(text(line('a')), /●2/)
  view.state.folds.t = true
  assert.match(text(line('t')), /●2/)
  view.state.folds.s = true
  assert.match(text(line('s')), /●3/)
  view.state.folds = { s: false, t: false, a: false }
  pane.options.helpers = true
  assert.doesNotMatch(text(line('a')), /●\d/)
  assert.match(text(line('nested')), /Working/)
})

test('a folded parent keeps a cross-task alert when its native space is hidden', () => {
  terminal('other').parent = 'a'
  report('other', 'blocked', 'permission')
  view.state.folds = { s: false, t: false, a: true, home: true }
  assert.match(text(line('home')), /◆1/)
  assert.doesNotMatch(text(line('a')), /◆1/)
  view.state.hiddenSpaces = ['home']
  assert.match(text(line('a')), /◆1/)
  view.state.folds.s = true
  assert.match(text(line('s')), /◆1/)
  assert.equal(view.counts.blocked, 1)
})

test('Teams summarize only folded tasks', () => {
  view.state.page = 'Teams'
  view.state.folds['team:t'] = false
  report('a', 'done')
  report('b', 'working')
  badge('t', 0)
  badge('a', true)
  assert.doesNotMatch(text(line('t')), /1 working/)
  assert.match(text(line('b')), /Working/)
  view.state.folds['team:t'] = true
  assert.match(text(line('t')), /1 working/)
  badge('t', 1)
  assert.equal(text(line('t')).match(/1 done/g).length, 1)
  pane.options.counts = false
  assert.match(text(line('t')), /1 done/)
  view.state.folds['team:t'] = false
  badge('t', 0)
  badge('a', true)
})

test('legacy settings never re-enable the queue and only native consultation clears the badge', () => {
  pane.options.review_rows = true
  view.state.folds = { s: false, t: false }
  report('a', 'done')
  render()
  report('a', 'done')
  report('b', 'done')
  badge('t', 0)
  assert.doesNotMatch(text(line('a')), /to review/)
  badge('a', true)
  agent('a').status = 'idle'
  badge('a', false)
  badge('t', 0)
  badge('b', true)
  const stored = JSON.stringify(view.state)
  start()
  view.state = JSON.parse(stored)
  badge('a', false)
  report('a', 'done')
  badge('a', true)
  badge('t', 0)
})

test('212 px preserves working, waiting, controls and review preferences independently', () => {
  pane.zoom = 1.5
  render().resize({ width: 318 }, cx)
  report('a', 'done')
  report('b', 'working')
  report('c', 'blocked', 'permission')
  badge('s', 1)
  const space = elements(line('s'))
  assert.ok(space.some(el => el.hint === 'Needs approval · 1'))
  assert.ok(space.some(el => el.spinMs === 900))
  assert.ok(space.some(el => el.elementId === 'project-menu-s'))
  view.state.folds = { s: false, t: false }
  pane.options.counts = false
  badge('s', 0)
  badge('t', 0)
  badge('a', true)
  pane.options.review_rows = true
  badge('a', true)
  assert.doesNotMatch(text(line('a')), /to review/)
  pane.options.review_rows = false
  assert.doesNotMatch(text(line('a')), /to review/)
  view.state.page = 'Inbox'
  pane.options.counts = true
  assert.match(text(line('group:done')), /Completed.*1/)
  view.toggle(view.list.find(r => r.id === 'group:done'))
  render()
  assert.ok(!view.list.some(r => r.id === 'a'))
  view.toggle(view.list.find(r => r.id === 'group:done'))
  badge('a', true)
  assert.deepEqual(calls, [])
})

test('native read receipts survive refresh with a stale raw done and several saved replies', () => {
  view.state.folds = { s: false, t: false }
  report('a', 'done')
  render()
  report('a', 'done')
  render()
  report('b', 'done')
  terminal('b').labels = { 'herdr.seen': String(terminal('b').turn - 1) }
  badge('t', 0)
  const previous = structuredClone(view.state)
  agent('a').status = 'idle'
  start()
  view.state = structuredClone(previous)
  badge('a', false)
  badge('b', true)
  badge('s', 0)
  assert.equal(terminal('a').status, 'done')
  assert.deepEqual(view.state.records.a.results, previous.records.a.results)
  assert.equal(view.state.records.a.results.length, 2)
  // Focus navigation is queued. A request to view a pane does not prove it was seen.
  view.activate(view.list.find(r => r.id === 'b'), cx)
  badge('b', true)
  assert.deepEqual(calls, [['pane.focus', { pane: 'pane-b' }]])
  agent('b').status = 'idle'
  badge('t', 0)
  badge('s', 0)
})

test('lack of a live completion signal and a clean process exit are not new turns', () => {
  view.state.folds = { s: false, t: false }
  terminal('a').title = 'Turn complete · Ready'
  terminal('a').report = { state: 'done' }
  badge('a', false)
  Object.assign(terminal('b'), { state: 'finished', exit_code: 0 })
  badge('b', false)
  badge('t', 0)
  report('a', 'done')
  badge('a', true)
  pane.terminals = pane.terminals.filter(t => t.address !== 'a')
  pane.panes = pane.panes.filter(p => p.terminal !== 'a')
  pane.agents = pane.agents.filter(a => a.address !== 'a')
  badge('s', 0)
  assert.equal(view.state.records.a.results.length, 1)
})

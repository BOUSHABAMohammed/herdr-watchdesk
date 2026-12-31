import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, mountDialog, pane, reset, settle, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => true }),
  stop_propagation() {}, notify() {}, timer, spawn() {},
}
const hidden = 'Hidden Spaces'
let view

function start() {
  view = new Focus()
  view.init({}, cx)
  render()
}

beforeEach(() => {
  reset({
    options: { empty: true, resume: true, remember: true, review_rows: false },
    spaces: [
      { id: 'a', name: 'Design', active: true, tabs: [{ id: 'ta', active: true, name: 'Brief', named: true }] },
      { id: 'b', name: 'Design', tabs: [{ id: 'tb', name: 'Review', named: true }] },
      { id: 'remote/c', name: 'Other', machine: 'remote', tabs: [] },
    ],
    panes: [
      { terminal: 'one', tab: 'ta', pane: 'pa', cwd: '/work/design', status: 'done' },
      { terminal: 'two', tab: 'tb', pane: 'pb', cwd: '/other/design', status: 'working' },
    ],
  })
  start()
})

function find(el, id) {
  if (typeof el === 'string') return
  if (el.elementId === id) return el
  for (const child of el.childNodes) {
    const match = find(child, id)
    if (match) return match
  }
}
const render = () => view.render(cx)
const text = (el) => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const get = (id) => find(render(), id)
const key = (key, modifiers = {}) => render().keydown({ key, modifiers }, cx)
function setting(name) {
  const before = calls.length
  click('settings')
  mountDialog(Focus, view, cx).click('pick-' + name)
  calls.length = before
  render()
}
function hide(id) {
  const at = view.list.findIndex(r => r.id === id)
  get('row' + at).rightDown({}, cx)
  click('action-Hide from Spaces')
}
function click(id) {
  if (id === hidden && !get(id)) return setting(hidden)
  const target = get(id)
  assert.ok(target, id)
  let stopped = false
  target.click({ click_count: 1 }, { ...cx, stop_propagation() { stopped = true } })
  assert.ok(stopped, id + ' must not activate its parent')
  render()
}
const ids = () => view.list.filter((r) => r.i?.kind === 'space').map((r) => r.id)

function focusSpace(id) {
  const at = view.list.findIndex(r => r.id === id)
  get('row' + at).rightDown({}, cx)
  click('action-Focus on this project')
}

test('hiding the last visible member of a focused folder releases focus, including grouped rows', () => {
  pane.panes[1].cwd = '/work/design'
  render()
  focusSpace('a')
  assert.deepEqual(ids(), ['a', 'b'])
  hide('a')
  assert.deepEqual(ids(), ['b'])
  hide('b')
  assert.equal(view.state.concentrate, null)
  assert.deepEqual(ids(), ['remote/c'])
  click('view-hidden')
  click('show-all-hidden')
  pane.options.group_spaces = true
  render()
  focusSpace('a')
  hide('a')
  assert.deepEqual(ids(), ['remote/c'])
  assert.equal(view.state.concentrate, null)
})

test('single restore clears only conflicting focus; both bulk actions clear focus', () => {
  hide('b')
  focusSpace('a')
  click('view-hidden')
  click('restore-space-b')
  click('Spaces')
  assert.deepEqual(ids(), ['a', 'b', 'remote/c'])
  pane.panes[1].cwd = '/work/design'
  render()
  hide('b')
  focusSpace('a')
  click('view-hidden')
  click('restore-space-b')
  click('Spaces')
  assert.deepEqual(ids(), ['a', 'b'])
  for (const settings of [false, true]) {
    hide('b')
    if (settings) setting('Show all hidden spaces')
    else { click('view-hidden'); click('show-all-hidden') }
    assert.deepEqual(ids(), ['a', 'b', 'remote/c'])
    focusSpace('a')
  }
  assert.deepEqual(calls, [])
})

test('hidden count and unavailable message use saved IDs without rebuilding the model', () => {
  render().resize({ width: 212 }, cx)
  const model = view.model
  assert.equal(get('view-hidden'), undefined)
  hide('remote/c')
  assert.equal(text(get('view-hidden')), '1 hidden')
  assert.equal(get('view-hidden').accessible, 'View hidden spaces · 1')
  click('view-hidden')
  assert.equal(view.model, model)
  pane.spaces.pop()
  assert.match(text(get('focus-list')), /1 hidden space unavailable.*offline or closed/)
  assert.deepEqual(view.state.hiddenSpaces, ['remote/c'])
  click('show-all-hidden')
  assert.equal(get('view-hidden'), undefined)
  assert.deepEqual(view.state.hiddenSpaces, [])
})

test('double-clicking the hidden count cannot restore all spaces or forget offline IDs', () => {
  hide('b')
  hide('remote/c')
  pane.spaces.pop()
  click('view-hidden')
  get('show-all-hidden').click({ click_count: 2 }, cx)
  render()
  assert.equal(view.state.page, hidden)
  assert.deepEqual(view.state.hiddenSpaces, ['b', 'remote/c'])
  assert.deepEqual(ids(), ['b'])
})

test('duplicate labels use the same native order on both sides of a restore', () => {
  pane.spaces[2].name = 'Design'
  render()
  hide('b')
  hide('remote/c')
  assert.equal(text(get('view-hidden')), '2 hidden')
  assert.match(text(get('row0')), /Design · Space 1/)
  click('view-hidden')
  assert.match(text(get('row0')), /Design · Space 2/)
  assert.match(text(get('row1')), /Design · Space 3/)
  click('restore-space-b')
  assert.match(text(get('row0')), /Design · Space 3/)
})

test('menu and eye actions share state, restoration only changes the targeted ID', () => {
  view.state.pins.a = true
  view.state.folds.ta = true
  const { records, pins, folds } = structuredClone(view.state)
  const before = structuredClone(pane)
  get('row0').rightDown({}, cx)
  click('action-Hide from Spaces')
  hide('b')
  assert.deepEqual(ids(), ['remote/c'])
  click(hidden)
  assert.deepEqual(ids(), ['a', 'b'])
  assert.equal(view.list.length, 2)
  assert.match(text(get('row0')), /Design · Space 1.*work.*Brief/)
  assert.match(text(get('row1')), /Design · Space 2.*other.*Review/)
  click('restore-space-b')
  assert.equal(view.state.page, hidden)
  assert.deepEqual(ids(), ['a'])
  assert.deepEqual(view.state.hiddenSpaces, ['a'])
  click('Spaces')
  assert.deepEqual(ids(), ['b', 'remote/c'])
  assert.deepEqual(view.state.records, records)
  assert.deepEqual(view.state.folds, folds)
  assert.deepEqual(view.state.pins, pins)
  assert.deepEqual(pane, before)
  assert.deepEqual(calls, [])
})

test('a grouped project hides together and each original space can be restored separately', () => {
  pane.options.group_spaces = true
  pane.panes[1].cwd = '/work/design'
  hide('a')
  click(hidden)
  assert.deepEqual(ids(), ['a', 'b'])
  click('restore-space-a')
  click('Spaces')
  assert.deepEqual(view.list[0].i.children.map((t) => t.id), ['ta'])
  click(hidden)
  click('restore-space-b')
  assert.match(text(get('focus-list')), /No hidden spaces/)
  click('Spaces')
  assert.deepEqual(ids(), ['a', 'remote/c'])
  assert.deepEqual(view.list[0].i.children.map((t) => t.id), ['ta', 'tb'])
  assert.equal(view.counts.done, 1)
  assert.equal(view.counts.working, 1)
  assert.deepEqual(calls, [])
})

test('empty lists, empty hidden spaces and filters distinguish absence from no match', () => {
  click(hidden)
  assert.match(text(get('focus-list')), /No hidden spaces/)
  click('Spaces')
  for (const id of ['a', 'b', 'remote/c']) hide(id)
  assert.match(text(get('focus-list')), /No visible spaces/)
  pane.options.empty = false
  click('view-hidden')
  assert.deepEqual(ids(), ['a', 'b', 'remote/c'])
  for (const [q, matches] of [['Review', ['b']], ['/work', ['a']], ['remote', ['remote/c']], ['other', ['b', 'remote/c']], ['none', []]]) {
    view.input.set_value(q)
    view.input.fire('change', cx)
    render()
    assert.deepEqual(ids(), matches)
  }
  assert.match(text(get('focus-list')), /No matches/)
  click('clear')
  click('restore-space-remote/c')
  assert.deepEqual(view.state.hiddenSpaces, ['a', 'b'])
  click('Agents')
  assert.ok(view.list.some((r) => r.id === 'two'))
  setting('Show all hidden spaces')
  assert.equal(view.state.page, 'Spaces')
  assert.deepEqual(view.state.hiddenSpaces, [])
  assert.deepEqual(calls, [])
})

test('narrow tab strip and visibility buttons have explicit labels, selected state and keyboard access', () => {
  render().resize({ width: 212 }, cx)
  assert.equal(view.narrow, true)
  const tabs = get('top').childNodes.find((el) => el.semanticRole === 'tab_list')
  assert.deepEqual(tabs.childNodes.map((el) => el.elementId), ['Spaces', 'Agents', 'Inbox', 'Teams'])
  assert.equal(get('Spaces').isSelected, true)
  key('f10', { shift: true })
  key('up')
  key('up')
  assert.equal(view.choice, 'Hide from Spaces')
  key('enter')
  key('[')
  assert.equal(get(hidden).isSelected, true)
  const restore = get('restore-space-a')
  assert.equal(restore.semanticRole, 'button')
  assert.match(restore.accessible, /Restore to Spaces.*Design.*work/)
  assert.equal(restore.childNodes[0].asset, 'mods/herdr-watchdesk/eye.svg')
  key('enter')
  assert.equal(view.choice, 'Restore to Spaces')
  key('enter')
  assert.deepEqual(view.state.hiddenSpaces, [])
  key(']')
  assert.equal(view.state.page, 'Spaces')
  view.input.fire('focus', cx)
  key('[')
  assert.equal(view.state.page, 'Spaces')
  assert.deepEqual(calls, [])
})

test('per-space restoration survives reload and offline IDs are retained without ghost rows', (t) => {
  let saved
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem(name) { assert.equal(name, 'herdr-watchdesk.v1'); return saved },
    setItem(name, json) { assert.equal(name, 'herdr-watchdesk.v1'); saved = json },
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  pane.checking = false
  hide('b')
  hide('remote/c')
  click(hidden)
  settle(cx)
  const remote = pane.spaces.pop()
  start()
  assert.equal(view.state.page, hidden)
  assert.deepEqual(ids(), ['b'])
  click('restore-space-b')
  settle(cx)
  assert.deepEqual(JSON.parse(saved).hiddenSpaces, ['remote/c'])
  pane.spaces.push(remote)
  start()
  assert.deepEqual(ids(), ['remote/c'])
  pane.options.resume = false
  start()
  assert.equal(view.state.page, 'Spaces')
  assert.deepEqual(ids(), ['a', 'b'])
  assert.deepEqual(view.state.hiddenSpaces, ['remote/c'])
  assert.ok(calls.every(([order]) => Array.isArray(order)))
})

test('the second click of a double click never moves the next space or selects its session', () => {
  hide('a')
  hide('b')
  click(hidden)
  click('restore-space-a')
  get('restore-space-b').click({ click_count: 2 }, cx)
  assert.deepEqual(view.state.hiddenSpaces, ['b'])
  assert.deepEqual(calls, [])
})

test('row plus uses the exact space, isolates the press and leaves the footer on the active space', () => {
  const before = structuredClone(view.state.hiddenSpaces)
  const plus = get('new-tab-b')
  assert.equal(plus.semanticRole, 'button')
  assert.equal(text(plus), '+')
  assert.match(plus.hint, /New task in Design.*other/)
  assert.notEqual(plus.hint, get('new-tab-a').hint)
  assert.match(plus.accessible, /New task in Design.*\/other\/design/)
  assert.match(get('new-tab-a').accessible, /\/work\/design/)
  let stopped = false
  plus.leftDown({}, { ...cx, stop_propagation() { stopped = true } })
  assert.equal(stopped, true)
  click('new-tab-b')
  get('new-tab-b').click({ click_count: 2 }, cx)
  click('new-tab-a')
  click('new-tab-remote/c')
  click('new-tab')
  assert.deepEqual(calls, ['b', 'a', 'remote/c', 'a'].map(space => ['tab.new', { space }]))
  assert.deepEqual(view.state.hiddenSpaces, before)
  assert.equal(view.menu, null)
  hide('b')
  click(hidden)
  assert.equal(get('new-tab-b'), undefined)
  assert.ok(get('restore-space-b'))
  assert.equal(calls.length, 4)
})

test('row plus and keyboard use the active group member or first visible member, never a stale target', () => {
  pane.options.group_spaces = true
  pane.panes[1].cwd = '/work/design/'
  pane.spaces[0].active = false
  pane.spaces[1].active = true
  const stale = get('new-tab-a')
  assert.deepEqual(ids(), ['a', 'remote/c'])
  assert.match(stale.accessible, /Space 2 of 2/)
  click('new-tab-a')
  key('t')
  pane.spaces[1].active = false
  pane.spaces[2].active = true
  stale.click({}, cx) // Group target changed before the next render.
  assert.match(get('new-tab-a').accessible, /Space 1 of 2/)
  stale.click({}, cx)
  click('new-tab-a')
  view.state.hiddenSpaces = ['a']
  assert.equal(get('new-tab-a'), undefined)
  click('new-tab-b')
  const removed = get('new-tab-b')
  pane.panes[1].cwd = '/changed/design'
  removed.click({}, cx)
  pane.spaces.splice(1, 1)
  removed.click({}, cx)
  assert.deepEqual(calls, ['b', 'b', 'a', 'b'].map(space => ['tab.new', { space }]))
})

test('T is scoped to the highlighted visible space and does not repeat or intercept typing', () => {
  view.at = view.list.findIndex(r => r.id === 'b')
  const row = get('row' + view.at)
  assert.equal(row.activeDescendant, true)
  assert.match(row.accessible, /T for new task/)
  key('t')
  render().keydown({ key: 't', modifiers: {}, is_held: true }, cx)
  for (const mod of ['platform', 'control', 'alt', 'shift']) key('t', { [mod]: true })
  view.searching = true
  key('t')
  view.searching = false
  // The open menu prints T, so T runs it there too.
  key('f10', { shift: true })
  key('t')
  assert.equal(view.menu, null)
  view.at = view.list.findIndex(r => r.id === 'ta')
  key('t')
  hide('b')
  click(hidden)
  key('t')
  assert.deepEqual(calls, [['tab.new', { space: 'b' }], ['tab.new', { space: 'b' }]])
})

test('at 212 px the two controls remain separate from the wrapped counters and loader', () => {
  pane.options.group_spaces = true
  pane.zoom = 1.5
  render().resize({ width: 318 }, cx)
  pane.options.counts = pane.options.review_rows = true
  pane.panes[1].cwd = '/work/design'
  pane.terminals = [{ address: 'one', status: 'done' }, { address: 'two', status: 'working' },
    { address: 'wait', parent: 'two', status: 'blocked' }, { address: 'fail', parent: 'two', status: 'failed' }]
  view.state.folds.a = true
  const row = get('row0')
  assert.deepEqual(row.childNodes.slice(-2).map(c => c.elementId), ['project-menu-a', 'new-reply-a'])
  const title = find(row, 'space-title-a')
  const bar = title.childNodes.find(c => c.wraps === true)
  assert.ok(bar)
  assert.deepEqual(bar.childNodes.map(c => c.accessible),
    ['Needs you · 1', 'Failed · 1', 'Working · 1'])
  const working = bar.childNodes[2]
  assert.equal(working.childNodes[0].spinMs, 900)
  assert.ok(working.childNodes.includes('●1'))
  click('project-menu-a')
  click('action-New task')
  assert.deepEqual(view.state.hiddenSpaces, [])
  assert.deepEqual(calls, [['tab.new', {space:'a'}]])
})

test('same-folder spaces own separate tabs and close only by explicit native space ID', () => {
  pane.panes[1].cwd = '/work/design'
  render()
  assert.deepEqual(ids(), ['a', 'b', 'remote/c'])
  const spaces = view.list.filter(r => r.i?.kind === 'space')
  assert.deepEqual(spaces.map(r => r.i.children.map(tab => tab.id)), [['ta'], ['tb'], []])
  assert.match(text(get('row0')), /Design · Space 1/)
  click('new-tab-b')
  click('close-space-b')
  assert.deepEqual(calls[0], ['tab.new', { space: 'b' }])
  assert.equal(calls[1][0], 'overlay')
  assert.equal(calls[1][1].props.closeTarget.space, 'b') // working agent: review before native confirmation
  const stale = get('close-space-b')
  pane.spaces.splice(1, 1)
  stale.click({ click_count: 1 }, cx)
  assert.equal(calls.length, 2)
  render()
  assert.deepEqual(ids(), ['a', 'remote/c'])
})

test('folder grouping is optional and a combined row has no one-click space close', () => {
  pane.panes[1].cwd = '/work/design'
  pane.options.group_spaces = true
  assert.equal(get('close-space-a'), undefined)
  assert.deepEqual(ids(), ['a', 'remote/c'])
  pane.options.group_spaces = false
  assert.ok(get('close-space-a'))
  hide('b')
  assert.deepEqual(ids(), ['a', 'remote/c'])
  assert.deepEqual(calls, [])
})

test('New space starts a local shell at home while New tab stays in the active project', () => {
  for (const space of pane.spaces) space.active = space.id === 'remote/c'
  pane.spaces[2].tabs = [{ id: 'remote/tc', active: true }]
  pane.panes.push({ terminal: 'remote/three', tab: 'remote/tc', pane: 'remote/pc', cwd: '/srv/project' })
  click('new-space')
  click('new-tab')
  assert.deepEqual(calls, [
    ['space.new', { machine: '', folder: '/home' }],
    ['tab.new', { space: 'remote/c' }],
  ])
})

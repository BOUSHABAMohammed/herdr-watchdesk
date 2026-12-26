import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { tabLinks } = await import('../mods/herdr-watchdesk/archivedTabs.js')
const { closeCommand } = await import('../mods/herdr-watchdesk/closing.js')

test('a restored Reader stack with no document still protects the terminal on both close commands', () => {
  pane.layout = { children: [{ id: 'review-stack', type: 'stack', active: 'reader-preview' }] }
  pane.shared = { 'watchdesk.git.selection': 'keep' }
  for (const command of ['close-tab', 'close-pane']) {
    closeCommand(command, () => assert.fail('must not touch the hidden terminal'))
    assert.deepEqual(calls.at(-1), ['layout.select', { stack: 'review-stack', child: 'main' }])
    assert.equal(pane.shared['watchdesk.git.selection'], 'keep')
  }
})

test('close shortcuts leave a visible Git review without closing its hidden task or pane', () => {
  pane.layout = { children: [{ id: 'review-stack', type: 'stack', active: 'review-preview' }] }
  for (const command of ['close-tab', 'close-pane']) {
    closeCommand(command, () => assert.fail('must not touch the hidden terminal'))
    assert.deepEqual(calls.at(-1), ['layout.select', { stack: 'review-stack', child: 'main' }])
  }
})
test('sidebar navigation reveals a covered terminal before focus, without dismissing the saved review', () => {
  pane.layout = { children: [{ id: 'review-stack', type: 'stack', active: 'review-preview' }] }
  pane.shared = { 'watchdesk.git.selection': 'saved' }
  pane.options.horizontal = false
  pane.panes[1].tab = 'first'
  pane.terminals[1].status = 'blocked'
  draw()
  const select = ['layout.select', { stack: 'review-stack', child: 'main' }]
  for (const [i, command] of [
    [sidebar.model.tabs.get('first'), ['tab.select', { id: 'first' }]],
    [sidebar.model.items.get('x'), ['pane.focus', { pane: 'p0' }]],
    [sidebar.model.items.get('y'), ['pane.focus', { pane: 'p1' }]],
    [sidebar.model.tabs.get('second'), ['tab.select', { id: 'second' }]],
    [sidebar.model.roots[0], ['space.select', { id: 's' }]],
  ]) {
    calls.length = 0
    sidebar.activate({ kind: 'node', i }, cx)
    assert.deepEqual(calls, [select, command])
  }
  sidebar.change('Inbox')
  draw()
  calls.length = 0
  sidebar.activate(sidebar.list.find(r => r.i?.id === 'y'), cx)
  assert.deepEqual(calls.slice(0, 2), [select, ['pane.focus', { pane: 'p1' }]])
  assert.equal(pane.shared['watchdesk.git.selection'], 'saved')
  calls.length = 0
  sidebar.activate({ kind: 'node', i: { id: 'helper' } }, cx)
  assert.deepEqual(calls, [['terminal.peek', { terminal: 'helper' }]])
})

let sidebar, modal, focused, stopped
const cx = {
  focus_handle() {
    const handle = { focus() { focused = handle }, is_focused() { return focused === handle } }
    return handle
  },
  notify() {}, stop_propagation() { stopped++ },
}
function start() {
  const view = new Focus()
  view.init({}, cx)
  return view
}

beforeEach(() => {
  reset({
    options: { group_spaces: true, empty: true, counts: true, helpers: true, shells: true, warn: true, review_rows: false, conversations: true },
    spaces: [
      { id: 's', active: true, name: 'Store', tabs: [{ id: 'first', name: '1', active: true }, { id: 'second', name: '2' }] },
      { id: 'other', name: 'Store', tabs: [{ id: 'third', name: '1' }] },
      { id: 'same', name: 'Store', tabs: [{ id: 'fourth', name: '1' }] },
    ],
    panes: [
      { pane: 'p0', terminal: 'x', tab: 'first', name: 'Current', cwd: '/one/store', focused: true },
      { pane: 'p1', terminal: 'y', tab: 'second', name: 'Build', cwd: '/one/store' },
      { pane: 'p2', terminal: 'z', tab: 'second', name: 'Tests', cwd: '/one/store' },
      { pane: 'p3', terminal: 'w', tab: 'third', name: 'Other', cwd: '/two/store' },
      { pane: 'p4', terminal: 'g', tab: 'fourth', name: 'Merged', cwd: '/one/store' },
    ],
    terminals: [
      { address: 'x', status: 'idle' },
      { address: 'y', status: 'working', created_ms: 11 },
      { address: 'z', status: 'done', turn: 1 },
      { address: 'w', status: 'blocked', report: { state: 'blocked', kind: 'permission' } },
      { address: 'g', status: 'failed' },
      { address: 'helper', parent: 'y', status: 'blocked', report: { state: 'blocked', kind: 'question' } },
    ],
  })
  stopped = 0
  sidebar = start()
  sidebar.state.folds = { s: false, other: false, first: false, second: false, third: false, fourth: false }
})

const all = el => typeof el === 'string' ? [] : [el, ...el.childNodes.flatMap(all)]
const find = (el, id) => all(el).find(node => node.elementId === id)
const text = el => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const draw = () => sidebar.render(cx)
const dialog = () => modal.render(cx)
const press = (root, key, shift = false, is_held = false) => root.keydown({ key, modifiers: { shift }, is_held }, cx)
function click(root, id, count = 1) {
  const button = find(root, id)
  assert.ok(button, id)
  button.click({ click_count: count }, cx)
}
function mount() {
  assert.equal(calls.length, 1)
  const [name, spec] = calls[0]
  assert.equal(name, 'overlay')
  assert.equal(spec.kind, 'dialog')
  assert.equal(spec.mod, 'herdr-watchdesk')
  assert.equal(spec.modal, true)
  assert.equal(spec.at, undefined)
  pane.props = { ...structuredClone(spec.props), overlay: 'confirm' }
  modal = start()
  assert.equal(focused, modal.handle)
  const root = dialog()
  assert.equal(root.semanticRole, 'alert_dialog')
  assert.ok(find(root, 'cancel').activeDescendant)
  return root
}
function open(id) {
  click(draw(), 'close-' + id)
  return mount()
}

for (const [id, scope] of [['first', '/one/store'], ['second', '/one/store'], ['third', '/two/store'], ['fourth', '/one/store']]) {
  test('tab confirmation targets only ' + id + ' across active, inactive, grouped and homonymous projects', () => {
    const root = open('tab-' + id)
    assert.ok(text(root).includes(scope))
    assert.ok(root.accessible.includes(id))
    assert.match(text(root), /Close task\?.*Cancel Review Archive task first… Close anyway/)
    assert.match(text(root), /History is not saved automatically/)
    if (id === 'fourth' || id === 'third') assert.match(text(root), /also closes the space/)
    // A change of active tab must not redirect a pending action.
    pane.spaces[0].tabs.reverse()
    pane.spaces[0].tabs[0].active = true
    click(root, 'close')
    click(root, 'close')
    assert.deepEqual(calls.slice(1), [['close', 'confirm'], ['tab.close', { id }]])
  })
}

test('pane close stays local to the split, with the right helper but no sibling warnings', () => {
  const root = open('pane-p1')
  assert.match(text(root), /Close pane\?.*Build.*Store.*Task 2.*1 working · 1 waiting · 0 failed/)
  assert.match(text(root), /Other panes will stay open/)
  assert.doesNotMatch(text(root), /new reply|Unreviewed replies|last pane/)
  click(root, 'close')
  assert.deepEqual(calls.slice(1), [['close', 'confirm'], ['pane.close', { pane: 'p1' }]])
})

test('unread pane keeps warnings and data even when review rows or counters are off', () => {
  pane.options.counts = false
  const root = open('pane-p2')
  assert.match(text(root), /0 working · 0 waiting · 0 failed.*1 new reply.*Unreviewed replies/)
  assert.doesNotMatch(text(root), /1 unreviewed/)
  pane.options.review_rows = true
  assert.match(text(dialog()), /Unreviewed replies/)
  click(dialog(), 'cancel')
  assert.deepEqual(calls.slice(1), [['close', 'confirm']])
  assert.equal(sidebar.state.records.z.results.length, 1)
})

test('last pane warns about real tab and last native space, never escalates to tab.close', () => {
  const root = open('pane-p4')
  assert.match(text(root), /1 failed.*last pane.*closes the task.*also closes the space/)
  click(root, 'close')
  assert.deepEqual(calls.slice(1), [['close', 'confirm'], ['pane.close', { pane: 'p4' }]])
})

test('mod panes count as surviving splits and disabled archive prompt still requires a decision', () => {
  pane.panes.push({ pane: 'editor', terminal: null, tab: 'first', mod: 'files' })
  pane.options.warn = false
  const root = open('pane-p0')
  assert.match(text(root), /Other panes will stay open/)
  assert.doesNotMatch(text(root), /last pane|Archive task first/)
  press(root, 'enter')
  assert.deepEqual(calls.slice(1), [['close', 'confirm']])
})

test('review routes to the affected agent in Focus without selecting or closing a terminal', () => {
  const root = open('tab-second')
  assert.match(text(root), /1 working · 1 waiting · 0 failed.*1 new reply/)
  click(root, 'review')
  assert.deepEqual(calls.slice(1), [['close', 'confirm'], ['herdr-watchdesk.review:blocked:helper']])
  pane.props = undefined
  sidebar.command(calls.at(-1)[0].slice('herdr-watchdesk.'.length))
  draw()
  assert.equal(sidebar.state.page, 'Agents')
  assert.equal(sidebar.list[sidebar.at].id, 'helper')
  assert.equal(focused, sidebar.handle)
  assert.ok(find(draw(), 'close-pane-p1'))
  assert.equal(sidebar.state.records.z.results.length, 1)
})

test('archive first from a split opens a preview of its whole tab only', () => {
  click(open('pane-p2'), 'archive-first')
  assert.deepEqual(calls.slice(1).map(([name]) => name), ['close', 'overlay'])
  assert.deepEqual(calls.at(-1)[1].props.history, { tab: 'second' })
  assert.equal(pane.shared, undefined)
})

test('row actions do not select, toggle, or propagate, even when narrow', () => {
  pane.zoom = 1.5
  draw().resize({ width: 318 }, cx)
  sidebar.state.folds.second = true
  const root = draw()
  const row = find(root, 'row' + sidebar.list.findIndex(r => r.id === 'second'))
  const close = row.childNodes.at(-2)
  assert.equal(close.elementId, 'close-tab-second')
  assert.equal(row.childNodes.at(-1).elementId, 'new-reply-second')
  assert.equal(close.semanticRole, 'button')
  assert.equal(close.width, 26)
  assert.match(close.accessible, /Close task.*Task 2.*Store/)
  assert.doesNotMatch(close.accessible, / · X$/, 'this row does not have the keyboard')
  assert.match(close.hint, /Close task/)
  assert.ok(find(row, 'new-reply-second'))
  assert.ok(all(row).some(el => el.spinMs === 900))
  assert.ok(!find(root, 'close-pane-helper'))
  close.leftDown({}, cx)
  close.click({ click_count: 2 }, cx)
  assert.deepEqual(calls, [])
  close.click({}, cx)
  assert.equal(stopped, 3)
  assert.equal(sidebar.state.folds.second, true)
  sidebar.handle.focus()
  sidebar.at = sidebar.list.findIndex(r => r.id === 'second')
  assert.match(find(draw(), 'close-tab-second').accessible, /Close task.*Task 2.*Store.* · X$/)
  mount()
})

test('keyboard shortcut, focus cycle, held keys and Escape are safe', () => {
  draw()
  sidebar.at = sidebar.list.findIndex(r => r.id === 'z')
  press(draw(), 'x', false, true)
  assert.equal(calls.length, 0)
  press(draw(), 'x')
  const root = mount()
  press(root, 'tab')
  assert.ok(find(dialog(), 'review').activeDescendant)
  press(dialog(), 'left')
  press(dialog(), 'tab', true)
  assert.ok(find(dialog(), 'close').activeDescendant)
  press(dialog(), 'enter', false, true)
  assert.equal(calls.length, 1)
  press(dialog(), 'escape')
  assert.deepEqual(calls.slice(1), [['close', 'confirm']])
})

test('context menu, keyboard selection and dialog use the same pane target', () => {
  draw()
  sidebar.at = sidebar.list.findIndex(r => r.id === 'y')
  press(draw(), 'f10', true)
  const root = draw()
  assert.ok(find(root, 'action-Rename pane'))
  click(root, 'action-Close pane')
  assert.equal(sidebar.menu, null)
  press(mount(), 'tab', true)
  press(dialog(), 'enter')
  assert.deepEqual(calls.slice(1), [['close', 'confirm'], ['pane.close', { pane: 'p1' }]])
})

for (const [name, mutate] of [
  ['pane replaced', () => { pane.panes[1].terminal = 'different' }],
  ['terminal recreated', () => { pane.terminals[1].created_ms++ }],
  ['another pane added', () => pane.panes.push({ pane: 'mod', mod: 'files', tab: 'second' })],
  ['becomes last pane', () => pane.panes.splice(2, 1)],
  ['becomes last tab', () => pane.spaces[0].tabs.shift()],
  ['layout incomplete', () => { pane.spaces[0].tabs[1].panes = 5 }],
  ['tab moved', () => pane.spaces[1].tabs.push(pane.spaces[0].tabs.pop())],
  ['tab archived', () => {
    const link = tabLinks().get('second')
    pane.shared = { [link.key]: { archive: 'sample', anchors: link.anchors } }
  }],
]) {
  test('stale confirmation is blocked when ' + name, () => {
    const root = open('pane-p1')
    mutate()
    click(root, 'close')
    assert.equal(calls.length, 1)
    assert.match(text(dialog()), /Nothing was closed/)
    assert.ok(!find(dialog(), 'close'))
    click(dialog(), 'cancel')
    assert.deepEqual(calls.slice(1), [['close', 'confirm']])
  })
}

test('new turn before confirmation cancels the pending decision and refreshes the warning', () => {
  const root = open('tab-second')
  Object.assign(pane.terminals[1], { status: 'done', turn: 6 })
  click(root, 'close')
  assert.equal(calls.length, 1)
  assert.match(text(dialog()), /2 new replies.*activity changed/)
  assert.ok(find(dialog(), 'cancel').activeDescendant)
  click(dialog(), 'close')
  assert.deepEqual(calls.at(-1), ['tab.close', { id: 'second' }])
})

test('waiting reasons, label and reference distinguish a last pane in another checkout', () => {
  const root = open('pane-p3')
  assert.match(root.accessible, /Other.*two\/store.*p3.*Needs approval.*last pane/)
  assert.doesNotMatch(root.accessible, /Needs input/)
  assert.match(find(root, 'review').accessible, /^Review/)
  assert.match(find(root, 'archive-first').accessible, /^Archive task first/)
  assert.equal(find(root, 'close').semanticRole, 'button')
})

test('narrow window constrains the native dialog and wraps the actions at zoom', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    viewport_size: () => ({ width: 510, height: 540 }),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
  pane.zoom = 1.5
  const root = open('pane-p1')
  const spec = calls[0][1]
  assert.ok(spec.width <= 308 && spec.height <= 328)
  assert.equal(root.childNodes.at(-1).wraps, true)
  assert.match(text(root), /Needs input/)
})

// Herdr keeps one localStorage per mod and props. The dialog must not depend on the sidebar's.
function isolatedStorage(t) {
  const stores = new Map(), writes = []
  const store = () => {
    const key = JSON.stringify(pane.props ?? null)
    if (!stores.has(key)) stores.set(key, new Map())
    return stores.get(key)
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => store().get(key) ?? null,
    setItem: (key, value) => { writes.push(pane.props ?? null); store().set(key, value) },
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  return writes
}

test('review history is read from a copy and survives cancel without a write', t => {
  const writes = isolatedStorage(t)
  draw()
  pane.checking = false
  sidebar.save()
  pane.checking = true
  assert.deepEqual(writes, [null])
  const saved = JSON.stringify(sidebar.state)
  click(draw(), 'close-pane-p2')
  pane.checking = false
  pane.options.review_rows = true
  pane.terminals[2].status = 'idle'
  const root = mount()
  assert.match(text(root), /Unreviewed replies/)
  assert.ok(find(root, 'review'))
  assert.doesNotMatch(text(root), /new reply/)
  click(root, 'cancel')
  assert.equal(JSON.stringify(sidebar.state), saved)
  assert.deepEqual(writes, [null])
})

test('without the published sidebar state the dialog says counts are unknown', t => {
  isolatedStorage(t)
  click(draw(), 'close-pane-p2')
  pane.checking = false
  pane.options.review_rows = true
  pane.terminals[2].status = 'idle'
  const root = mount()
  assert.match(text(root), /Unreviewed replies unknown/)
  assert.doesNotMatch(text(root), /0 unreviewed/)
})

test('a stale mirror is never trusted when publishing the update and the marker both failed', t => {
  isolatedStorage(t)
  draw()
  pane.checking = false
  sidebar.save()
  const good = sidebar.mirrorRev
  assert.ok(good > 0)
  // A new reply arrives, but neither the mirror nor the unavailable marker can be written.
  pane.sharedError = true
  sidebar.state.records.b = { results: [{ at: 1, key: '1-1', title: 'New' }] }
  sidebar.save()
  assert.equal(sidebar.mirrorRev, -1)
  assert.ok(pane.shared['herdr-watchdesk.dialogState'].includes('"rev":' + good))
  pane.sharedError = false
  pane.checking = true
  click(draw(), 'close-pane-p2')
  pane.checking = false
  pane.options.review_rows = true
  const root = mount()
  assert.match(text(root), /Unreviewed replies unknown/)
})

test('archive-first is offered only when Local conversations is explicitly on', () => {
  delete pane.options.conversations
  let root = open('tab-second')
  assert.ok(!find(root, 'archive-first'))
  calls.length = 0
  delete pane.props
  pane.options.conversations = true
  root = open('tab-second')
  assert.ok(find(root, 'archive-first'))
})

test('no closure for stale rows, filter typing, helper-only terminals or history records', () => {
  const old = draw()
  const button = find(old, 'close-pane-p2')
  assert.ok(!find(old, 'close-pane-helper'))
  sidebar.searching = true
  sidebar.at = sidebar.list.findIndex(r => r.id === 'y')
  press(draw(), 'x')
  sidebar.searching = false
  pane.panes.splice(2, 1)
  pane.terminals[2].state = 'finished'
  assert.ok(!find(draw(), 'close-pane-p2'))
  button.click({}, cx)
  assert.deepEqual(calls, [])
})

test('an updated split cannot inherit a prior keyboard decision', () => {
  const root = open('tab-second')
  press(root, 'tab', true)
  assert.equal(modal.choice, 'close')
  pane.terminals[1].status = 'idle'
  const next = dialog()
  assert.ok(find(next, 'cancel').activeDescendant)
  press(next, 'enter')
  assert.deepEqual(calls.slice(1), [['close', 'confirm']])
})

test('hidden helpers still warn, Review targets a visible agent, and pane tools have separate hit areas', () => {
  pane.options.helpers = false
  pane.terminals[1].status = 'idle'
  pane.terminals[5].status = 'working'
  const root = draw()
  const at = sidebar.list.findIndex(r => r.id === 'y')
  const row = find(root, 'row' + at)
  const button = find(row, 'close-pane-p1')
  assert.match(button.accessible, /Build.*Task 2.*p1/)
  assert.ok(!find(find(row, 'row-title-' + at), 'close-pane-p1'))
  assert.ok(!sidebar.list.some(r => r.id === 'helper'))
  button.click({}, cx)
  const confirm = mount()
  assert.match(text(confirm), /1 working/)
  click(confirm, 'review')
  assert.deepEqual(calls.at(-1), ['herdr-watchdesk.review:idle:y'])
})

test('a close never runs once another pane changed what it would do', () => {
  for (const [id, change] of [
    ['pane-p1', () => { pane.panes = pane.panes.filter(p => p.pane !== 'p2') }], // Now the last pane.
    ['tab-first', () => { pane.panes.push({ pane: 'late', terminal: 'shell', tab: 'first' }) }],
  ]) {
    calls.length = 0
    pane.props = undefined
    sidebar = start()
    sidebar.state.folds = { s: false, first: false, second: false }
    const root = open(id)
    change()
    click(root, 'close')
    assert.deepEqual(calls.slice(1), [], id)
    assert.match(text(dialog()), /Nothing was closed/, id)
  }
})

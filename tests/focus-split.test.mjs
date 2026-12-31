import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { tabLinks } = await import('../mods/herdr-watchdesk/archivedTabs.js')
let view, stops
const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => true }),
  stop_propagation() { stops++ }, notify() {},
}
const draw = () => view.render(cx)
const nodes = el => typeof el === 'string' ? [] : [el, ...el.childNodes.flatMap(nodes)]
const find = (root, id) => nodes(root).find(el => el.elementId === id)
const control = (tab, root = draw()) => find(root, 'new-pane-' + tab)
const expected = pane => ['pane.split', { pane, direction: 'right' }]
const key = (key, modifiers = {}, is_held = false) => draw().keydown({ key, modifiers, is_held }, cx)

beforeEach(() => {
  const panes = [
    { tab: 'a', pane: 'p1', terminal: 'shell', cwd: '/one/store' },
    { tab: 'a', pane: 'p2', terminal: 'build', cwd: '/one/store', focused: true },
    { tab: 'b', pane: 'p3', terminal: 'three', cwd: '/one/store', name: 'Checkout' },
    { tab: 'b', pane: 'p4', terminal: 'four', cwd: '/one/store' },
    { tab: 'c', pane: 'p5', terminal: 'five', cwd: '/one/store/' },
    { tab: 'd', pane: 'p6', terminal: 'six', cwd: '/two/store' },
    { tab: 'lab/a', pane: 'lab/p2', terminal: 'lab/build', cwd: '/one/store' },
  ]
  reset({
    options: { group_spaces: true, empty: true, counts: true, helpers: true, shells: true, review_rows: false, conversations: true },
    machines: [{ name: null, layout: 'ready' }, { name: 'lab', layout: 'ready' }],
    spaces: [
      { id: 's', name: 'Store', active: true, tabs: [
        { id: 'a', name: '1', active: true, panes: 2 }, { id: 'b', name: '2', panes: 2 },
      ] },
      { id: 'group', name: 'Store', tabs: [{ id: 'c', name: '1', active: true }] },
      { id: 'other', name: 'Store', tabs: [{ id: 'd', name: '1', active: true }] },
      { id: 'lab/s', machine: 'lab', name: 'Store', tabs: [{ id: 'lab/a', name: '1', active: true }] },
    ],
    panes,
    terminals: panes.map((p, i) => ({
      address: p.terminal, created_ms: i + 1, turn: 1,
      status: i === 2 ? 'done' : 'working',
    })),
  })
  view = new Focus()
  view.init({}, cx)
  view.state.folds = { s: false, other: false, 'lab/s': false, b: true }
  stops = 0
})

for (const [tab, target] of [['a', 'p2'], ['b', 'p3'], ['c', 'p5'], ['d', 'p6'], ['lab/a', 'lab/p2']]) {
  test('native side-by-side split from tab ' + tab + ' targets only ' + target, () => {
    const before = structuredClone(pane)
    const button = control(tab)
    assert.ok(button)
    const state = JSON.stringify(view.state)
    button.leftDown({}, cx)
    button.click({ click_count: 1 }, cx)
    button.click({ click_count: 2 }, cx)
    assert.equal(stops, 3)
    assert.deepEqual(calls, [expected(target)])
    assert.equal(view.list[view.at].id, tab)
    assert.equal(JSON.stringify(view.state), state)
    assert.deepEqual(pane, before)
  })
}

test('a focused pane within the requested tab outranks its first pane and any global focus', () => {
  pane.panes[3].focused = true
  control('b').click({}, cx)
  assert.deepEqual(calls, [expected('p4')])
})

test('tab controls stay distinct and preserve counters, loader, reply badge, menu and close confirmation', () => {
  pane.zoom = 1.5
  draw().resize({ width: 318 }, cx)
  const root = draw()
  const index = view.list.findIndex(r => r.id === 'b')
  const row = find(root, 'row' + index)
  const button = control('b', row)
  assert.equal(row.childNodes.at(-3), button)
  assert.equal(row.childNodes.at(-2).elementId, 'close-tab-b')
  assert.equal(row.childNodes.at(-1).elementId, 'new-reply-b')
  assert.equal(button.width, 26)
  assert.equal(button.semanticRole, 'button')
  assert.equal(button.text, '+')
  assert.match(button.hint, /Split right.*Task 2/)
  assert.match(button.accessible, /Split right.*Task 2.*Store.*Checkout/)
  assert.doesNotMatch(row.accessible, /V to split|X to close/, 'another row has the keyboard')
  view.at = index
  assert.match(find(draw(), 'row' + index).accessible, /V to split right.*X to close task/)
  assert.ok(find(row, 'new-reply-b'))
  assert.ok(nodes(row).some(el => el.spinMs === 900))
  assert.ok(nodes(row).some(el => el.hint === 'Working · 1'))
  assert.ok(!find(find(row, 'row-title-' + index), 'new-pane-b'))
  assert.ok(!control('s', root) && !control('build', root))
  assert.ok(find(root, 'project-menu-s'))
  row.rightDown({}, cx)
  const menu = find(draw(), 'tab-actions-b')
  assert.ok(find(menu, 'action-Archive task…'))
  assert.ok(find(menu, 'action-Close task'))
  key('escape')
  find(draw(), 'close-tab-b').click({}, cx)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].props.closeTarget.tab, 'b')
})

test('V requires a selected tab in Spaces and ignores modifiers, search, menus and key repeats', () => {
  draw()
  view.at = view.list.findIndex(r => r.id === 'b')
  key('v', {}, true)
  for (const mod of ['platform', 'control', 'alt', 'shift']) key('v', { [mod]: true })
  view.searching = true
  key('v')
  view.searching = false
  key('f10', { shift: true })
  key('v')
  key('escape')
  assert.deepEqual(calls, [])
  key('v')
  assert.deepEqual(calls, [expected('p3')])
  view.at = 0
  key('v')
  view.state.page = 'Agents'
  key('v')
  assert.ok(!control('a'))
  assert.deepEqual(calls, [expected('p3')])
})

for (const [name, mutate] of [
  ['missing pane', () => pane.panes.splice(2, 1)],
  ['pane moved', () => { pane.panes[2].tab = 'a' }],
  ['duplicate pane ID', () => { pane.panes[0].pane = 'p3' }],
  ['replaced terminal', () => { pane.panes[2].terminal = 'other' }],
  ['terminal restarted', () => { pane.terminals[2].created_ms++ }],
  ['terminal missing', () => pane.terminals.splice(2, 1)],
  ['terminal finished', () => { pane.terminals[2].state = 'finished' }],
  ['tab moved to another space', () => pane.spaces[2].tabs.push(pane.spaces[0].tabs.pop())],
  ['incomplete layout', () => { pane.spaces[0].tabs[1].panes++ }],
  ['space hidden', () => view.state.hiddenSpaces.push('s')],
  ['layout loading', () => { pane.machines[0].layout = 'loading' }],
  ['machine list empty', () => { pane.machines = [] }],
  ['machine offline', () => { pane.machines[0].layout = 'unavailable' }],
  ['tab archived', () => {
    const link = tabLinks().get('b')
    pane.shared = { [link.key]: { archive: 'snapshot', anchors: link.anchors } }
  }],
]) {
  test('no implicit target or retry after ' + name, () => {
    const button = control('b')
    mutate()
    button.click({}, cx)
    assert.deepEqual(calls.map(([cmd]) => cmd), ['notify'])
    assert.match(calls[0][1].title, /pane/i)
  })
}

test('invalid pane ID and an empty tab never produce an implicit split', () => {
  pane.panes[2].pane = ''
  control('b').click({}, cx)
  pane.panes = pane.panes.filter(p => p.tab !== 'b')
  pane.spaces[0].tabs[1].panes = 0
  control('b').click({}, cx)
  assert.deepEqual(calls.map(([cmd]) => cmd), ['notify', 'notify'])
})

test('a mod-only tab can split its explicit native pane without inventing a terminal', () => {
  pane.panes[4] = { tab: 'c', pane: 'editor', terminal: null, mod: 'files' }
  view.state.folds.group = false
  control('c').click({}, cx)
  assert.deepEqual(calls, [expected('editor')])
})

test('synchronous native rejection notifies once and never retries with another target', () => {
  pane.splitError = true
  control('b').click({}, cx)
  assert.deepEqual(calls[0], expected('p3'))
  assert.deepEqual(calls.map(([cmd]) => cmd), ['pane.split', 'notify'])
  assert.equal(calls[1][1].level, 'error')
})

test('a stale row after filtering cannot split the tab now occupying that index', () => {
  const button = control('b')
  view.query = '/two/store'
  draw()
  button.click({}, cx)
  assert.ok(!calls.some(([name]) => name !== 'notify'))
})

test('the native preview stays pinned despite changes of global focus or pane ordering', () => {
  const button = control('b')
  pane.panes.reverse()
  pane.panes.find(p => p.pane === 'p6').focused = true
  pane.spaces[0].active = false
  pane.spaces[2].active = true
  button.click({}, cx)
  assert.deepEqual(calls, [expected('p3')])
})

test('a tab with no safe source offers a clear explanation and no fallback to active', () => {
  pane.panes = pane.panes.filter(p => p.tab !== 'b')
  const button = control('b')
  assert.match(button.hint, /unavailable/)
  assert.match(button.accessible, /unavailable.*Task 2/)
  button.click({}, cx)
  assert.deepEqual(calls.map(([name]) => name), ['notify'])
})

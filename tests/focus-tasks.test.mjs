import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, settle, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { default: Strip } = await import('../mods/herdr-watchdesk-tabs/main.js')
const { dropPlan } = await import('../mods/herdr-watchdesk/drag.js')
const { rows } = await import('../mods/herdr-watchdesk/rows.js')
const cx = { timer, focus_handle: () => ({ focus() {}, is_focused: () => true }), notify() {}, stop_propagation() {} }
const all = e => typeof e === 'string' ? [] : [e, ...e.childNodes.flatMap(all)]
const find = (el, id) => all(el).find(e => e.elementId === id)
const text = el => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const draw = () => view.render(cx)
const key = key => draw().keydown({ key, modifiers: {} }, cx)
const line = id => {
  const tree = draw()
  return find(tree, 'row' + view.list.findIndex(r => r.id === id))
}
const menu = id => {
  line(id).rightDown({}, cx)
  return find(draw(), 'pane-actions-' + id)
}
let view, task
beforeEach(() => {
  task = { id: 't', name: '1', named: false, active: true, panes: 1 }
  reset({ options: { empty: true, shells: true, guides: true, density: 'watchdesk', counts: true, conversations: true },
    machines: [{ name: null, layout: 'ready' }], platform: 'macos', layout: { children: [{ id: 'sidebar', size: { px: 300 } }] },
    spaces: [{ id: 's', name: 'Product', active: true, tabs: [task, { id: 'u', name: '2', named: false, panes: 1 }] }],
    panes: [{ pane: 'p', terminal: 'a', tab: 't', focused: true, title: 'Check colors', program: { name: 'Pi', key: 'pi', agent: true } },
      { pane: 'q', terminal: 'b', tab: 'u' }],
    terminals: [{ address: 'a', title: 'Check colors', program: { name: 'Pi', agent: true }, state: 'live', status: 'working', created_ms: 1 },
      { address: 'b', program: { name: 'zsh', shell: true }, created_ms: 2 }],
  })
  view = new Focus()
  view.init({}, cx)
  view.state.folds = { s: false, t: false, u: true }
})

test('panel width follows each space without saving stale resize frames', t => {
  const storage = new Map([['git.panel.width:b', '410']])
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value),
  } })
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage)
  const strip = new Strip()
  const paint = (id, px, hidden = false) => strip.syncPanelWidth({ id }, { size: { px }, hidden }, cx)
  paint('a', 520)
  assert.deepEqual(calls, [])
  paint('a', 520)
  paint('b', 520)
  paint('b', 520)
  assert.equal(storage.get('git.panel.width:b'), '410')
  paint('a', 520) // Return before B's resize arrives.
  paint('a', 520)
  paint('a', 410)
  assert.equal(storage.get('git.panel.width:a'), '520')
  assert.deepEqual(calls, [['layout.resize', { id: 'panel', px: 410 }], ['layout.resize', { id: 'panel', px: 520 }]])
  paint('a', 520)
  settle(cx)
  paint('a', 310, true)
  assert.equal(storage.get('git.panel.width:a'), '520')
  paint('a', 470)
  assert.equal(storage.get('git.panel.width:a'), '470')
  paint('b', 470)
  settle(cx) // A rejected resize must not replace the saved width or block later drags.
  paint('b', 470)
  assert.equal(storage.get('git.panel.width:b'), '410')
  paint('b', 435)
  assert.equal(storage.get('git.panel.width:b'), '435')
})

test('one live pane borrows its conversation title, not a permanent rename; shells keep Task N', () => {
  assert.match(text(line('a')), /Check colors/)
  assert.match(text(line('b')), /Task 2/)
  assert.deepEqual(view.list.map(r => [r.id, r.depth]), [['s', 0], ['a', 1], ['b', 1]])
  assert.equal(view.list[1].task.id, 't')
  pane.terminals[0].title = 'Change labels'
  line('a').click({}, cx)
  assert.match(text(line('a')), /Change labels/)
  assert.deepEqual(calls, [['pane.focus', { pane: 'p' }]])
  assert.equal(task.name, '1')
  assert.ok(all(line('a')).some(e => e.width === 3))
  view.query = 'task 1'
  assert.match(text(line('a')), /Change labels/)
  assert.equal(line('b'), undefined)
})

test('splitting, closing, naming and resetting change hierarchy but never derive the parent objective', () => {
  line('a').click({}, cx)
  key('v')
  assert.deepEqual(calls.at(-1), ['pane.split', { direction: 'right', pane: 'p' }])
  task.panes = 2
  pane.panes.push({ pane: 'other', tab: 't', terminal: 'c' })
  pane.terminals.push({ address: 'c', title: 'Check tests', status: 'working' })
  assert.match(text(line('t')), /Task 1/)
  assert.deepEqual(view.list.map(r => r.id), ['s', 't', 'a', 'c', 'b'])
  assert.equal(view.list[view.at].id, 'a')
  pane.panes.pop(); pane.terminals.pop()
  assert.ok(line('t'), 'incomplete snapshot must not merge')
  task.panes = 1
  assert.equal(line('t'), undefined)
  Object.assign(task, { named: true, name: 'Release' })
  assert.match(text(line('t')), /Release/)
  assert.equal(view.list.find(r => r.id === 'a').depth, 2)
  Object.assign(task, { named: false, name: '1' })
  assert.equal(line('t'), undefined)
  assert.ok(rows(view.model, view.state, view.options, '', 't').some(r => r.id === 't'))
})

test('merged menus expose task and pane actions separately and reject a stale split', () => {
  const panel = menu('a')
  for (const name of ['Rename task', 'Rename pane', 'Archive task…', 'Pin task', 'Pin pane', 'Split right', 'Split down', 'Move task to…', 'Close pane'])
    assert.ok(find(panel, 'action-' + name), name)
  find(panel, 'action-Rename task').click({}, cx)
  assert.deepEqual(calls.at(-1), ['tab.rename', { id: 't' }])
  find(menu('a'), 'action-Split down').click({}, cx)
  assert.deepEqual(calls.at(-1), ['pane.split', { direction: 'down', pane: 'p' }])
  const stale = find(menu('a'), 'action-Split right')
  pane.terminals[0].created_ms++
  stale.click({}, cx)
  assert.equal(calls.filter(([k]) => k === 'pane.split').length, 1)
})

test('a compact task on a remote machine does not offer a whole-task transfer', () => {
  pane.spaces[0].machine = 'lab'
  assert.equal(find(menu('a'), 'action-Move task to…'), undefined)
})

test('pin and reorder on merged rows use task identity, not the terminal ID', () => {
  draw()
  view.at = 2
  key('p')
  assert.equal(view.state.pins.u, true)
  assert.ok(!view.state.pins.b)
  assert.match(text(line('b')), /★ Task 2/)
  assert.equal(view.list[1].id, 'b')
  key('p')
  draw()
  const plan = dropPlan(view, view.list[2], view.list[1], false)
  assert.equal(plan.kind, 'before')
  plan.run(cx)
  assert.deepEqual(calls.at(-1), ['tab.move', { id: 'u', index: 1 }])
})

test('horizontal tasks honor explicit names and never present one split as the whole objective', () => {
  const bar = new Strip()
  bar.init({}, cx)
  const label = id => text(find(bar.render(cx), 'tab-' + id))
  assert.match(label('t'), /Check colors/)
  assert.match(label('u'), /Task 2/)
  task.panes = 2
  assert.match(label('t'), /Task 1/)
  Object.assign(task, { named: true, name: 'Pi', panes: 1 })
  assert.doesNotMatch(label('t'), /Check colors/)
  assert.match(label('t'), /Pi/)
})

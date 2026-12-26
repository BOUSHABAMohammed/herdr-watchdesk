import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, mountDialog, pane, reset, ScrollHandle } from './focus-host.mjs'
import { emptyState } from '../mods/herdr-watchdesk/model.js'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const target = 'remote/s2'
let view, cx, scrolled, loading

function find(root, id) {
  if (!root || typeof root === 'string') return
  if (root.elementId === id) return root
  for (const child of root.childNodes) {
    const match = find(child, id)
    if (match) return match
  }
}

beforeEach(() => {
  reset({
    terminal: 'remote/t', tab: 'remote/tab', pane: 'p', status: 'done',
    options: { empty: true, helpers: true, remember: true, resume: true },
    spaces: [
      { id: 's1', active: true, name: 'First', tabs: [] },
      { id: target, machine: 'remote', name: 'Second', tabs: [{ id: 'remote/tab', name: 'Work' }] },
    ],
  })
  const handle = { focus() {}, is_focused: () => false }
  cx = { notify() {}, stop_propagation() {}, focus_handle: () => handle, spawn(job) { loading = job(cx) } }
  view = Object.assign(new Focus(), {
    state: emptyState(), handle, at: 0, query: '', input: { set_value() {} },
    scroll: { scroll_to_item(index) { scrolled = index } },
    menuScroll: ScrollHandle.new(),
  })
})

function openMenu(right = false) {
  const button = find(view.render(cx), 'row1')
  if (right) button.rightDown({}, cx)
  else button.click({ click_count: 2 }, cx)
  const root = view.render(cx)
  const list = find(root, 'focus-list')
  const menu = find(root, 'space-actions-' + target)
  assert.ok(menu)
  assert.equal(list.childNodes[1].corner, 'top_left')
  assert.equal(list.childNodes[1].childNodes[1], menu)
  assert.equal(list.childNodes.length, view.list.length)
  assert.equal(scrolled, 1)
  assert.ok(!root.childNodes.some((child) => child !== list && find(child, 'action-New task')))
  return menu
}

test('a single click selects, a double click only opens the anchored menu for that space', () => {
  find(view.render(cx), 'row1').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['space.select', { id: target }]])
  const menu = openMenu()
  assert.equal(calls.length, 1)
  find(menu, 'action-New task').click({}, cx)
  assert.equal(view.menu, null)
  assert.deepEqual(calls[1], ['tab.new', { space: target }])
  assert.ok(!find(view.render(cx), 'action-New task'))
})

test('right click keeps Pin, Unpin and Rename tied to the space while the active space differs', () => {
  find(openMenu(true), 'action-Pin').click({}, cx)
  assert.equal(view.state.pins[target], true)
  assert.equal(view.menu, null)
  find(view.render(cx), 'row0').rightDown({}, cx)
  const menu = find(view.render(cx), 'space-actions-' + target)
  assert.ok(find(menu, 'action-Unpin'))
  find(menu, 'action-Rename').click({}, cx)
  assert.deepEqual(calls, [['space.rename', { id: target }]])
  assert.equal(view.menu, null)
})

test('Escape, outside press, dismiss and target removal close the menu without commands', () => {
  openMenu()
  view.render(cx).keydown({ key: 'escape' }, cx)
  assert.equal(view.menu, null)
  openMenu().outside({}, cx)
  assert.equal(view.menu, null)
  find(openMenu(), 'dismiss').click({}, cx)
  assert.equal(view.menu, null)
  openMenu()
  pane.spaces.pop()
  assert.ok(!find(view.render(cx), 'action-New task'))
  assert.equal(view.menu, null)
  assert.deepEqual(calls, [])
})

test('hiding is persisted only in Focus and reversible without closing anything', (t) => {
  const menu = openMenu()
  const before = JSON.stringify(view.state.records)
  find(menu, 'action-Hide from Spaces').click({}, cx)
  assert.equal(view.menu, null)
  assert.ok(!find(view.render(cx), 'row1'))
  assert.equal(view.model.roots.length, 2)
  assert.equal(JSON.stringify(view.state.records), before)
  assert.deepEqual(calls, [])
  let saved
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    setItem(key, value) { assert.equal(key, 'herdr-watchdesk.v1'); saved = JSON.parse(value) },
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  pane.checking = false
  view.save()
  pane.checking = true
  assert.deepEqual(saved.hiddenSpaces, [target])
  view.state = saved
  view.query = 'Second'
  view.render(cx)
  assert.equal(view.list.length, 0)
  view.query = ''
  view.state.page = 'Agents'
  view.state.folds['group:done'] = false
  view.render(cx)
  assert.ok(view.list.some((r) => r.id === 'remote/t'))
  find(view.render(cx), 'settings').click({}, cx)
  mountDialog(Focus, view, cx).click('pick-Show all hidden spaces')
  calls.length = 0
  assert.ok(find(view.render(cx), 'row1'))
  assert.deepEqual(view.state.hiddenSpaces, [])
  assert.deepEqual(calls, [])
})

async function discussionPicker() {
  find(openMenu(true), 'action-New discussion…').click({}, cx)
  assert.equal(view.menu, null)
  assert.equal(calls[0][0], 'overlay')
  assert.equal(calls[0][1].kind, 'dialog')
  pane.props = { ...calls[0][1].props, overlay: 'choice' }
  pane.available = [
    { key: 'absent', installed: false, run: ['absent'] },
    { key: 'sample', name: 'Sample', installed: true, run: ['sample', '--interactive'] },
  ]
  const picker = new Focus()
  picker.init({}, cx)
  await loading
  assert.deepEqual(calls.slice(1), [['knownAgents', { on: 'remote' }]])
  return picker.render(cx)
}

test('New discussion waits for explicit agent selection and uses the targeted machine and space', async () => {
  const picker = await discussionPicker()
  assert.ok(!find(picker, 'start-absent'))
  find(picker, 'start-sample').click({}, cx)
  assert.deepEqual(calls.slice(2), [
    ['close', 'choice'], ['tab.new', { space: target, argv: ['sample', '--interactive'] }],
  ])
})

test('Escape cancels the agent picker without starting a tab', async () => {
  const picker = await discussionPicker()
  picker.keydown({ key: 'escape' }, cx)
  assert.deepEqual(calls.slice(2), [['close', 'choice']])
})

test('a stale agent choice cannot start a tab in the active space', async () => {
  const picker = await discussionPicker()
  pane.spaces.pop()
  find(picker, 'start-sample').click({}, cx)
  assert.deepEqual(calls.slice(2), [['close', 'choice']])
})

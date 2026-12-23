import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'
import { emptyState, snapshot, totals } from '../mods/herdr-watchdesk/model.js'
import { reveal, rows } from '../mods/herdr-watchdesk/rows.js'
import { isPinned } from '../mods/herdr-watchdesk/projects.js'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { menuActions, settingsActions, openItem } = await import('../mods/herdr-watchdesk/actions.js')
const { row } = await import('../mods/herdr-watchdesk/ui.js')
let view, data

beforeEach(() => {
  reset({})
  data = { spaces: [], panes: [], agents: [], terminals: [], ready: true }
  Object.assign(pane, { spaces: data.spaces, panes: data.panes }) // Actions on a group check the live project.
  view = Object.assign(new Focus(), {
    state: emptyState(), query: '', list: [], options: { group_spaces: true, empty: true, shells: true, helpers: true },
    handle: { focus() {}, is_focused: () => false }, t: {},
    input: { set_value() {} }, scroll: { scroll_to_item() {} },
  })
})

function addSpace(id, folder, cwd, machine = null) {
  const tab = id + '-tab'
  const space = { id, name: 'app', folder, machine, tabs: [{ id: tab, name: '1', active: true }] }
  data.spaces.push(space)
  data.panes.push({ terminal: id + '-agent', pane: id + '-pane', tab, cwd, status: 'done' })
  data.terminals.push({ address: id + '-agent', title: 'Reply ' + id, status: 'done', turn: 1, status_ms: 100 })
  return space
}

function refresh() {
  view.model = snapshot(data, view.state, 100)
  return rows(view.model, view.state, view.options, '')
}

function projects() {
  return refresh().filter((r) => r.i?.kind === 'space').map((r) => r.i)
}

function action(item, label) {
  const choices = item ? menuActions(view, item) : settingsActions(view)
  const choice = choices.find(([name]) => name === label)
  assert.ok(choice, label)
  choice[1]()
}

test('hide, re-add, restore, hide the whole project and restore after reload', () => {
  addSpace('old', '/home', '/projects/app')
  action(projects()[0], 'Hide from Spaces')
  assert.equal(projects().length, 0)
  addSpace('new', '/projects/app', '/projects/app/').active = true
  assert.deepEqual(projects().map((s) => s.id), ['new'])
  assert.deepEqual(view.state.hiddenSpaces, ['old'])
  assert.equal(totals(view.model.roots).done, 2)
  action(null, 'Show all hidden spaces')
  const restored = projects()
  assert.equal(restored.length, 1)
  assert.deepEqual(restored[0].children.map((t) => t.id), ['old-tab', 'new-tab'])
  const records = JSON.stringify(view.state.records)
  action(restored[0], 'Hide from Spaces')
  view.state = JSON.parse(JSON.stringify(view.state))
  assert.equal(projects().length, 0)
  assert.deepEqual(view.state.hiddenSpaces, ['old', 'new'])
  view.state.page = 'Agents'
  view.state.folds['group:done'] = false
  assert.equal(refresh().filter((r) => r.i?.agent && r.kind === 'node').length, 2)
  action(null, 'Show all hidden spaces')
  assert.equal(projects().length, 1)
  assert.equal(JSON.stringify(view.state.records), records)
  assert.deepEqual(calls, [])
})

test('live folders outrank stale creation folders and names, including after a directory change', () => {
  addSpace('one', '/home', '/work/app')
  addSpace('two', '/work/app', '/other/app')
  addSpace('three', '/work/app', '/work/app/.').name = 'Renamed'
  const [first, second] = projects()
  assert.deepEqual(first.spaceIds, ['one', 'three'])
  assert.equal(second.id, 'two')
  assert.match(row(view, { kind: 'node', i: second, depth: 0 }, 0).accessible, /\/other\/app/)
  assert.equal(rows(view.model, view.state, view.options, 'Renamed')[0].id, 'one')
  data.panes[2].cwd = '/third/app'
  assert.equal(projects().length, 3)
})

test('same names never join unrelated paths, machines or unknown locations', () => {
  for (const [id, cwd, machine] of [
    ['a', '/one/app'], ['b', '/two/app'], ['case', '/One/app'], ['remote', '/one/app', 'other'],
    ['unknown', null], ['missing', ''], ['relative', 'app'], ['relative2', 'app'],
    ['uncertain', '/one/../one/app'], ['root', '/'], ['root2', '/'],
  ]) addSpace(id, '', cwd, machine)
  assert.equal(projects().length, data.spaces.length)
})

test('use an absolute folder fallback only without a live path and refuse mixed directories', () => {
  addSpace('a', '/one/app', null)
  addSpace('b', '/one/app/', null)
  addSpace('c', '/one/app', '/one/app')
  data.panes.push({ tab: 'c-tab', pane: 'split', terminal: 'shell', cwd: '/other/app' })
  const list = projects()
  assert.equal(list.length, 2)
  assert.deepEqual(list[0].spaceIds, ['a', 'b'])
  assert.equal(list[1].id, 'c')
})

test('grouping preserves split panes, mod tabs, helpers, replies, folds and original tab ownership', () => {
  const space = addSpace('left', '', '/one/app')
  space.tabs.push({ id: 'doc', name: 'Notes', panes: 1, settled: true })
  data.panes.push({ tab: 'doc', pane: 'doc-pane', terminal: null, mod: 'viewer' })
  data.panes.push({ tab: 'left-tab', pane: 'p2', terminal: 'shell', cwd: '/one/app' })
  data.terminals.push({ address: 'helper', parent: 'left-agent', status: 'working' })
  addSpace('right', '', '/one/app').active = true
  const source = structuredClone(data)
  view.state.folds = { left: false, 'left-tab': false, 'reviews:left-agent': false }
  view.state.pins.right = true
  const [project] = projects()
  const before = structuredClone(view.state)
  assert.deepEqual(project.children.map((tab) => tab.space.id), ['left', 'left', 'right'])
  assert.deepEqual(project.children.map((tab) => tab.id), ['left-tab', 'doc', 'right-tab'])
  assert.deepEqual(project.children[0].children.map((i) => i.id), ['left-agent', 'shell'])
  assert.equal(project.children[0].children[0].children[0].id, 'helper')
  assert.equal(totals([project]).done, 2)
  assert.equal(totals([project]).working, 1)
  assert.ok(isPinned(project, view.state))
  assert.equal(refresh().filter((r) => r.kind === 'result').length, 0)
  assert.deepEqual(view.state, before)
  assert.deepEqual(data, source)
  assert.equal(view.model.roots.length, 2)
  assert.equal(view.model.tabs.get('left-tab').space.id, 'left')
  assert.equal(calls.length, 0)
})

test('actions target the active member and original tabs, and reveal expands the displayed project', () => {
  addSpace('a', '', '/work/app')
  addSpace('b', '', '/work/app').active = true
  view.state.folds.a = true
  const [group] = projects()
  assert.equal(reveal(view.model, view.state, view.options), 'b-tab')
  assert.equal(view.state.folds.a, false)
  openItem(group)
  action(group, 'New task')
  action(group, 'New discussion…')
  action(group, 'Rename')
  openItem(group.children[0])
  openItem(group.children[1].children[0])
  assert.deepEqual(calls.map(([name]) => name), ['space.select', 'tab.new', 'overlay', 'space.rename', 'tab.select', 'pane.focus'])
  assert.deepEqual(calls.slice(0, 2), [['space.select', { id: 'b' }], ['tab.new', { space: 'b' }]])
  assert.equal(calls[2][1].props.discussionSpace, 'b')
  assert.deepEqual(calls.slice(3), [['space.rename', { id: 'b' }], ['tab.select', { id: 'a-tab' }], ['pane.focus', { pane: 'b-pane' }]])
  action(group, 'Pin')
  assert.ok(isPinned(group, view.state))
  action(group, 'Unpin')
  assert.equal(isPinned(group, view.state), false)
})

test('Windows drive and UNC paths group on the same machine and remain distinct on other hosts',()=>{
  addSpace('win1','', String.raw`C:\Users\Work Items\Démo`)
  addSpace('win2','', 'C:/Users/Work Items/Démo/')
  addSpace('remote','', 'C:/Users/Work Items/Démo/','other')
  addSpace('share1','', String.raw`\\office\source\project`)
  addSpace('share2','', String.raw`\\office\source\project\.`)
  const list=projects()
  assert.deepEqual(list.map(p=>p.spaceIds||[p.id]),[['win1','win2'],['remote'],['share1','share2']])
})

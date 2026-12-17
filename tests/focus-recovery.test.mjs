import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { transfer, reconcileUnresolved } = await import('../mods/herdr-supervisor/transfer.js')
const { default: Supervisor } = await import('../mods/herdr-supervisor/main.js')
const { readStore } = await import('../mods/herdr-supervisor/storage.js')
const { snapshot } = await import('../mods/herdr-supervisor/model.js')

let host, view, cx, now, saved, jobs
const source = () => host.spaces[0]
const paneFor = id => host.panes.find(p => p.terminal === id)
const parked = () => calls.filter(([key]) => key === 'terminal.park').map(([, p]) => p.terminal)
const core = () => calls.filter(([key]) => key === 'hc').map(([, args]) => args)
const move = () => transfer(view, cx, { addresses: ['t1'], destSpace: 'B', destTab: 'b' })

function sidebar(state) {
  return Object.assign(new Supervisor(), { state, model: { roots: [] }, options: { remember: true } })
}

function detach(id) {
  host.panes = host.panes.filter(p => p.terminal !== id)
  host.kept.delete(id)
  if (--source().tabs[0].panes === 0) source().tabs = []
}

function adopt(id, space, tab) {
  const owner = host.spaces.find(s => s.id === space)
  if (!owner.tabs.some(t => t.id === tab)) owner.tabs.push({ id: tab, panes: 0 })
  owner.tabs.find(t => t.id === tab).panes++
  host.panes.push({ pane: 'new-' + id, terminal: id, tab })
}

async function command([op, id, space, tab]) {
  if (op === 'label') {
    if (host.reject?.(id, space)) return { code: 1 }
    adopt(id, space.split('=')[1], tab.split('=')[1])
  } else if (op === 'keep') {
    if (host.failKeep) return { code: 1 }
    host.kept.add(id)
  } else if (op === 'get') {
    return { code: 0, stdout: JSON.stringify({ keep: host.kept.has(space) }) }
  } else throw Error(op)
  return { code: 0 }
}

function setup(ids) {
  host = {
    checking: false, machines: [{ name: null, layout: 'ready' }],
    spaces: [{ id: 'A', tabs: [{ id: 'a', panes: ids.length }] }, { id: 'B', tabs: [{ id: 'b', panes: 0 }] }],
    terminals: ids.map(address => ({ address, state: 'live', created_ms: 12 })),
    panes: ids.map(terminal => ({ terminal, tab: 'a', pane: 'p-' + terminal, name: 'shell' })),
    kept: new Set(ids), hc: command,
    onRun(op, args) {
      if (op === 'terminal.park' && !host.delay) detach(args.terminal)
    },
  }
  reset(host)
  const records = Object.fromEntries(ids.map(id => [id, { tab: 'a', results: [{ title: 'pending' }] }]))
  view = sidebar({ records, colors: { A: 'ansi1' }, pins: {}, folds: {}, hiddenSpaces: [] })
}

beforeEach(t => {
  now = 100
  jobs = []
  saved = null
  t.mock.method(Date, 'now', () => now)
  globalThis.localStorage = { getItem: () => saved, setItem: (_, text) => { saved = text } }
  cx = { notify() {}, sleep: async ms => { now += ms }, spawn: fn => jobs.push(fn(cx)) }
  setup(['t1'])
})

async function refresh() {
  reconcileUnresolved(view, cx)
  await Promise.all(jobs.splice(0))
}

test('late park stays protected across reload and recovers after the original timeout', async () => {
  host.delay = true
  await move()
  assert.ok(calls.some(([key, info]) => key === 'notify' && /pending.*t1/.test(info.body)))
  view = sidebar(readStore(false))
  await refresh()
  assert.deepEqual(core(), [])
  assert.ok(view.state.transferring.tabs.has('a'))
  assert.ok(view.state.transferring.spaces.has('A'))
  detach('t1')
  snapshot({ ...host, agents: [], ready: true }, view.state)
  assert.equal(view.state.records.t1.results[0].title, 'pending')
  await refresh()
  assert.equal(paneFor('t1').tab, 'a')
  assert.deepEqual(core(), [['label', 't1', 'herdr.space=A', 'herdr.tab=a'], ['keep', 't1'], ['get', '--json', 't1']])
  assert.equal(view.state.transferring, null)
  assert.deepEqual(readStore(false).pendingMoves, {})
})

test('failed relabel still enables keep, then retries once even with overlapping renders', async () => {
  host.reject = () => true
  await move()
  assert.ok(host.kept.has('t1'))
  assert.ok(view.state.pendingMoves.t1)
  host.reject = null
  reconcileUnresolved(view, cx)
  await refresh()
  assert.equal(core().filter(([op]) => op === 'label').length, 3)
  assert.equal(paneFor('t1').tab, 'a')
  assert.equal(view.state.transferring, null)
})

test('an attached but unkept terminal stays pending until keep succeeds', async () => {
  host.failKeep = true
  await move()
  assert.ok(view.state.pendingMoves.t1)
  assert.equal(paneFor('t1').tab, 'b')
  host.failKeep = false
  await refresh()
  assert.ok(host.kept.has('t1'))
  assert.equal(view.state.records.t1.tab, 'b')
  assert.equal(core().filter(([op]) => op === 'label').length, 1)
})

test('a different terminal reusing an address is never relabeled or kept', async () => {
  host.delay = true
  await move()
  detach('t1')
  host.terminals[0].created_ms++
  await refresh()
  assert.deepEqual(core(), [])
  assert.equal(view.state.transferring, null)
})

test('failure on the second pane recovers it and leaves the third untouched', async () => {
  setup(['t1', 't2', 't3'])
  host.reject = (id, dest) => id === 't2' && dest === 'herdr.space=B'
  await transfer(view, cx, { wholeTab: 'a', destSpace: 'B' })
  assert.deepEqual(parked(), ['t1', 't2'])
  assert.ok(host.spaces[1].tabs.some(t => t.id === paneFor('t1').tab))
  assert.equal(view.state.records.t1.tab, paneFor('t1').tab)
  assert.equal(paneFor('t2').tab, 'a')
  assert.ok(host.kept.has('t2'))
  assert.equal(paneFor('t3').pane, 'p-t3')
  assert.equal(view.state.transferring, null)
})

test('failed checkpoint prevents parking', async () => {
  globalThis.localStorage.setItem = () => { throw Error('full') }
  await move()
  assert.deepEqual(parked(), [])
  assert.equal(view.state.transferring, null)
})

test('a successful move clears the durable checkpoint and focuses the adopted pane', async () => {
  await move()
  assert.equal(paneFor('t1').tab, 'b')
  assert.deepEqual(readStore(false).pendingMoves, {})
  assert.deepEqual(calls.find(([op]) => op === 'pane.focus'), ['pane.focus', { pane: 'new-t1' }])
})

test('moving the last sibling leaves a detached terminal’s replies at their origin', async () => {
  setup(['t1', 't2'])
  host.reject = id => id === 't1'
  await move()
  await transfer(view, cx, { addresses: ['t2'], destSpace: 'B', destTab: 'b' })
  const savedState = readStore(false)
  assert.ok(savedState.pendingMoves.t1)
  assert.equal(savedState.records.t1.tab, 'a')
  assert.equal(savedState.records.t2.tab, 'b')
  view = sidebar(savedState)
  host.reject = null
  await refresh()
  assert.equal(paneFor('t1').tab, 'a')
  assert.equal(view.state.records.t1.results[0].title, 'pending')
})

test('temporary disconnection postpones recovery and a confirmed exit clears it', async () => {
  host.delay = true
  await move()
  const original = host.terminals.pop()
  await refresh()
  assert.ok(view.state.transferring.tabs.has('a'))
  host.terminals.push({ ...original, state: 'finished' })
  await refresh()
  assert.equal(view.state.transferring, null)
  assert.deepEqual(core(), [])
})

import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, settle, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Supervisor } = await import('../mods/herdr-supervisor/main.js')
const { snapshot } = await import('../mods/herdr-supervisor/model.js')
const { describe, short } = await import('../mods/herdr-supervisor/presentation.js')
const { review } = await import('../mods/herdr-supervisor/actions.js')
const { requestClose } = await import('../mods/herdr-supervisor/closing.js')
const { openHistory } = await import('../mods/herdr-supervisor/conversations.js')
const { MIRROR, STORE } = await import('../mods/herdr-supervisor/storage.js')

const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => false }),
  notify() {}, stop_propagation() {}, timer,
}
let view, stored, writes

const text = (el) => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const render = () => view.render(cx)

beforeEach(() => {
  reset({
    machines: [{ name: null, layout: 'ready' }],
    options: { empty: true, shells: true, helpers: true, counts: true, density: 'detailed', review_rows: true },
    spaces: [{ name: 'Store', id: 's', active: true, tabs: [{ id: 't', name: '2', active: true }] }],
    panes: [
      { pane: 'p', terminal: 'a', tab: 't', cwd: '/work/store', focused: true },
      { pane: 'q', terminal: 'b', tab: 't', cwd: '/work/store' },
    ],
    terminals: [
      { address: 'a', title: 'Checkout', status: 'working', status_ms: 100, turn: 1, program: { name: 'Codex', agent: true } },
      { address: 'b', title: 'Review', status: 'idle', status_ms: 50, program: { name: 'Claude', agent: true } },
    ],
    agents: [{ address: 'a', status: 'working', tab: 't', since: 100 }, { address: 'b', status: 'idle', tab: 't', since: 50 }],
  })
  stored = new Map()
  writes = 0
  globalThis.localStorage = {
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => { writes++; stored.set(key, value) },
  }
  view = new Supervisor()
  view.init({}, cx)
})

function finishTurn() {
  Object.assign(pane.terminals[0], { status: 'done', status_ms: 200, turn: 2 })
  Object.assign(pane.agents[0], { status: 'done', since: 200 })
  render()
}

test('snapshot reaches a fixed point, so a cached model matches a fresh one', () => {
  finishTurn()
  const data = { spaces: pane.spaces, panes: pane.panes, agents: pane.agents, terminals: pane.terminals, ready: true }
  const state = JSON.parse(JSON.stringify(view.state))
  snapshot(data, state, 1000)
  const first = JSON.stringify(state.records)
  snapshot(data, state, 5000)
  assert.equal(JSON.stringify(state.records), first)
  assert.equal(state.records.a.results.length, 1)
})

test('identical data reuses the model, and any data change rebuilds it with fresh statuses', () => {
  render()
  const model = view.modelCache.model
  render()
  assert.equal(view.modelCache.model, model)
  pane.terminals[1].status = 'blocked'
  pane.agents[1].status = 'blocked'
  const root = render()
  assert.notEqual(view.modelCache.model, model)
  assert.equal(view.model.items.get('b').status, 'blocked')
  assert.equal(view.counts.blocked, 1)
  assert.match(text(root), /Needs you/)
})

test('reviewing a reply on a cached model is never shown stale', () => {
  finishTurn()
  render()
  assert.equal(view.counts.done, 1)
  const model = view.modelCache.model
  review(view, view.model.items.get('a'))
  const root = render()
  assert.notEqual(view.modelCache.model, model)
  assert.equal(view.counts.done, 0)
  assert.equal(view.model.items.get('a').results.length, 0)
  assert.doesNotMatch(text(root), /to review/)
})

test('roles, snoozes and quiet time are refreshed on every render of a cached model', () => {
  render()
  const model = view.modelCache.model
  const key = JSON.stringify(['t', 'q', ''])
  view.state.roles = { [key]: { name: 'Reviewer', tone: 'default' } }
  assert.match(text(render()), /Reviewer/)
  delete view.state.roles[key]
  const root = render()
  assert.equal(view.modelCache.model, model)
  assert.doesNotMatch(text(root), /Reviewer/)
  assert.equal(view.model.items.get('b').role, undefined)
  assert.equal(view.model.items.get('b').aliases, undefined)
  const a = view.model.items.get('a')
  view.state.snoozes = { a: { key: '', since: a.since, until: Date.now() + 60000 } }
  render()
  view.state.snoozes.a.key = [a.status, a.waitKind, a.newReply, 1, a.since, undefined].join(':')
  render()
  assert.equal(view.model.items.get('a').postponed, true)
  view.state.snoozes.a.until = Date.now() - 1
  render()
  assert.equal(view.model.items.get('a').postponed, false)
  assert.equal(view.modelCache.model, model)
})

test('row labels are cached per model and follow the fields supervise refreshes', () => {
  render()
  const model = view.modelCache.model
  const b = model.items.get('b')
  const first = describe(b, model)
  assert.equal(describe(b, model), first)
  b.role = 'Lead'
  const renamed = describe(b, model)
  assert.notEqual(renamed, first)
  assert.equal(renamed.title, 'Lead')
  b.role = undefined
  assert.equal(describe(b, model).title, first.title)
})

// The original implementation, kept here as the reference for the fast paths.
function reference(value, limit) {
  const text = String(value || '').trim().replace(/\s+/g, ' ')
  const chars = Array.from(text)
  if (chars.length <= limit) return text
  if (/^(?:[~/\\]|[a-z]:[\\/])/i.test(text)) return '…' + chars.slice(1 - limit).join('')
  return chars.slice(0, limit - 7).join('') + '…' + chars.slice(-6).join('')
}

test('short() matches the original for paths, whitespace, surrogate pairs and lone surrogates', () => {
  const parts = ['a', 'é', ' ', '  ', '\t', '\n', '/', '\\', 'C:', '~', '😀', '👩‍💻', '\ud800', '\udc00', 'x'.repeat(7), 'ß']
  // mulberry32: every part is drawn. A plain LCG modulo a small n repeats a few low-bit values.
  let seed = 7
  const random = (n) => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return (((t ^ (t >>> 14)) >>> 0) % n)
  }
  const drawn = new Set()
  for (let n = 0; n < 4000; n++) {
    let value = ''
    for (let k = random(40); k > 0; k--) {
      const n = random(parts.length)
      drawn.add(n)
      value += parts[n]
    }
    const limit = 1 + random(60)
    assert.equal(short(value, limit), reference(value, limit), JSON.stringify([value, limit]))
    assert.equal(short(value, limit), reference(value, limit))
  }
  assert.equal(drawn.size, parts.length)
  const fixed = [
    ['😀'.repeat(30), 10], ['abc😀def😀ghi😀jkl😀mno😀', 12], ['/Users/me/😀/👩‍💻/project/src', 14],
    ['\ud800'.repeat(20), 9], ['x\udc00y'.repeat(10), 11], ['C:\\Users\\😀\\deep\\folder', 13],
    ['  spaced\t\n😀  out  ', 8], ['ß'.repeat(70), 56],
  ]
  for (const [value, limit] of fixed) {
    assert.equal(short(value, limit), reference(value, limit), JSON.stringify([value, limit]))
    assert.ok(/[\ud800-\udfff]/.test(value) || !/[\ud800-\udfff]/.test(short(value, limit)))
  }
  for (const value of [undefined, null, 0, '', 42, '/Users/me/' + 'deep/'.repeat(20)])
    assert.equal(short(value, 18), reference(value, 18))
})

test('rendering never writes storage. One queued save per burst writes and publishes it', () => {
  pane.checking = false
  render()
  render()
  render()
  assert.equal(writes, 0)
  assert.equal(pane.shared?.[MIRROR], undefined)
  settle(cx)
  assert.equal(writes, 1)
  assert.equal(JSON.stringify(JSON.parse(stored.get(STORE)).records), JSON.stringify(view.state.records))
  assert.ok(JSON.parse(pane.shared[MIRROR]).rev > 0)
  render()
  settle(cx)
  assert.equal(writes, 1)
})

function closeDialog(spec) {
  const sidebar = view
  pane.props = { ...structuredClone(spec.props), overlay: 'confirm' }
  const dialog = new Supervisor()
  dialog.init(pane.props, cx)
  const shown = text(dialog.render(cx))
  pane.props = undefined
  view = sidebar
  return shown
}

test('a helper reply reaches an open close dialog even when the render that saw it was cut short', () => {
  pane.checking = false
  pane.terminals.push({ address: 'c', parent: 'a', title: 'Helper', status: 'working', status_ms: 100, turn: 1, program: { name: 'Codex', agent: true } })
  pane.agents.push({ address: 'c', status: 'working', tab: 't', since: 100 })
  render()
  settle(cx)
  requestClose(view, view.model.tabs.get('t'))
  const [, spec] = calls.find(([name]) => name === 'overlay')
  assert.match(closeDialog(spec), /0 unreviewed/)
  // The pane-less helper finishes. The render that records its reply stops before saving.
  Object.assign(pane.terminals[2], { status: 'done', status_ms: 300, turn: 2 })
  Object.assign(pane.agents[2], { status: 'done', since: 300 })
  view.refreshRows = () => { throw Error('interrupted') }
  assert.throws(render, /interrupted/)
  delete view.refreshRows
  // The helper exits before any timer runs. The next render must publish the reply itself.
  pane.terminals.pop()
  pane.agents.pop()
  render()
  const mirror = JSON.parse(pane.shared[MIRROR])
  assert.equal(mirror.records.c.results.length, 1)
  assert.ok(mirror.rev > spec.props.closeTarget.mirrorRev)
  assert.match(closeDialog(spec), /1 unreviewed/)
  settle(cx)
})

test('close and history dialogs open after other pending changes were published', () => {
  pane.checking = false
  render()
  settle(cx)
  pane.terminals[1].status = 'blocked'
  pane.agents[1].status = 'blocked'
  render()
  assert.equal(JSON.parse(pane.shared[MIRROR]).records.b.status, 'idle')
  requestClose(view, view.model.items.get('a'))
  const mirror = JSON.parse(pane.shared[MIRROR])
  assert.equal(mirror.records.b.status, 'blocked')
  const [, spec] = calls.find(([name]) => name === 'overlay')
  assert.equal(spec.props.closeTarget.mirrorRev, mirror.rev)
  view.state.hiddenSpaces.push('other')
  openHistory(undefined, view)
  assert.deepEqual(JSON.parse(pane.shared[MIRROR]).hiddenSpaces, ['other'])
  settle(cx)
})

test('a change to the records alone rebuilds the model', () => {
  finishTurn()
  const model = view.modelCache.model
  view.state.records.a.dismissedReply = true
  render()
  assert.notEqual(view.modelCache.model, model)
  assert.equal(view.model.items.get('a').newReply, false)
})

test('closing the sidebar saves a pending change. Dialog views never save', async () => {
  pane.checking = false
  render()
  await view.close()
  assert.equal(writes, 1)
  const dialog = new Supervisor()
  pane.props = { closeTarget: { kind: 'tab', tab: 't' } }
  dialog.init(pane.props, cx)
  await dialog.close()
  assert.equal(writes, 1)
})

test('a failed save is reported after rendering and the notice is drawn', () => {
  pane.checking = false
  globalThis.localStorage.setItem = () => { throw Error('disk full') }
  let notified = 0
  render()
  settle({ ...cx, notify() { notified++ } })
  assert.match(view.storageError, /disk full/)
  assert.equal(notified, 1)
  assert.match(text(render()), /disk full|not saved|Preferences/i)
})

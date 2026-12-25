import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { calls, pane, reset, timer, settle } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Watchdesk } = await import('../mods/herdr-watchdesk/main.js')
const { settingsActions } = await import('../mods/herdr-watchdesk/actions.js')
const { closeWarnings, identity, inspectClose } = await import('../mods/herdr-watchdesk/closing.js')
const { latestOnly, hasUnseenBookmark } = await import('../mods/herdr-watchdesk/history.js')
const { MIRROR, STORE } = await import('../mods/herdr-watchdesk/storage.js')
const cx = { timer, spawn() {}, notify() {}, focus_handle: () => ({ focus() {}, is_focused: () => false }) }
const marker = { olderUnread: true, key: 'older-unread' }
const latest = { key: '200-2', at: 200, title: 'Current', end: 57, boundary: 37, hash: 9001, codexCwd: '/latest' }

function start(t) {
  const results = [latest, ...Array.from({ length: 5000 }, (_, i) => ({ key: String(i), title: 'Old detail', seen: i !== 4999 }))]
  const record = { name: 'Builder', tab: 'tb', status: 'idle', results, done: true, stamp: 2 }
  const stored = new Map([[STORE, JSON.stringify({ records: { a: record }, pins: { s: true }, hiddenSpaces: ['s'] })]])
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  globalThis.localStorage = { getItem: k => stored.get(k), setItem: (k, v) => stored.set(k, v) }
  t.after(() => previous ? Object.defineProperty(globalThis, 'localStorage', previous) : delete globalThis.localStorage)
  reset({ checking: false, machines: [{ name: null, layout: 'ready' }],
    spaces: [{ id: 's', name: 'Test', tabs: [{ id: 'tb', name: '1' }] }],
    panes: [{ pane: 'p', terminal: 'a', tab: 'tb', name: 'Builder' }],
    agents: [{ address: 'a', status: 'done', since: 200, tab: 'tb' }],
    terminals: [{ address: 'a', status: 'done', turn: 2, created_ms: 1, status_ms: 200, state: 'live' }] })
  const view = new Watchdesk()
  view.init({}, cx)
  view.render(cx)
  settle(cx)
  return { view, stored, record: view.state.records.a }
}

function picker(view) {
  settingsActions(view).find(([name]) => name === 'Acknowledge older replies…')[1]()
  const { nonce, choices } = calls.at(-1)[1].props.dialog
  assert.equal(choices[0].id, 'keep')
  assert.match(choices[1].label, /Builder/)
  return choose => view.command('dialog:' + encodeURIComponent(JSON.stringify({ nonce, choose })), cx)
}

test('migration removes older details from both stores, not the latest bookmark or unread protection', t => {
  const { view, stored, record } = start(t)
  assert.deepEqual([...stored.keys()], [STORE])
  for (const text of [stored.get(STORE), pane.shared[MIRROR]]) {
    assert.doesNotMatch(text, /Old detail/)
    const saved = JSON.parse(text)
    assert.deepEqual(saved.records.a.results, [latest, marker])
    assert.deepEqual(saved.hiddenSpaces, ['s'])
    assert.equal(saved.pins.s, true)
  }
  assert.match(closeWarnings([record]), /Older replies may be unread/)
  picker(view)('keep')
  assert.deepEqual(record.results, [latest, marker])
  picker(view)('older-1')
  assert.deepEqual(record.results, [latest])
  assert.ok(hasUnseenBookmark(record))
  assert.ok(view.model.items.get('a').newReply)
  assert.deepEqual(JSON.parse(pane.shared[MIRROR]).records.a.results, [latest])
  assert.deepEqual(JSON.parse(stored.get(STORE)).records.a.results, [latest])
  assert.ok(!settingsActions(view).some(([name]) => name === 'Acknowledge older replies…'))
})

test('close review routes an older warning to an existing group without weakening close protection', t => {
  const { view } = start(t)
  const guard = identity(view.model, view.model.tabs.get('tb'))
  const check = () => inspectClose({ kind: 'tab', tab: 'tb', guard, fromChrome: true }, () => JSON.parse(pane.shared[MIRROR]))
  pane.agents[0].status = 'idle'
  pane.terminals[0].labels = { 'herdr.seen': '2' }
  assert.deepEqual(check().review, { group: 'idle', id: 'a' })
  assert.equal(check().safe, false)
  pane.terminals[0].state = 'finished'
  assert.equal(check().review, undefined)
  assert.match(check().warnings, /Unreviewed replies/)
  pane.options = { show_ended: true }
  assert.deepEqual(check().review, { group: 'ended', id: 'a' })
})

for (const scenario of ['seen', 'unseen', 'replacement', 'save failure']) {
  test('inline older acknowledgment keeps pane open: ' + scenario, t => {
    const { view, record, stored } = start(t)
    if (scenario === 'seen') {
      record.results[0].seen = true
      pane.terminals[0].labels = { 'herdr.seen': '2' }
      view.flush()
    }
    const before = structuredClone(record.results[0])
    const guard = identity(view.model, view.model.tabs.get('tb'))
    pane.props = { overlay: 'confirm', closeTarget: { kind: 'pane', tab: 'tb', pane: 'p', terminal: 'a', guard, fromChrome: true } }
    const dialog = new Watchdesk()
    dialog.init({}, cx)
    const find = (el, id) => typeof el !== 'string' && (el.elementId === id ? el : el.childNodes.map(n => find(n, id)).find(Boolean))
    const draw = () => dialog.render(cx)
    find(draw(), 'older:a').click({ click_count: 1 }, { ...cx, stop_propagation() {} })
    const command = calls.at(-1)[0]
    assert.match(command, /^herdr-watchdesk\.ack-older:/)
    assert.ok(!find(draw(), 'close'))
    if (scenario === 'replacement') pane.terminals[0].created_ms++
    if (scenario === 'save failure') globalThis.localStorage.setItem = () => { throw Error('full') }
    view.command(command.slice('herdr-watchdesk.'.length), cx)
    settle(cx)
    const expected = ['seen', 'unseen'].includes(scenario) ? [before] : [before, marker]
    for (const raw of [stored.get(STORE), pane.shared[MIRROR]]) assert.deepEqual(JSON.parse(raw).records.a.results, expected)
    assert.ok(find(draw(), 'cancel').activeDescendant)
    assert.ok(!calls.some(([name]) => ['close', 'pane.close', 'tab.close', 'space.close'].includes(name)))
  })
}

test('stale acknowledgment never clears a new turn or replacement agent’s warning', t => {
  const { view, record } = start(t)
  const first = picker(view)
  pane.terminals[0].created_ms++
  first('older-1')
  assert.equal(record.results[1].olderUnread, true)
  const second = picker(view)
  pane.terminals[0].turn++
  view.render(cx)
  second('older-1')
  assert.equal(record.results[1].olderUnread, true)
  assert.equal(calls.filter(([name]) => name === 'notify').length, 2)
})

test('automatic history stays bounded through thousands of completions, including a single missed turn', t => {
  const { view, record } = start(t)
  picker(view)('older-1')
  const data = { ...pane, ready: true }
  for (let turn = 3; turn <= 5002; turn++) {
    record.results[0].seen = turn !== 2500
    pane.terminals[0].turn = turn
    view.modelFor(data)
    assert.equal(record.results.length, turn < 2500 ? 1 : 2)
  }
  assert.deepEqual(record.results[1], marker)
  assert.ok(JSON.stringify(record).length < 500)
  assert.deepEqual(latestOnly([latest, { seen: true }, { seen: true }]), [latest])
  assert.deepEqual(latestOnly(record.results), record.results)
})

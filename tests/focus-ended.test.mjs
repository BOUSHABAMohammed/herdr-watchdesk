import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, settle, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { historyTabs } = await import('../mods/herdr-watchdesk/conversations.js')
const { options } = JSON.parse(readFileSync(new URL('../layouts/herdr-watchdesk.json', import.meta.url)))
let view, pending
const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => true }),
  notify() {}, stop_propagation() {}, spawn(job) { pending = job(cx) }, timer,
}
function start() {
  const v = new Focus()
  v.init({}, cx)
  return v
}
const draw = () => view.render(cx)
const elements = el => typeof el === 'string' ? [] : [el, ...el.childNodes.flatMap(elements)]
const find = (el, id) => elements(el).find(e => e.elementId === id)
const text = el => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const list = () => find(draw(), 'focus-list')
const locate = id => view.list.findIndex(r => r.id === id)
const row = id => {
  const root = draw()
  const index = locate(id)
  assert.ok(index >= 0, id)
  return find(root, 'row' + index)
}
const press = (key, shift = false) => draw().keydown({key, modifiers: {shift}}, cx)
const marker = (at, cwd) => ({ title: 'Reply ' + at, at, codexCwd: cwd, key: String(at) })
const record = (tab, name, results = []) => ({ tab, name, status: 'idle', ended: true, results, since: 10 })
beforeEach(() => {
  reset({
    machines: [{ name: null, layout: 'ready' }],
    options: { group_spaces: true, empty: true, counts: true, helpers: true, shells: true, history: false, review_rows: false, conversations: true,
      show_ended: options.show_ended.default, density: 'detailed', resume: true, remember: true },
    spaces: [
      { id: 's', name: 'Store', active: true, tabs: [{ id: 'a', name: '2', active: true }, { id: 'b', name: '3' }] },
      { id: 'other', name: 'Store', tabs: [{ id: 'c', name: '2' }] },
      { id: 'peer', name: 'Store', tabs: [{ id: 'd', name: '2' }] },
    ],
    panes: [
      { tab: 'a', pane: 'p1', terminal: 'one', cwd: '/src/store', focused: true },
      { tab: 'b', pane: 'p2', terminal: 'two', cwd: '/src/store' },
      { tab: 'c', pane: 'p3', terminal: 'three', cwd: '/other/store' },
      { tab: 'd', pane: 'p4', terminal: 'four', cwd: '/src/store/' },
    ],
    terminals: [
      { address: 'one', status: 'working', status_ms: 100 },
      { address: 'two', status: 'done', turn: 2, status_ms: 200 },
      { address: 'three', status: 'idle', status_ms: 300 },
      { address: 'four', status: 'idle', status_ms: 400 },
    ],
    agents: [{ address: 'two', status: 'done', tab: 'b', since: 200 }],
  })
  view = start()
  view.state.folds = { s: false, other: false, a: false, b: false, c: false, d: false, 'group:done': false }
  view.state.records = {
    old: record('a', 'Old checkout', [marker(105, '/original/store'), marker(42, '/prior/store')]),
    gone: record('b', 'Old build', [marker(90)]),
    past: record('c', 'Past session'),
    nested: { ...record('d', 'Old helper', [marker(80)]), parent: 'four' },
  }
})

test('Look defaults to hiding ended sessions independently of History, while preserving live turns and records', () => {
  assert.equal(options.show_ended.kind, 'switch')
  assert.equal(options.show_ended.label, 'Show ended sessions')
  assert.equal(options.show_ended.default, false)
  assert.match(options.show_ended.description, /panes/)
  assert.doesNotMatch(text(list()), /Old checkout|Old build|Old helper|Ended/)
  assert.match(text(row('one')), /Working/)
  assert.match(text(row('three')), /Idle/)
  assert.match(text(row('two')), /New reply.*Turn complete/)
  const previous = structuredClone(view.state)
  const counts = structuredClone(view.counts)
  const archive = historyTabs(view.model, 'a', false)
  pane.options.show_ended = true
  assert.match(text(row('old')), /Ended.*Check last reply/)
  assert.match(text(row('gone')), /Ended.*No linked output/)
  assert.equal(view.model.items.get('nested').tab, 'd')
  assert.equal(view.list[locate('nested')].depth, view.list[locate('four')].depth + 1)
  assert.equal(locate('history:c'), -1)
  pane.options.history = true
  assert.match(text(list()), /History/)
  pane.options.show_ended = false
  assert.doesNotMatch(text(list()), /Ended|History/)
  assert.deepEqual(view.counts, counts)
  assert.deepEqual(view.state, previous)
  assert.deepEqual(historyTabs(view.model, 'a', false), archive)
  assert.deepEqual(calls, [])
})

test('native option and saved state survive remount without overwriting review preferences', t => {
  draw()
  const saved = JSON.stringify(view.state)
  const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => { assert.equal(key, 'herdr-watchdesk.v1'); return saved },
    setItem: (_, value) => assert.deepEqual(JSON.parse(value), JSON.parse(saved)),
  } })
  t.after(() => before ? Object.defineProperty(globalThis, 'localStorage', before) : delete globalThis.localStorage)
  pane.checking = false
  for (const enabled of [true, false]) {
    const settings = JSON.stringify({ layouts: { focus: { ...pane.options, show_ended: enabled } } })
    pane.options = JSON.parse(settings).layouts.focus
    view = new Focus()
    view.init({}, { ...cx, timer: { every() {} }, spawn() {} })
    draw()
    settle(cx)
    assert.equal(locate('gone') >= 0, enabled)
    assert.deepEqual(view.state.records.old.results, JSON.parse(saved).records.old.results)
    assert.equal(view.options.review_rows, false)
    assert.ok(calls.every(([ids]) => Array.isArray(ids) && !ids.includes('old')))
  }
})

test('a retained pane is never filtered, then a missing terminal is restored by tab only when ready', () => {
  Object.assign(pane.terminals[0], { state: 'finished', exit_code: 0 })
  assert.match(text(row('one')), /Ended/)
  pane.panes.shift()
  pane.terminals.shift()
  draw()
  assert.equal(locate('one'), -1)
  assert.equal(view.state.records.one.tab, 'a')
  assert.equal(view.state.records.one.results.length, 1)
  pane.options.show_ended = true
  assert.match(text(row('one')), /Ended/)
  pane.machines[0].layout = 'loading'
  pane.panes.shift()
  pane.agents = []
  pane.terminals.shift()
  pane.options.show_ended = false
  assert.doesNotMatch(text(row('two')), /Ended/)
  pane.machines[0].layout = 'ready'
  draw()
  assert.equal(locate('two'), -1)
  assert.equal(view.state.records.two.tab, 'b')
  assert.equal(view.state.records.two.results.length, 1)
  pane.panes.push({ pane: 'again', terminal: 'two', tab: 'b' })
  pane.terminals.push({ address: 'two', status: 'idle' })
  assert.match(text(row('two')), /Idle/)
  assert.equal(view.state.records.two.ended, false)
})

test('live child, muted helper, failure and waiting agent keep their own visibility and counts', () => {
  pane.terminals.push({ address: 'idle-helper', parent: 'one', status: 'idle' },
    { address: 'question', parent: 'one', status: 'blocked', report: { state: 'blocked', kind: 'question' } })
  view.state.records.bad = { ...record('a', 'Broken'), status: 'failed' }
  assert.match(text(row('idle-helper')), /Idle/)
  assert.match(text(row('bad')), /Failed/)
  assert.match(text(row('question')), /Needs input/)
  assert.equal(view.counts.failed, 1)
  assert.equal(view.counts.blocked, 1)
  pane.options.helpers = false
  draw()
  assert.equal(locate('idle-helper'), -1)
  assert.match(text(row('question')), /Needs input/)
  pane.options.show_ended = true
  row('old')
  assert.equal(locate('idle-helper'), -1)
  assert.equal(view.counts.failed, 1)
})

test('when an exited helper is hidden its live child stays under the same tab and remains searchable', () => {
  pane.terminals.push({ address: 'parent', parent: 'one', status: 'working' },
    { address: 'child', parent: 'parent', status: 'done', turn: 5, status_ms: 800 })
  draw()
  view.state.folds.parent = true
  Object.assign(pane.terminals[4], {state: 'finished', exit_code: 0})
  assert.match(text(row('child')), /New reply/)
  assert.equal(locate('parent'), -1)
  assert.equal(view.list[locate('child')].depth, view.list[locate('one')].depth + 1)
  assert.match(text(row('a')), /1 new/)
  pane.terminals.splice(4, 1)
  assert.match(text(row('child')), /New reply/)
  view.query = 'child'
  assert.match(text(list()), /Store.*Tab 2.*one.*child/)
  assert.equal(locate('parent'), -1)
  view.query = ''
  pane.options.show_ended = true
  assert.match(text(row('parent')), /Ended/)
  assert.equal(locate('child'), -1)
  assert.equal(view.state.folds.parent, true)
})

test('folded totals and Inbox follow native unread state across several tabs, projects and filters', () => {
  pane.terminals[3].status = 'done'
  view.state.folds.s = true
  assert.match(text(row('s')), /2 new/)
  assert.doesNotMatch(text(row('other')), /new/)
  assert.equal(view.counts.done, 6)
  pane.agents[0].status = 'idle'
  assert.match(text(row('s')), /1 new/)
  view.state.page = 'Inbox'
  assert.match(text(row('group:done')), /1 new/)
  assert.match(text(row('four')), /New reply/)
  assert.equal(locate('old'), -1)
  view.query = 'Old checkout'
  assert.equal(text(list()), 'No matches')
  pane.options.show_ended = true
  view.state.page = 'Agents'
  assert.match(text(row('old')), /Ended/)
  assert.equal(view.counts.done, 6)
  assert.deepEqual(calls, [])
})

test('Show unreviewed replies retains a keyboard-accessible review list without a gray session row', () => {
  pane.options.review_rows = true
  draw().resize({ width: 212 }, cx)
  const badge = row('old')
  assert.equal(view.list[locate('old')].kind, 'saved')
  assert.match(text(badge), /2 to review/)
  assert.doesNotMatch(text(badge), /Ended/)
  assert.equal(badge.semanticRole, 'button')
  assert.match(badge.accessible, /Store.*Tab 2.*Old checkout/)
  view.at = locate('old')
  press('enter')
  assert.match(text(list()), /Reply · Reply 105.*Reply · Reply 42/)
  assert.equal(view.state.records.old.results.length, 2)
  view.state.folds.a = true
  assert.ok(elements(row('a')).some(e => e.hint === 'Completed replies · 2'))
  view.state.page = 'Inbox'
  assert.match(text(row('old')), /2 to review/)
  assert.equal(view.list[locate('group:done')].count, 5)
  assert.deepEqual(calls, [])
})

test('read-only activation uses only the chosen marker, never a pane, a peek or an acknowledgement', async () => {
  pane.options.show_ended = true
  const child = row('old')
  const records = structuredClone(view.state.records)
  assert.match(child.accessible, /Check last reply/)
  child.click({}, cx)
  assert.deepEqual(calls.map(c => c[0]), ['overlay'])
  const spec = calls[0][1]
  assert.deepEqual(spec.props.review, { cwd: '/original/store', title: 'Reply 105', at: 105, ended: true })
  pane.props = { ...spec.props, overlay: 'read' }
  const reader = start()
  await pending
  const tree = reader.render(cx)
  assert.match(text(tree), /Ended session.*Read-only/)
  assert.deepEqual(calls.at(-1), ['markdown', 'Final only'])
  assert.equal(tree.semanticRole, 'dialog')
  tree.keydown({key:'escape'}, cx)
  assert.deepEqual(calls.map(c => c[0]), ['overlay','exec','markdown','close'])
  assert.equal(calls[1][1], '/usr/bin/python3')
  pane.props = undefined
  pane.options.review_rows = true
  view.state.folds['reviews:old'] = false
  draw()
  view.at = view.list.findIndex(r => r.result?.at === 42)
  press('enter')
  assert.equal(calls.at(-1)[1].props.review.cwd, '/prior/store')
  assert.deepEqual(view.state.records, records)
})

test('absent markers, remote sessions and History explain the limitation instead of opening a live pane', () => {
  pane.options.show_ended = true
  pane.options.history = true
  view.state.records['lab/t'] = record('a', 'Remote', [marker(60, '/foreign')])
  view.state.folds['history:c'] = false
  row('gone').click({}, cx)
  row('lab/t').click({}, cx)
  draw()
  view.at = view.list.findIndex(r => r.kind === 'past' && r.i.id === 'past')
  press('enter')
  assert.equal(calls.length, 3)
  for (const [name, notice] of calls) {
    assert.equal(name, 'notify')
    assert.match(notice.title, /No linked output/)
    assert.match(notice.body, /Conversation history/)
  }
})

test('ambiguous local answers never suggest scrolling a session that has ended', async () => {
  pane.options.show_ended = true
  pane.exec = async () => ({code: 0, stdout: JSON.stringify({error: 'ambiguous'})})
  row('old').click({}, cx)
  pane.props = calls.at(-1)[1].props
  const reader = start()
  await pending
  const tree = reader.render(cx)
  assert.match(text(tree), /More than one turn.*session has ended/)
  assert.doesNotMatch(text(tree), /Scroll through/)
  assert.equal(view.state.records.old.results.length, 2)
})

test('toggling preserves keyboard selection and closes a menu whose session disappears', () => {
  draw()
  view.at = locate('two')
  pane.options.show_ended = true
  draw()
  assert.equal(view.list[view.at].id, 'two')
  view.at = locate('old')
  press('f10', true)
  assert.equal(view.menu, 'old')
  pane.options.show_ended = false
  draw()
  assert.equal(view.menu, null)
  assert.equal(view.list[view.at].id, 'a')
  assert.deepEqual(calls, [])
})

test('an ended parent cannot obscure live work behind a saved reply summary', () => {
  pane.options.review_rows = true
  pane.terminals.push({address: 'parent', parent: 'one', status: 'done', turn: 1},
    {address: 'child', parent: 'parent', status: 'working'})
  draw()
  view.state.folds.parent = true
  pane.terminals[4].state = 'finished'
  assert.match(text(row('parent')), /1 to review/)
  assert.match(text(row('child')), /Working/)
  assert.equal(view.list[locate('child')].depth, view.list[locate('parent')].depth)
  assert.equal(view.counts.working, 2)
})

test('a live alert still fires once and toggling ended entries never replays or acknowledges it', () => {
  pane.options.alerts = true
  view.save = () => {}
  pane.checking = false
  draw()
  Object.assign(pane.terminals[0], { status: 'blocked', report: { state: 'blocked', kind: 'permission' } })
  draw()
  pane.options.show_ended = true
  draw()
  pane.options.show_ended = false
  assert.match(text(row('one')), /Needs approval/)
  assert.equal(calls.filter(([cmd]) => cmd === 'notify').length, 1)
  assert.ok(calls.every(([cmd]) => cmd === 'notify' || Array.isArray(cmd)))
  assert.equal(view.counts.blocked, 1)
  assert.equal(view.state.records.old.results.length, 2)
})

test('exit without pending replies does not suppress a real pane or create an unread completion', () => {
  pane.terminals[0].state = 'finished'
  assert.ok(row('one'))
  assert.equal(view.model.items.get('one').history, false)
  assert.ok(!find(row('one'), 'new-reply-one'))
  assert.ok(!find(row('a'), 'new-reply-a'))
  assert.ok(find(row('b'), 'new-reply-b'))
})

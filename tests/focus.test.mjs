// node --test tests/focus.test.mjs
import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, terminalRows } from './focus-host.mjs'
import { snapshot, emptyState, totals } from '../mods/herdr-supervisor/model.js'
import { rows } from '../mods/herdr-supervisor/rows.js'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-supervisor/main.js')
const { row } = await import('../mods/herdr-supervisor/ui.js')
const { closeWarnings } = await import('../mods/herdr-supervisor/closing.js')
const { keydown, menuActions, openItem, review } = await import('../mods/herdr-supervisor/actions.js')
const { reviewDialog } = await import('../mods/herdr-supervisor/reader.js')

function reviewButton(element) {
  if (typeof element === 'string') return
  if (element.elementId === 'reviews0') return element
  for (const child of element.childNodes) {
    const found = reviewButton(child)
    if (found) return found
  }
}

function textOf(element) {
  if (typeof element === 'string') return element
  return element.childNodes.map(textOf).join(' ')
}

const scroll = (total, current = 0) => ({ total, from_bottom: current, len: 20, offset: total - current - 20 })
const at = 1700000000123
const title = 'Same title | example'
const focus = ['pane.focus', { pane: 'p' }]
let view, cx, flush
beforeEach(() => {
  reset({ terminal: 'a', tab: 'tab', pane: 'p', focused: true, cwd: '/repo', scroll: null, sample: 'before', options: { conversations: true } })
  view = Object.assign(new Focus(), {
    state: emptyState(), t: {}, options: {}, handle: { focus() {}, is_focused: () => false },
  })
  cx = {
    timer: { after(ms, callback) { flush = callback; return { cancel: () => { flush = () => {} } } } },
    notify() {}, stop_propagation() {}, focus_handle: () => view.handle,
  }
  flush = () => {}
})

function completed(app = 'codex', turn = 12) {
  const data = {
    ready: true, spaces: [{ id: 's', tabs: [{ id: 'tab' }] }], panes: [pane], agents: [],
    terminals: [{ address: pane.terminal, title, turn, status: 'done', status_ms: at, report: { app } }],
    terminalRows,
  }
  view.model = snapshot(data, view.state)
  const i = view.model.items.get(pane.terminal)
  return { kind: 'result', depth: 1, i, result: i.results[0] }
}

test('click on a legacy Codex result opens its saved time, never the latest turn', async () => {
  const r = completed()
  delete r.result.codexCwd
  assert.equal(r.result.end, undefined)
  row(view, r, 0).click({}, cx)
  assert.deepEqual(calls.map(([name]) => name), ['pane.focus', 'overlay'])
  const dialog = calls[1][1]
  assert.deepEqual(dialog.props.review, { cwd: '/repo', title, at })
  assert.equal(dialog.mod, 'herdr-supervisor')
  pane.props = { ...dialog.props, overlay: 'dialog' }
  const reader = new Focus()
  let loading
  reader.init({}, { ...cx, spawn: (job) => { loading = job(cx) } })
  await loading
  const body = reader.render(cx)
  assert.deepEqual(calls[2].slice(0, 3), ['exec', '/usr/bin/python3',
    ['-I', '-B', '/fixture/mods/herdr-supervisor/codex_answer.py', '/repo', title, String(at)]])
  assert.deepEqual(calls[3], ['markdown', 'Final only'])
  body.keydown({ key: 'escape' }, cx)
  assert.deepEqual(calls[4], ['close', 'dialog'])
  assert.equal(view.state.records.a.results.length, 1)
  review(view, r.i, r.result)
  assert.equal(view.state.records.a.results.length, 0)
})

test('Enter uses the live viewport after focus, even for inline Codex', () => {
  pane.scroll = scroll(100)
  const r = completed()
  assert.equal(r.result.end, 100)
  view.list = [r]
  view.at = 0
  keydown(view, { key: 'enter' }, cx)
  pane.scroll = scroll(160, 15)
  flush()
  assert.deepEqual(calls, [focus, ['terminal.scroll', { terminal: 'a', lines: -45 }]])
})

test('a legacy numeric end scrolls down for other agents, no-op if already aligned', () => {
  const r = completed('claude-code')
  r.result.end = 80
  pane.scroll = scroll(100, 45)
  view.activate(r, cx)
  flush()
  assert.deepEqual(calls[1], ['terminal.scroll', { terminal: 'a', lines: 25 }])
  pane.scroll = scroll(100, 20)
  view.activate(r, cx)
  flush()
  assert.deepEqual(calls.slice(2), [focus])
})

test('pruning, reflow, missing views and invalid numbers do not produce a scroll', () => {
  pane.scroll = scroll(100)
  const r = completed('claude-code')
  for (const next of [scroll(90), null, scroll(140, NaN), scroll(140)]) {
    pane.scroll = next
    pane.sample = 'replaced'
    calls.length = 0
    view.activate(r, cx)
    flush()
    assert.deepEqual(calls.map(([name]) => name), ['pane.focus', 'notify'])
  }
})

test('a second activation cancels a pending jump and a reused pane is never scrolled', () => {
  pane.scroll = scroll(80)
  const r = completed()
  view.activate(r, cx)
  pane.scroll = scroll(150)
  view.activate({ kind: 'node', i: r.i }, cx)
  flush()
  view.activate(r, cx)
  pane.terminal = 'other'
  flush()
  assert.deepEqual(calls, [focus, focus, focus])
})

test('no local history lookup for a remote agent, a helper or an ended session', () => {
  pane.terminal = 'remote/a'
  const r = completed()
  view.activate(r, cx)
  openItem({ id: 'child' }, undefined, cx)
  openItem({ id: 'a', ended: true }, r.result, cx)
  openItem({ id: 'tab', kind: 'tab' }, undefined, cx)
  assert.deepEqual(calls.map(([name]) => name), ['pane.focus', 'notify', 'terminal.peek', 'notify', 'tab.select'])
})

test('a later turn keeps its own bookmark and never backfills the previous TUI result', () => {
  const first = completed()
  pane.scroll = scroll(100)
  completed('codex', 13)
  const results = JSON.parse(JSON.stringify(view.state)).records.a.results
  assert.equal(results.length, 2)
  assert.equal(results[1].end, undefined)
  assert.equal(results[0].end, 100)
  assert.equal(results[1].codexCwd, '/repo')
  view.activate(first, cx)
  assert.equal(calls[1][0], 'overlay')
})

test('an unavailable local position uses the original Codex folder even after a directory change', () => {
  pane.scroll = scroll(80)
  const r = completed()
  pane.cwd = '/different'
  pane.scroll = null
  view.activate(r, cx)
  flush()
  assert.deepEqual(calls.map(([name]) => name), ['pane.focus', 'overlay'])
  assert.equal(calls[1][1].props.review.cwd, '/repo')
})

test('missing positions in other TUIs produce a notice without sending input or acknowledging', () => {
  const r = completed('claude-code')
  view.activate(r, cx)
  assert.deepEqual(calls.map(([name]) => name), ['pane.focus', 'notify'])
  assert.equal(calls[1][1].title, 'Can’t jump to this reply')
  assert.match(calls[1][1].body, /Scroll through the conversation/)
  assert.deepEqual(view.state.records.a.results, [r.result])
})

function reviewList(enabled, query = '') {
  view.options.review_rows = enabled
  return rows(view.model, view.state, view.options, query)
}

for (const page of ['Spaces', 'Agents']) {
  test(page + ' hides review rows and bulk actions without losing replies, counts or folds', () => {
    view.state.page = page
    view.state.folds = { s: false, tab: false, 'group:done': false, 'reviews:a': false }
    completed()
    completed('codex', 13)
    const before = JSON.stringify(view.state)
    for (const query of ['', 'same title']) {
      const list = reviewList(false, query)
      assert.ok(list.some((r) => r.kind === 'node' && r.id === 'a'))
      assert.ok(!list.some((r) => r.kind === 'result' || r.kind === 'all'))
      const agent = list.find((r) => r.id === 'a')
      assert.equal(reviewButton(row(view, agent, 0)), undefined)
      if (page === 'Agents') {
        const header = list.find((r) => r.status === 'done')
        assert.equal(header, undefined)
        assert.equal(agent.group, 'idle')
      }
    }
    assert.equal(totals(view.model.roots).done, 2)
    const enabled = reviewList(true)
    assert.match(textOf(row(view, enabled.find((r) => r.id === 'a'), 0)), /● 2 to review/)
    if (page === 'Agents') {
      assert.equal(enabled.filter(r => r.id === 'a').length, 1)
      const inbox = rows(view.model, {...view.state, page: 'Inbox'}, view.options, '')
      assert.ok(row(view, inbox.find(r => r.status === 'done'), 0).childNodes.includes('2'))
    }
    const restored = enabled.filter((r) => r.kind === 'result' || r.kind === 'all')
    assert.deepEqual(restored.map((r) => r.kind), ['result', 'result', 'all'])
    view.activate(restored[1], cx)
    assert.equal(calls[1][0], 'overlay')
    assert.equal(JSON.stringify(view.state), before)
  })
}

test('hidden reviews cannot be acknowledged or unfolded by shortcut or menu', () => {
  completed()
  view.state.folds['reviews:a'] = true
  const node = reviewList(false, 'same title').find((r) => r.id === 'a')
  const before = JSON.stringify(view.state)
  assert.ok(!menuActions(view, node.i).some(([name]) => /review/i.test(name)))
  view.at = 0
  view.list = [node]
  for (const key of ['space', 'right', 'r']) keydown(view, { key, modifiers: {} }, cx)
  keydown(view, { key: 'r', modifiers: { shift: true } }, cx)
  view.activate({ kind: 'all', i: node.i }, cx)
  assert.equal(JSON.stringify(view.state), before)
  assert.deepEqual(calls, [['pane.rename', { pane: 'p' }]])
  view.options.review_rows = true
  const badge = reviewButton(row(view, node, 0))
  assert.equal(badge.text, '● 1 to review')
  assert.equal(badge.hint, 'Show or hide unreviewed replies')
  badge.click({}, cx)
  assert.equal(view.state.folds['reviews:a'], false)
  assert.equal(view.state.records.a.results.length, 1)
})

test('collapsed branches keep other status counts and close warnings keep protecting replies', () => {
  completed()
  view.options.counts = true
  view.state.folds.s = true
  view.list = reviewList(false)
  const branch = view.list[0]
  branch.counts.working = 3
  assert.match(textOf(row(view, branch, 0)), /●3/)
  assert.doesNotMatch(textOf(row(view, branch, 0)), /✓1/)
  const warning = () => closeWarnings(view.model.agents, view.options.review_rows)
  assert.match(warning(), /Unreviewed replies/)
  assert.doesNotMatch(warning(), /1 unreviewed/)
  view.options.review_rows = true
  assert.match(textOf(row(view, branch, 0)), /✓1/)
  assert.match(warning(), /1 unreviewed/)
})

test('English review controls leave the original title and reply untouched', () => {
  const r = completed()
  r.result.title = 'Titre original'
  view.options.review_rows = true
  const reply = row(view, r, 0)
  assert.match(textOf(reply), /Reply · Titre original/)
  assert.equal(reply.childNodes.at(-1).hint, 'Mark as reviewed')
  assert.match(textOf(row(view, { ...r, kind: 'all', result: null }, 1)), /Mark all as reviewed/)
  assert.ok(menuActions(view, r.i).some(([name]) => name === 'Mark all as reviewed'))
  const render = () => textOf(reviewDialog(view, { review: r.result, overlay: 'test' }))
  assert.match(render(), /Titre original Close · Esc Codex history · Read-only Searching local Codex history/)
  for (const [error, message] of [['missing', 'No final reply'], ['ambiguous', 'More than one turn'],
    ['unavailable', 'couldn’t read']]) {
    view.answer = { error }
    assert.ok(render().includes(message))
  }
  view.answer = { text: 'La réponse **originale**.' }
  render()
  assert.deepEqual(calls, [['markdown', view.answer.text]])
})

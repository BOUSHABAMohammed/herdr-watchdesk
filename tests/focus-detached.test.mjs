import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Watchdesk } = await import('../mods/herdr-watchdesk/main.js')
const detached = await import('../mods/herdr-watchdesk/detached.js')
const { MIRROR } = await import('../mods/herdr-watchdesk/storage.js')

const cx = { timer, focus_handle: () => ({ focus() {}, is_focused: () => true }), notify() {}, stop_propagation() {} }
const elements = r => typeof r === 'string' ? [] : [r, ...r.childNodes.flatMap(elements)]
const find = (tree, id) => elements(tree).find(n => n.elementId === id)
const text = el => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const HOUR = 3600000
let view, now

function terminal(address, extra = {}) {
  return { address, state: 'live', created_ms: now - 5 * HOUR, pid: 100 + Number(address.slice(1)), cwd: '/work/shop/api',
    status: 'idle', status_ms: now - 2 * HOUR, turn: 2, labels: { 'herdr.seen': '2' },
    program: { name: 'Codex', key: 'codex', agent: true }, report: { app: 'codex', state: 'idle' }, ...extra }
}

beforeEach(() => {
  now = Date.now()
  reset({
    options: { helpers: true, row_actions: 'always' },
    machines: [{ name: null, layout: 'ready' }],
    spaces: [
      { id: 's', name: 'Shop', folder: '/work/shop', active: true, tabs: [{ id: 'tb', name: 'Main', named: true, active: true, panes: 1 }] },
      { id: 's2', name: 'Shop API', folder: '/work/shop/api', tabs: [] },
    ],
    panes: [{ pane: 'p', terminal: 't1', tab: 'tb', cwd: '/work/shop', status: 'idle', program: { agent: true, name: 'Codex' } }],
    agents: [{ address: 't1', pane: 'p', tab: 'tb', space: 's', status: 'idle', since: now - HOUR, app: 'codex' }],
    terminals: [
      terminal('t1', { cwd: '/work/shop' }),
      terminal('t2', { name: 'night build' }),
      terminal('t3', { cwd: '/tmp/scratch', status: 'done', turn: 4, labels: { 'herdr.seen': '3', 'herdr.pinned': '1' } }),
      terminal('t4', { parent: 't1', name: 'helper of pane' }),
      terminal('t5', { program: { name: 'zsh', key: 'zsh', shell: true }, report: null, status: null }),
      terminal('t6', { state: 'finished' }),
      terminal('t7', { parent: 't2', name: 'sub', status: 'working', status_ms: now }),
      terminal('t8', { parent: 'gone', cwd: '/elsewhere/repo', status: 'blocked', report: { app: 'claude', state: 'blocked', kind: 'question' } }),
    ],
  })
  view = new Watchdesk()
  view.init({}, cx)
  view.state.page = 'Agents'
})

const render = () => view.render(cx)
const rowsOf = () => view.list.filter(r => r.kind === 'detached').map(r => r.id)
function select(id) {
  render()
  view.at = view.list.findIndex(r => r.kind === 'detached' && r.id === id)
  assert.ok(view.at >= 0, id)
}
const key = (k, extra = {}) => render().keydown({ key: k, modifiers: {}, ...extra }, cx)

test('lists live paneless agents without a live owner: pinned, then attention, then longest inactive', () => {
  render()
  // The live helper of a detached agent follows it, one level deeper.
  assert.deepEqual(rowsOf(), ['t3', 't8', 't2', 't7'])
  assert.deepEqual(view.list.filter(r => r.kind === 'detached').map(r => r.depth), [0, 0, 0, 1])
  assert.equal(view.list.find(r => r.id === 't7').i.project.name, 'Shop API')
  const head = view.list.find(r => r.id === 'group:detached')
  assert.deepEqual([head.kind, head.name, head.count, head.newReplies], ['head', 'Detached', 4, 1])
  view.input.set_value('sub')
  view.input.fire('change', cx)
  render()
  assert.deepEqual(view.list.filter(r => r.kind === 'detached').map(r => [r.id, r.depth]), [['t7', 0]])
})

test('Done and Idle filters separate detached unread replies without relabeling active work', () => {
  pane.terminals.find(t => t.address === 't7').turn++
  for (const [query, expected] of [['is:done', ['t3']], ['is:idle', ['t2']], ['is:working', ['t7']]]) {
    view.query = query
    render()
    assert.deepEqual(rowsOf(), expected)
  }
})

test('an orphan helper still placed in its former tab has one row, in Detached', () => {
  pane.terminals.push(terminal('t9', { parent: 'gone', status: 'blocked', report: { app: 'codex', state: 'blocked', kind: 'question' } }))
  view.state.records.t9 = { results: [], tab: 'tb', parent: 'gone' }
  view.state.records.gone = { results: [], tab: 'tb' }
  render()
  assert.equal(view.model.items.get('t9')?.tab, 'tb')
  assert.equal(view.list.filter(r => r.id === 't9').length, 1)
  assert.equal(view.list.find(r => r.id === 't9').kind, 'detached')
})

test('saved replies of a detached agent survive the removal of its former tab', () => {
  render()
  view.state.records.t2 = { results: [{ at: 1, key: '1-1' }], tab: 'closed-tab' }
  view.modelCache = null
  render()
  render()
  assert.equal(view.state.records.t2?.results.length, 1)
  assert.equal(view.list.find(r => r.id === 't2').i.unread, true)
})

test('rows show project, status, inactivity and memory, and recognize native pins', () => {
  view.detachedMemory = { at: now, key: '', pending: false, byId: new Map([['t2', { pid: 102, kb: 524288 }], ['t3', { pid: 999, kb: 1 }]]) }
  const tree = render()
  const at = n => find(tree, 'row' + view.list.findIndex(r => r.kind === 'detached' && r.id === n))
  // The deepest space folder names the project; a different PID never reuses a sample.
  assert.match(text(at('t2')), /night build.*Shop API · Idle · inactive 2h · 512 MB/)
  assert.match(text(at('t3')), /★ Codex.*scratch · Idle · inactive 2h.*Unread/)
  assert.doesNotMatch(text(at('t3')), /MB/)
  assert.match(at('t3').accessible, /Pinned in Herdr/)
  assert.match(text(at('t8')), /repo · Needs input/)
  view.input.set_value('is:pinned')
  view.input.fire('change', cx)
  render()
  assert.deepEqual(rowsOf(), ['t3'])
})

test('the section stays out of other pages, folds and waits for a ready layout', () => {
  view.state.page = 'Spaces'
  render()
  assert.deepEqual(rowsOf(), [])
  view.state.page = 'Agents'
  view.state.folds['group:detached'] = true
  render()
  assert.deepEqual(rowsOf(), [])
  view.state.folds['group:detached'] = false
  pane.machines = [{ name: null, layout: 'loading' }]
  render()
  assert.deepEqual(rowsOf(), [])
})

test('moves in progress never appear as detached', () => {
  render()
  const data = { terminals: pane.terminals, panes: pane.panes, machines: pane.machines }
  const listed = state => detached.detachedAgents(data, view.model, state).map(d => d.id)
  assert.deepEqual(listed({ records: {} }), ['t3', 't8', 't2', 't7'])
  assert.deepEqual(listed({ records: {}, pendingMoves: { t2: {} } }), ['t3', 't8'])
  // Dialogs only see the addresses the sidebar publishes in its mirror.
  assert.deepEqual(listed({ records: {}, moving: ['t8'] }), ['t3', 't2', 't7'])
})

test('Enter peeks, K reattaches and P toggles the native pin after rechecking the terminal', () => {
  select('t2')
  key('enter')
  key('k')
  key('p')
  select('t3')
  key('p')
  assert.deepEqual(calls, [
    ['terminal.peek', { terminal: 't2' }], ['terminal.keep', { terminal: 't2' }],
    ['terminal.pin', { terminal: 't2', pinned: true }], ['terminal.pin', { terminal: 't3', pinned: false }],
  ])
  // A row drawn before the terminal changed never acts on its replacement.
  const stale = view.list.find(r => r.id === 't2').i
  pane.terminals[1].created_ms++
  detached.reattach(stale)
  detached.requestTerminate(view, stale)
  pane.terminals[1].created_ms--
  pane.panes.push({ pane: 'q', terminal: 't2', tab: 'tb' })
  detached.peek(stale)
  detached.togglePin(stale)
  assert.equal(calls.length, 4)
})

test('row actions recheck layout, moves and pane ownership, not only identity', () => {
  render()
  const row = view.list.find(r => r.id === 't2').i
  pane.machines = [{ name: null, layout: 'loading' }]
  detached.reattach(row, view.state)
  pane.machines = [{ name: null, layout: 'ready' }]
  detached.peek(row, { pendingMoves: { t2: {} } })
  detached.requestTerminate({ ...view, state: { pendingMoves: { t2: {} } } }, row)
  const helper = view.list.find(r => r.id === 't7').i
  pane.panes.push({ pane: 'q', terminal: 't2', tab: 'tb' })
  detached.togglePin(helper, view.state)
  assert.deepEqual(calls, [])
  pane.panes.pop()
  detached.togglePin(helper, view.state)
  assert.deepEqual(calls, [['terminal.pin', { terminal: 't7', pinned: true }]])
})

test('the project comes from the native space folder, with path boundaries', () => {
  pane.spaces[1].folder = 'C:\\work\\shop\\api\\'
  pane.spaces.push({ id: 's3', name: 'Prefix', folder: '/work/sho', tabs: [] })
  pane.terminals[1].cwd = 'C:\\work\\shop\\api\\src'
  render()
  assert.equal(view.list.find(r => r.id === 't2').i.project.name, 'Shop API')
})

test('reattach opens a space in the agent folder when its machine has none', () => {
  select('t2')
  pane.spaces = [{ id: 'r', name: 'Remote', folder: '/srv', machine: 'box', tabs: [] }]
  key('k')
  assert.deepEqual(calls, [['space.new', { folder: '/work/shop/api' }], ['terminal.keep', { terminal: 't2' }]])
  pane.machines.push({ name: 'box', layout: 'ready' })
  const remote = { ...view.list.find(r => r.id === 't2').i, id: 'box/t9', machine: 'box', cwd: '/srv/job' }
  pane.terminals.push(terminal('box/t9', { created_ms: remote.created, pid: remote.pid }))
  pane.spaces = []
  detached.reattach(remote)
  assert.deepEqual(calls.slice(2), [['space.new', { folder: '/srv/job', machine: 'box' }], ['terminal.keep', { terminal: 'box/t9' }]])
})

test('row buttons reattach and ask before terminating', () => {
  const tree = render()
  find(tree, 'reattach-t2').click({ click_count: 1 }, cx)
  find(tree, 'terminate-t2').click({ click_count: 1 }, cx)
  assert.deepEqual(calls[0], ['terminal.keep', { terminal: 't2' }])
  assert.equal(calls[1][0], 'overlay')
  assert.deepEqual(calls[1][1].props, { detachedTarget: { terminal: 't2', created: now - 5 * HOUR, pid: 102, foreground: null,
    program: JSON.stringify(['codex', 'codex']), mirrorRev: -1 } })
  assert.equal(calls.length, 2)
})

function dialog(id, records = {}) {
  pane.props = undefined
  pane.checking = true
  select(id)
  key('x')
  const target = calls.at(-1)[1].props.detachedTarget
  calls.length = 0
  pane.shared = { [MIRROR]: JSON.stringify({ rev: 9, records, hiddenSpaces: [], pins: {} }) }
  pane.props = { detachedTarget: { ...target, mirrorRev: 9 }, overlay: 'o' }
  // Dialogs read the sidebar's published mirror, which checks skip.
  pane.checking = false
  const d = new Watchdesk()
  d.init({}, cx)
  return d
}

test('termination warns about unread replies, pins and sub-agents, and defaults to Cancel', () => {
  const d = dialog('t3')
  let tree = d.render(cx)
  assert.match(tree.accessible, /unreviewed replies.*Pinned in Herdr/)
  tree.keydown({ key: 'enter', modifiers: {} }, cx)
  assert.deepEqual(calls, [['close', 'o']])
  calls.length = 0
  const helpers = dialog('t2')
  tree = helpers.render(cx)
  assert.match(tree.accessible, /1 agent still working.*1 sub-agent will also stop/)
  assert.doesNotMatch(tree.accessible, /unreviewed/)
  find(tree, 'terminate').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['close', 'o'], ['terminal.kill', { terminal: 't2' }]])
})

test('saved bookmarks count as unreviewed replies', () => {
  const d = dialog('t2', { t2: { results: [{ at: 1, key: '1-1' }] } })
  assert.match(d.render(cx).accessible, /This agent has unreviewed replies/)
})

test('a changed agent is never terminated from a stale confirmation', () => {
  const d = dialog('t2')
  const tree = d.render(cx)
  pane.terminals[1].turn = 3
  find(tree, 'terminate').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [])
  assert.match(text(d.render(cx)), /Agent activity changed/)
  assert.equal(d.choice, 'cancel')
  // A replaced sub-agent at the same address changes the revision.
  const shown = d.render(cx)
  pane.terminals[6].created_ms++
  find(shown, 'terminate').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [])
  // A new foreground process makes the target unavailable.
  const before = d.render(cx)
  pane.terminals[1].foreground = { pid: 5 }
  find(before, 'terminate').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [])
  assert.match(d.render(cx).accessible, /Nothing was terminated/)
  pane.terminals[1].foreground = undefined
  pane.panes.push({ pane: 'q', terminal: 't2', tab: 'tb' })
  const gone = d.render(cx)
  assert.match(gone.accessible, /Nothing was terminated/)
  assert.ok(!find(gone, 'terminate'))
})

test('termination is refused while a sub-agent is being moved, and warns about pinned sub-agents', () => {
  pane.terminals[6].labels = { 'herdr.pinned': '1' }
  const d = dialog('t2')
  const tree = d.render(cx)
  assert.match(tree.accessible, /1 sub-agent is pinned in Herdr/)
  pane.shared[MIRROR] = JSON.stringify({ rev: 10, records: {}, hiddenSpaces: [], pins: {}, moving: ['t7'] })
  find(tree, 'terminate').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [])
  assert.match(d.render(cx).accessible, /Nothing was terminated/)
})

test('actions refuse a detached terminal whose agent exited to a shell', () => {
  render()
  const row = view.list.find(r => r.id === 't2').i
  pane.terminals[1].foreground = { pid: 9 }
  detached.reattach(row, view.state)
  pane.terminals[1].foreground = undefined
  pane.terminals[1].program = { name: 'zsh', key: 'zsh', shell: true }
  pane.terminals[1].report = null
  detached.togglePin(row, view.state)
  detached.requestTerminate(view, row)
  assert.deepEqual(calls, [])
})

test('another agent program in the same terminal and process is a different target', () => {
  const d = dialog('t2')
  const tree = d.render(cx)
  pane.terminals[1].program = { name: 'Claude Code', key: 'claude', agent: true }
  pane.terminals[1].report = { app: 'claude-code', state: 'idle' }
  find(tree, 'terminate').click({ click_count: 1 }, cx)
  detached.togglePin(view.list.find(r => r.id === 't2').i, view.state)
  assert.deepEqual(calls, [])
  assert.match(d.render(cx).accessible, /Nothing was terminated/)
})

test('without the sidebar state, termination is unavailable and moving sub-agents are refused up front', () => {
  render()
  view.state.pendingMoves = { t7: {} }
  detached.requestTerminate(view, view.list.find(r => r.id === 't2').i)
  assert.deepEqual(calls, [])
  view.state.pendingMoves = undefined
  const d = dialog('t2')
  pane.shared[MIRROR] = JSON.stringify({ unavailable: true })
  const tree = d.render(cx)
  assert.match(tree.accessible, /moves unknown.*Terminating is unavailable/)
  assert.ok(find(tree, 'review'))
  assert.ok(!find(tree, 'terminate'))
})

test('a matching read receipt marks the saved reply of a detached agent seen, never older ones', () => {
  const at = now - 3 * HOUR
  view.state.records.t2 = { results: [{ at, key: at + '-2' }], tab: 'closed-tab' }
  render()
  assert.equal(view.list.find(r => r.id === 't2').i.unread, false)
  view.state.records.t2.results.push({ at: at - 1, key: at - 1 + '-1' })
  render()
  assert.equal(view.list.find(r => r.id === 't2').i.unread, true)
})

test('a sub-agent replaced by another program invalidates the confirmation', () => {
  const d = dialog('t2')
  const tree = d.render(cx)
  pane.terminals[6].program = { name: 'Claude Code', key: 'claude', agent: true }
  pane.terminals[6].report = { app: 'claude-code', state: 'working' }
  find(tree, 'terminate').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [])
})

test('read receipts of detached agents are applied while another page is open', () => {
  const at = now - 3 * HOUR
  view.state.page = 'Spaces'
  view.state.records.t2 = { results: [{ at, key: at + '-2' }], tab: 'closed-tab' }
  render()
  assert.equal(view.state.records.t2.results[0].seen, true)
})

test('Review peeks instead of terminating', () => {
  const d = dialog('t8')
  find(d.render(cx), 'review').click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['close', 'o'], ['terminal.peek', { terminal: 't8' }]])
})

test('memory sums the process tree once per sample window', async () => {
  const ps = ' 102 1 1024\n 200 102 2048\n 201 200 1024\n 300 1 9999\n bad line\n'
  pane.exec = async () => ({ code: 0, stdout: ps })
  pane.checking = false
  const list = [{ id: 't2', pid: 102, machine: null }, { id: 'r/t9', pid: 77, machine: 'r' }]
  const v = {}
  const tasks = []
  const host = { spawn: fn => tasks.push(fn({ notify() {} })) }
  const at = Date.now()
  detached.sampleMemory(v, list, host, at)
  await Promise.all(tasks)
  assert.deepEqual(calls.filter(c => c[0] === 'exec').map(c => c[3].on), [undefined, 'r'])
  assert.equal(detached.memoryOf(v, list[0]), '4 MB')
  assert.equal(detached.memoryOf(v, list[1]), undefined)
  calls.length = 0
  // A new order is no reason to sample again.
  detached.sampleMemory(v, [...list].reverse(), host, at + 1000)
  assert.equal(calls.length, 0)
  // A new agent waits for its machine's next sample, 30 seconds after the last.
  const more = [...list, { id: 't3', pid: 300, machine: null }]
  detached.sampleMemory(v, more, host, at + 29000)
  assert.equal(calls.length, 0)
  detached.sampleMemory(v, more, host, Date.now() + 30000)
  await Promise.all(tasks)
  assert.deepEqual(calls.filter(c => c[0] === 'exec').map(c => c[3].on), [undefined, 'r'])
  assert.equal(detached.memoryOf(v, more[2]), '10 MB')
  pane.checking = true
})

test('memory is sampled only for rows on screen', () => {
  pane.checking = false
  const sampled = []
  view.detachedMemory = undefined
  pane.exec = async () => { sampled.push(1); return { code: 1, stdout: '' } }
  view.state.folds['group:detached'] = true
  render()
  assert.equal(calls.filter(c => c[0] === 'exec').length, 0)
  pane.checking = true
})

test('formats memory and spares killed branches that have a pane or a space label', () => {
  assert.equal(detached.formatMemory(1536 * 1024), '1.5 GB')
  assert.equal(detached.formatMemory(100), '1 MB')
  const list = [
    { address: 'a', state: 'live' }, { address: 'b', parent: 'a', state: 'live' },
    { address: 'c', parent: 'b', state: 'live' }, { address: 'd', parent: 'a', state: 'live' },
    { address: 'e', parent: 'd', state: 'live' }, { address: 'f', parent: 'a', state: 'live', labels: { 'herdr.space': 's' } },
    { address: 'g', parent: 'a', state: 'finished' },
  ]
  assert.deepEqual(detached.killScope('a', list, [{ terminal: 'd' }]).map(t => t.address), ['b', 'c'])
})

test('the Detached badges say unread, never done, and a row badge peeks', () => {
  const tree = render()
  const head = find(tree, 'new-reply-group:detached')
  assert.match(head.accessible, /^1 agent with unreviewed replies$/)
  assert.equal(text(head).trim(), '1 unread')
  assert.equal(head.semanticRole, 'button')
  calls.length = 0
  head.click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['terminal.peek', { terminal: 't3' }]])
  assert.ok(find(render(), 'new-reply-detached-t3'), 'the group stays open')
  view.state.folds['group:detached'] = true
  const folded = find(render(), 'new-reply-group:detached')
  assert.equal(find(render(), 'new-reply-detached-t3'), undefined)
  calls.length = 0
  folded.click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['terminal.peek', { terminal: 't3' }]])
  assert.equal(view.state.folds['group:detached'], true)
  view.state.folds['group:detached'] = false
  render()
  const badge = find(tree, 'new-reply-detached-t3')
  assert.equal(badge.hint, 'Unreviewed replies · Click to open')
  calls.length = 0
  badge.click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [['terminal.peek', { terminal: 't3' }]])
  pane.terminals[2] = { ...pane.terminals[2], created_ms: 1 }
  calls.length = 0
  badge.click({ click_count: 1 }, cx)
  assert.deepEqual(calls, [])
})

test('a detached row lists its letters only when they reach the sidebar', () => {
  select('t2')
  const hint = id => find(render(), 'row' + view.list.findIndex(r => r.id === id)).hint
  assert.match(hint('t2'), /K reattach/)
  assert.doesNotMatch(hint('t3'), /K reattach/)
  view.handle = { focus() {}, is_focused: () => false }
  assert.doesNotMatch(hint('t2'), /K reattach/)
})

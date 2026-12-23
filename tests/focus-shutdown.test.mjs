import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { closeCommand, requestSpaceClose } = await import('../mods/herdr-watchdesk/closing.js')
const { initClose, closeDialog, backgroundClose } = await import('../mods/herdr-watchdesk/closeDialog.js')
const { candidates } = await import('../mods/herdr-watchdesk/idleReview.js')
const { strategy } = await import('../mods/herdr-watchdesk/shutdown.js')

const state = () => ({ rev: 4, pins: {}, records: {}, hiddenSpaces: [] })
let view, props, task, draft, jobs, readState, beforeDelivery
const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
  spawn(fn) { task = fn(cx) }, sleep() { throw Error('unexpected wait') } }
function add(n) {
  const address = 'a' + n, id = 'p' + n
  pane.panes.push({ pane: id, terminal: address, tab: 't', status: 'idle', app: 'pi' })
  pane.agents.push({ address, pane: id, tab: 't', space: 's', status: 'idle', app: 'pi' })
  pane.terminals.push({ address, created_ms: 200 + n, pid: 100 + n, state: 'live', cols: 20, turn: 0,
    foreground: { pid: 500 + n, name: 'node', argv: ['pi'] }, status: 'idle', status_ms: 100,
    program: { key: 'pi', agent: true }, report: { app: 'pi', state: 'idle' } })
}
function shell(n) {
  const t = pane.terminals[n]
  pane.agents = pane.agents.filter(a => a.address !== t.address)
  Object.assign(pane.panes[n], { status: null, app: null })
  pane.terminals[n] = { ...t, program: { shell: true }, foreground: { pid: t.pid }, status: null, report: null }
  return { code: 0, stdout: 'exited\n' }
}
beforeEach(() => {
  draft = ''; task = null; view = {}; jobs = new Map(); readState = state; beforeDelivery = null
  reset({ platform: 'macos', checking: false, options: { confirm_safe_close: false },
    spaces: [{ id: 's', name: 'Test', tabs: [{ id: 't' }] }], panes: [], terminals: [], agents: [],
    rows: () => ({ total: 5, rows: ['─'.repeat(20), draft, '─'.repeat(20), '~/test', '0.0%/0'].map(text => ({ cells: [{ text }] })) }),
    exec: (_, args) => shell(Number(args[2]) - 500) })
  pane.onRun = name => {
    if (!name.startsWith('herdr-watchdesk.graceful:')) return
    beforeDelivery?.()
    beforeDelivery = null
    deliver(name)
  }
  add(0)
})
function deliver(name) {
  backgroundClose(jobs, name.slice('herdr-watchdesk.'.length), readState, cx)
}
function mount() {
  view = {}
  props = { ...calls.findLast(([name]) => name === 'overlay')[1].props, overlay: 'dialog' }
  initClose(view, cx, readState, props)
}
function open(command = 'close-tab:t', beforeInit = null) {
  beforeDelivery = beforeInit
  closeCommand(command, readState)
  if (count('overlay')) mount()
}
const toast = () => calls.findLast(([name]) => name === 'notify')[1]
const count = name => calls.filter(c => c[0] === name).length
function button(id) {
  function find(el) {
    if (!el || typeof el === 'string') return
    if (el.elementId === id) return el
    return el.childNodes.map(find).find(Boolean)
  }
  return find(closeDialog(view, props))
}
const click = id => button(id).click({}, cx)

test('agent-specific manual exits never become queued commands', () => {
  for (const [app, quit] of Object.entries({ pi: '/quit', 'claude-code': '/exit', codex: '/quit',
    copilot: '/exit (each session)', 'gemini-cli': '/quit', opencode: '/exit' })) {
    assert.equal(strategy({ report: { app } }).quit, quit)
  }
  assert.equal(strategy({ report: { app: 'unknown' } }), undefined)
})

test('two Pis exit in order before tab close; no PTY input', async () => {
  add(1); open(); await task
  assert.deepEqual(calls.slice(1).map(c => c[0]), ['notify', 'exec', 'exec', 'tab.close'])
  assert.equal(toast().title, 'Closing gracefully…')
  assert.ok(toast().timeout > 2 * 16000 + 3000)
  assert.deepEqual(calls.slice(2, 4).map(c => c[2].slice(1)), [['100','500'], ['101','501']])
})

test('idle review dismisses the modal while Pi with saved history exits', async () => {
  pane.machines = [{ name: null, layout: 'ready' }]
  Object.assign(pane.agents[0], { seq: 1, since: 500 })
  const load = () => ({ ...state(), records: { a0: { results: [{ key: 'old', seen: true }] } } })
  readState = load
  const [{ target }] = candidates(load(), 4)
  props = { idleReview: true, closeTarget: target, overlay: 'review' }
  view.targetPane = target
  initClose(view, cx, load, props)
  assert.equal(count('exec'), 0)
  click('close'); await task
  assert.equal(count('pane.close'), 1)
  assert.equal(view.finished, true)
  assert.equal(count('close'), 1)
})

test('confirmation preference and duplicate requests', async () => {
  pane.options.confirm_safe_close = true
  open('close-pane:p0')
  assert.equal(count('exec'), 0)
  const first = button('close'); first.click({}, cx); first.click({}, cx)
  await task
  assert.equal(count('exec'), 1)
  assert.equal(count('pane.close'), 1)
})

for (const [label, change] of Object.entries({
  draft: () => { draft = 'summarize this' }, prompt: () => { draft = 'Allow? [y/N]' },
  working: t => { t.status = 'working' }, waiting: t => { t.report.state = 'blocked' },
  unread: t => { t.turn = 2 }, pinned: t => { t.labels = { 'herdr.pinned': '1' } },
  unknown: t => { t.report.app = 'other' }, 'no view': () => { pane.rows = () => null },
  'manual only': t => { t.report.app = 'codex' }, 'stale foreground': t => { t.foreground.pid++ },
})) test(label + ' never silently shuts down', () => {
  open('close-tab:t', () => change(pane.terminals[0]))
  assert.deepEqual(calls.slice(1).map(c => c[0]), ['overlay'])
  click('cancel')
  assert.equal(count('tab.close'), 0)
})

test('failed exit offers retry, cancellation and explicit force, never automatic kill', async () => {
  pane.exec = () => ({ code: 1, stdout: '' })
  open(); await task
  assert.equal(count('tab.close'), 0)
  assert.equal(count('overlay'), 0)
  deliver(toast().action.name); mount()
  assert.ok(button('cancel')); assert.ok(button('force')); assert.ok(button('close').childNodes.includes('Retry'))
  click('close'); await task
  assert.equal(count('tab.close'), 0)
  deliver(toast().action.name); mount()
  click('force')
  assert.equal(count('tab.close'), 1)
})

test('waits for a stale AgentInfo after the original shell returns', async t => {
  pane.exec = () => {
    const saved = pane.agents
    const result = shell(0)
    pane.agents = saved
    return result
  }
  t.mock.method(cx, 'sleep', async () => { pane.agents = [] })
  open(); await task
  assert.equal(count('tab.close'), 1)
})

test('reviewed history on an idle shell does not demand confirmation', () => {
  shell(0)
  closeCommand('close-tab:t', () => ({ ...state(), records: { a0: { results: [{ key: 'old', seen: true }] } } }))
  assert.deepEqual(calls, [['tab.close', { id: 't' }]])
})

for (const status of ['idle', 'working', 'blocked']) for (const plain of [true, false]) test('reviewed history from a closed ' + status + ' sibling does not block ' + (plain ? 'shell' : 'Pi'), async () => {
  if (plain) shell(0)
  const load = () => ({ ...state(), records: { gone: { tab: 't', ended: true, status, results: [{ key: 'old', seen: true }] } } })
  readState = load
  closeCommand('close-tab:t', load)
  await task
  assert.equal(count('exec'), plain ? 0 : 1)
  assert.equal(count('tab.close'), 1)
})

test('Agents last-pane close warns for unread closed siblings before graceful exit', async () => {
  const load = () => ({ ...state(), records: { gone: { tab: 't', ended: true, status: 'idle', results: [{ key: 'old', seen: false }] } } })
  readState = load
  pane.options.confirm_safe_close = true
  closeCommand('close-pane:p0', load)
  const target = calls[0][1].props.closeTarget
  Object.assign(target, { fromChrome: false, fromAgents: true })
  pane.options.confirm_safe_close = false
  calls.length = 0
  deliver('herdr-watchdesk.graceful:' + encodeURIComponent(JSON.stringify({ target })))
  mount()
  assert.equal(count('exec'), 0)
  assert.match(closeDialog(view, props).accessible, /other unreviewed replies/)
  click('close'); await task
  assert.equal(count('exec'), 1)
  assert.equal(count('pane.close'), 1)
})

test('reviewed Pi history with stale pane app does not keep a returned shell waiting', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(cx, 'sleep', async ms => { now += ms })
  const load = () => ({ ...state(), records: { a0: { results: [{ key: 'old', seen: true }] } } })
  add(1)
  pane.exec = () => {
    const result = shell(0)
    pane.panes[0].app = 'pi'
    return result
  }
  readState = load
  closeCommand('close-pane:p0', load)
  await task
  assert.equal(count('pane.close'), 1, view.failure)
})

test('a stale terminal report times out even after process exit', async t => {
  let now = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(cx, 'sleep', async ms => { now += ms })
  pane.exec = () => ({ code: 0, stdout: 'exited' })
  open(); await task
  assert.match(toast().body, /timed out/)
  assert.equal(count('overlay'), 0)
  assert.equal(count('tab.close'), 0)
  assert.equal(count('exec'), 1)
})

test('cancel during shutdown leaves the shell open', async () => {
  let finish
  pane.exec = () => new Promise(resolve => { finish = resolve })
  open()
  assert.equal(count('overlay'), 0)
  const cancel = toast().action.name
  deliver(calls[0][0])
  assert.equal(count('exec'), 1)
  assert.equal(toast().title, 'Close already in progress')
  deliver(cancel)
  deliver(calls[0][0])
  assert.equal(toast().title, 'Cancellation still finishing')
  finish(shell(0)); await task
  assert.equal(jobs.size, 0)
  assert.equal(count('tab.close'), 0)
})

test('overlapping sibling requests start only one shutdown per space', async () => {
  add(1)
  let finish
  pane.exec = () => new Promise(resolve => { finish = resolve })
  open('close-pane:p0')
  closeCommand('close-pane:p1', state)
  assert.equal(count('exec'), 1)
  assert.equal(toast().title, 'Close already in progress')
  finish(shell(0)); await task
  assert.deepEqual(calls.at(-1), ['pane.close', { pane: 'p0' }])
})

test('a pane already gone emits no stale failure notification', async () => {
  pane.exec = () => {
    pane.panes = []
    return { code: 1, stdout: '' }
  }
  open('close-pane:p0'); await task
  assert.equal(count('notify'), 1)
  assert.equal(toast().title, 'Closing gracefully…')
  assert.equal(count('pane.close'), 0)
})

test('a replacement agent cannot inherit a shutdown or close', async () => {
  add(1)
  pane.exec = () => { pane.terminals[1].foreground.pid++; return shell(0) }
  open(); await task
  assert.equal(count('exec'), 1)
  assert.equal(count('tab.close'), 0)
})

for (const plain of [true, false]) test('chrome can dismiss a finished ' + (plain ? 'shell' : 'agent') + ' split', () => {
  add(1)
  if (plain) shell(0)
  pane.options.confirm_safe_close = true
  pane.terminals[0].state = 'finished'
  pane.terminals[0].exit_code = 0
  pane.agents = pane.agents.filter(a => a.address !== 'a0')
  open('close-pane:p0')
  const close = button('close')
  close.click({}, cx); close.click({}, cx)
  assert.equal(count('exec'), 0)
  assert.deepEqual(calls.filter(c => c[0] === 'pane.close'), [['pane.close', { pane: 'p0' }]])
})

for (const seen of [true, false]) for (const pid of [601, 100]) test(`explicit close tolerates rotating shell PID ${pid}, seen=${seen}`, () => {
  shell(0)
  pane.options.confirm_safe_close = true
  pane.terminals[0].foreground = { pid: 600, name: 'sleep' }
  const load = () => ({ ...state(), records: { a0: { results: [{ key: 'old', seen }] } } })
  closeCommand('close-tab:t', load)
  props = { ...calls[0][1].props, overlay: 'dialog' }
  initClose(view, cx, load, props)
  const close = button('close')
  pane.terminals[0].foreground.pid = pid
  close.click({}, cx)
  assert.equal(count('tab.close'), 1)
})

test('unconfirmed shell close stops if a command starts during replacement', async t => {
  shell(0)
  pane.options.keep_spaces = true
  t.mock.method(cx, 'sleep', async () => {
    pane.spaces[0].tabs.push({ id: 'new' })
    pane.panes.push({ tab: 'new', pane: 'new', terminal: 'new' })
    pane.terminals.push({ address: 'new', state: 'live' })
    pane.terminals[0].foreground.pid = 601
  })
  open(); await task
  assert.equal(count('tab.new'), 1)
  assert.equal(count('tab.close'), 0)
})

test('space with only a reviewed shell goes directly to native confirmation', () => {
  shell(0)
  requestSpaceClose({ state: { ...state(), records: { a0: { results: [{ key: 'old', seen: true }] } } } }, 's')
  assert.deepEqual(calls, [['space.close', { id: 's' }]])
})

test('space close sees an unread bookmark after return to shell without mutating the record', () => {
  shell(0)
  const saved = { ...state(), records: { a0: { results: [{ key: 'old', seen: false }] } } }
  const before = structuredClone(saved)
  requestSpaceClose({ state: saved, mirrorRev: 4 }, 's')
  assert.equal(count('space.close'), 0)
  assert.equal(count('overlay'), 1)
  assert.deepEqual(saved, before)
})

test('shell without agents keeps the native fast path', () => {
  shell(0); closeCommand('close-tab:t', state)
  assert.deepEqual(calls, [['tab.close', { id: 't' }]])
})

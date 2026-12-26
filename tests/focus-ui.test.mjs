import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, mountDialog, pane, reset, settle, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Watchdesk } = await import('../mods/herdr-watchdesk/main.js')
const { options } = JSON.parse(readFileSync(new URL('../layouts/herdr-watchdesk.json', import.meta.url)))
const path = '/long/work/project/client/features/checkout'
const title = 'Validate order ' + 'details '.repeat(28) + 'invoice'
let view
const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => true }),
  notify() {}, stop_propagation() {}, timer,
}

beforeEach(() => {
  reset({
    options: { empty: true, shells: true, helpers: true, density: 'detailed', counts: true },
    spaces: [{ name: 'Store', id: 's', active: true, tabs: [
      { id: 't', name: '2', named: false, active: true },
      { id: 'log', name: 'API logs', named: true },
    ] }],
    panes: [
      { pane: 'p', terminal: 'a', tab: 't', cwd: path, focused: true, name: 'Payments' },
      { pane: 'q', terminal: 'z', tab: 'log', cwd: path, title: path },
      // Keep a real group for the expanded parent/child navigation tests.
      { pane: 'panel', mod: 'files', tab: 't', cwd: path },
    ],
    terminals: [
      { address: 'a', title, status: 'working', program: { name: 'Codex', agent: true } },
      { address: 'h', parent: 'a', title: 'Tax specialist', status: 'blocked' },
      { address: 'z', program: { name: 'zsh', shell: true } },
    ],
  })
  view = new Watchdesk()
  view.init({}, cx)
})

function find(el, id) {
  if (!el || typeof el === 'string') return
  if (el.elementId === id) return el
  for (const child of el.childNodes) {
    const match = find(child, id)
    if (match) return match
  }
}
const text = (el) => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
const render = () => view.render(cx)
const key = (key, shift = false) => render().keydown({ key, modifiers: { shift } }, cx)
function filter(query) {
  view.input.set_value(query)
  view.input.fire('change', cx)
  return render()
}
function line(id, group) {
  const tree = render()
  const n = view.list.findIndex((r) => r.id === id && r.group === group)
  assert.ok(n >= 0, id)
  return find(tree, 'row' + n)
}
function complete() {
  pane.terminals[0].status = 'done'
  render()
  pane.terminals[0].status = 'working'
}

test('tab and pane actions overlay their own row with title, type, project and real target', () => {
  const count = render().childNodes.length
  for (const [id, kind, expected] of [['t', 'tab', /Task 2.*Task · Codex.*Payments.*Store/],
    ['a', 'pane', /Payments.*Pane · Codex.*Validate order.*Store/]]) {
    line(id).rightDown({}, cx)
    const root = render()
    assert.equal(root.childNodes.length, count)
    const list = find(root, 'focus-list')
    const popup = list.childNodes[view.at]
    assert.equal(list.childNodes.length, view.list.length)
    assert.equal(popup.corner, 'top_left')
    assert.equal(popup.childNodes[0].elementId, 'row' + view.at)
    const panel = find(popup, kind + '-actions-' + id)
    assert.match(text(panel), expected)
    assert.ok(find(panel, 'action-Pin'))
    if (id === 't') assert.ok(find(panel, 'action-Close task'))
    find(panel, id === 'a' ? 'action-Rename pane' : 'action-Rename').click({}, cx)
    assert.equal(view.menu, null)
  }
  assert.deepEqual(calls, [['tab.rename', { id: 't' }], ['pane.rename', { pane: 'p' }]])
})

test('space menu fits Hide and Show details with bottom padding when the window has room', t => {
  line('s').rightDown({}, cx)
  const panel = () => find(render(), 'space-actions-s')
  assert.equal(panel().maxHeight, 360) // no native viewport during checks
  viewportHost(t, 1000, 800)
  const menu = panel()
  assert.ok(menu.maxHeight >= 420, 'allow the heading, thirteen 26px actions and padding')
  assert.equal(menu.paddingY, 8)
  assert.equal(menu.childNodes.length, 14)
  assert.ok(find(menu, 'action-Capture idea…'))
  assert.deepEqual(menu.childNodes.slice(-2).map(item => item.elementId), ['action-Hide from Spaces', 'action-Show details'])
})

test('short zoomed menus scroll to keyboard choices and reset when reopened', t => {
  viewportHost(t, 480, 420)
  pane.zoom = 1.5
  line('s').rightDown({}, cx)
  const menu = find(render(), 'space-actions-s')
  assert.equal(menu.maxHeight, 248)
  assert.equal(menu.scrollbarY, true)
  assert.equal(menu.scrollHandle, view.menuScroll)
  const requests = []
  view.menuScroll.scroll_to_item = index => requests.push(index)
  key('up')
  assert.equal(view.choice, 'Show details')
  key('up')
  assert.equal(view.choice, 'Hide from Spaces')
  key('down')
  key('down')
  assert.equal(view.choice, 'New discussion…')
  key('escape')
  line('t').rightDown({}, cx)
  assert.deepEqual(requests, [13, 12, 13, 1, 0])
})

test('one anchored menu across Inbox and live groups, safe dismissal on outside press, Escape and regrouping', () => {
  pane.terminals[0].status = 'done'
  view.state.page = 'Inbox'
  view.state.folds['group:done'] = false
  line('a', 'done').rightDown({}, cx)
  const list = find(render(), 'focus-list')
  assert.equal(list.childNodes.filter((el) => find(el, 'pane-actions-a')).length, 1)
  assert.equal(view.list[view.at].group, 'done')
  find(list, 'pane-actions-a').outside({}, cx)
  assert.equal(view.menu, null)
  pane.terminals[0].status = 'working'
  view.state.page = 'Agents'
  line('a', 'working').rightDown({}, cx)
  key('escape')
  assert.equal(view.menu, null)
  line('a', 'working').rightDown({}, cx)
  pane.terminals[0].status = 'idle'
  assert.ok(!find(render(), 'pane-actions-a'))
  assert.equal(view.menu, null)
  assert.deepEqual(calls, [])
})

test('arrow keys retain hierarchy and Shift+F10 navigates actions without activating rows', () => {
  key('right')
  key('right')
  assert.equal(view.list[view.at].id, 'a')
  key('left')
  assert.equal(view.state.folds.a, true)
  key('left')
  assert.equal(view.list[view.at].id, 't')
  key('f10', true)
  assert.ok(find(render(), 'tab-actions-t'))
  key('down')
  assert.equal(view.choice, 'Rename')
  key('up')
  key('enter')
  assert.equal(view.state.pins.t, true)
  assert.equal(view.menu, null)
  key('space')
  assert.ok(!find(render(), 'pane-actions-a'))
  assert.ok(!view.list.some((r) => r.id === 'a'))
  assert.deepEqual(calls, [])
})

test('working Pi pane shows its task only once', () => {
  const task = 'Find Local Coding Models for Ollama'
  delete pane.panes[0].name
  pane.options.density = 'watchdesk'
  Object.assign(pane.terminals[0], { program: { key: 'pi', name: 'Pi', agent: true },
    report: { state: 'working', msg: task } })
  for (const suffix of ['', ' - checkout']) {
    pane.terminals[0].title = 'π - ' + task + suffix
    const row = line('a')
    assert.match(text(row), /π - Find Local.*Working/)
    assert.equal(text(row).split(task).length - 1, 1, text(row))
    assert.equal(row.accessible.split(task).length - 1, 1)
  }
  pane.options.density = 'detailed'
  assert.equal(text(line('a')).split(task).length - 1, 1)
  pane.terminals[0].report.msg = task + ': checking memory'
  assert.match(text(line('a')), /checking memory/)
})

test('automatic numbers, custom names, mod tabs and long paths keep full metadata', () => {
  const original = structuredClone(pane)
  assert.match(text(line('t')), /Task 2.*Codex · Payments/)
  assert.match(text(line('a')), /Payments.*Working.*Codex.*Validate order/)
  assert.ok(line('a').accessible.includes(title))
  assert.ok(line('a').accessible.includes(path))
  assert.match(text(line('log')), /API logs/)
  view.state.folds.log = false
  assert.match(text(line('z')), /….*checkout/)
  assert.ok(line('z').accessible.includes(path))
  assert.deepEqual(pane, original)
  pane.spaces[0].tabs[0].named = true
  assert.doesNotMatch(text(line('t')), /Task 2/)
  pane.spaces[0].tabs.push({ id: 'm', name: '3' })
  pane.panes.push({ tab: 'm', mod: 'files', title: 'Files' })
  assert.match(text(line('m')), /Task 3.*Panel · Files/)
})

test('instant filtering unfolds ancestors temporarily, explains scope and clears by button or Escape', () => {
  view.state.folds = { s: true, t: true, a: true }
  pane.terminals[0].output = 'secret-marker'
  const tree = filter('tAx')
  assert.deepEqual(view.list.map((r) => [r.id, r.depth]), [['s', 0], ['t', 1], ['a', 2], ['h', 3]])
  assert.match(text(tree), /Spaces · Tasks · Panes · Agents/)
  assert.match(find(tree, 'filter').hint, /No message or output search/)
  assert.match(text(filter('secret-marker')), /No matches/)
  find(render(), 'clear').click({}, cx)
  assert.equal(view.input.value(), '')
  render()
  assert.deepEqual(view.list.map((r) => r.id), ['s'])
  view.state.page = 'Agents'
  view.state.hiddenSpaces = ['s']
  assert.match(text(filter('checkout')), /Agents across all spaces.*Store \/ Task 2/)
  assert.ok(!view.list.some((r) => r.id === 'z'))
  key('escape')
  assert.equal(view.query, '')
  assert.deepEqual(view.state.folds, { s: true, t: true, a: true })
  assert.deepEqual(calls, [])
})

test('current status remains independent of pending replies and the review switch', () => {
  complete()
  view.state.folds['reviews:a'] = false
  const saved = structuredClone(view.state.records.a.results)
  for (const [status, label] of [['working', 'Working'], ['blocked', 'Needs you'], ['idle', 'Idle'],
    ['error', 'Failed'], ['unrecognized', 'Unknown']]) {
    pane.terminals[0].status = status
    const node = line('a')
    assert.ok(text(node).includes(label))
    assert.ok(node.accessible.includes(label))
    assert.doesNotMatch(text(node), /to review/)
  }
  pane.options.review_rows = false
  assert.doesNotMatch(text(render()), /to review|Reply ·|Mark all/)
  assert.equal(view.counts.done, 0)
  pane.options.review_rows = true
  assert.doesNotMatch(text(render()), /to review|Reply ·/)
  assert.deepEqual(view.state.records.a.results, saved)
  assert.deepEqual(calls, [])
})

test('Herdr done, seen idle and an ended session use distinct labels', () => {
  pane.agents = [{ address: 'a', status: 'done' }]
  assert.match(text(line('a')), /Turn complete/)
  pane.agents[0].status = 'idle'
  assert.match(text(line('a')), /Idle/)
  pane.agents = []
  pane.terminals[0].state = 'finished'
  assert.match(text(line('a')), /Ended/)
})

test('212 logical pixels at zoom keep status and counts below the title and bound popup width', () => {
  complete()
  pane.zoom = 1.5
  render().resize({ width: 318 }, cx)
  assert.equal(view.narrow, true)
  const agent = line('a')
  assert.match(text(agent), /Working/)
  assert.ok(!agent.childNodes.some((c) => c.elementId === 'reviews2'))
  assert.ok(!find(agent, 'reviews2'))
  assert.ok(line('h').indent < 32)
  agent.rightDown({}, cx)
  assert.ok(find(render(), 'pane-actions-a').width <= 200)
  key('escape')
  render().resize({ width: 450 }, cx)
  assert.equal(view.narrow, false)
  assert.ok(!line('a').childNodes.some((c) => c.elementId === 'reviews2'))
})

test('Look explains switches, resets are scoped, and New tab targets the active project even when hidden', () => {
  assert.equal(options.review_rows, undefined)
  for (const option of Object.values(options)) assert.ok(option.description, option.label)
  view.state.hiddenSpaces = ['s']
  const tab = find(render(), 'new-tab')
  assert.match(tab.accessible, /New task in Store.*checkout/)
  tab.click({}, cx)
  find(render(), 'settings').click({}, cx)
  const settings = mountDialog(Watchdesk, view, cx)
  assert.match(text(settings.render()), /Reset Watchdesk width to 300 px.*Reset Watchdesk pins and folds/)
  settings.click('pick-Watchdesk options in Look…')
  assert.deepEqual(calls[0], ['tab.new', { space: 's' }])
  assert.deepEqual(calls.at(-1), ['app.settings', { section: 'look' }])
  assert.equal(calls.find(([name]) => name === 'overlay')[1].kind, 'dialog')
})

test('saved titles stay out of filtering even with legacy settings', () => {
  complete()
  pane.terminals[0].title = 'New task'
  const saved = structuredClone(view.state.records.a.results)
  for (const page of ['Agents', 'Spaces']) {
    view.state.page = page
    pane.options.review_rows = false
    const hidden = filter('validate order')
    assert.match(text(hidden), /No matches/)
    assert.doesNotMatch(find(hidden, 'filter').hint, /reply titles/)
    pane.options.review_rows = true
    assert.match(text(render()), /No matches/)
  }
  assert.deepEqual(view.state.records.a.results, saved)
  assert.deepEqual(calls, [])
})

test('compact tabs retain the preview and filters handle aliases, full paths and program names', () => {
  pane.options.group_spaces = true
  pane.options.density = 'compact'
  pane.spaces.push({ id: 's2', name: 'Same folder', folder: path, tabs: [{ id: 't2', name: '2' }] })
  assert.match(text(line('t')), /Task 2 · Space 1 · Codex · Payments/)
  assert.match(text(line('t2')), /Task 2 · Space 2/)
  assert.equal(view.list.filter((r) => r.i?.kind === 'space').length, 1)
  assert.match(text(filter('same folder')), /Store/)
  assert.match(text(filter('client/features')), /checkout/)
  assert.match(text(filter('codex')), /Payments/)
  assert.ok(!view.list.some((r) => r.id === 'log'))
  assert.deepEqual(calls, [])
})

test('an arriving reply cannot redirect a keyboard action to Mark all as reviewed', () => {
  line('a').rightDown({}, cx)
  key('down')
  key('down')
  assert.equal(view.choice, 'Move to…')
  key('down')
  assert.equal(view.choice, 'Rename pane')
  pane.terminals[0].status = 'done'
  key('enter')
  assert.equal(view.state.records.a.results.length, 1)
  assert.deepEqual(calls, [['pane.rename', { pane: 'p' }]])
})

test('reloading Watchdesk restores review state, pins, folds, hidden spaces and page without reopening menus', (t) => {
  complete()
  pane.options = { ...pane.options, remember: true, resume: true, review_rows: false }
  view.state.pins.a = true
  view.state.folds['group:done'] = false
  view.state.hiddenSpaces = ['s']
  pane.terminals[0].status = 'working'
  view.state.page = 'Agents'
  line('a', 'working').rightDown({}, cx)
  const saved = JSON.stringify(view.state)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let writes = 0
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem(name) { assert.equal(name, 'herdr-watchdesk.v1'); return saved },
    setItem(name, value) {
      assert.equal(name, 'herdr-watchdesk.v1')
      assert.deepEqual(JSON.parse(value), JSON.parse(saved))
      writes++
    },
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  pane.checking = false
  view = new Watchdesk()
  view.init({}, { ...cx, timer: { every() {} }, spawn() {} })
  assert.doesNotMatch(text(render()), /to review|Reply ·/)
  assert.equal(writes, 0)
  settle(cx)
  assert.equal(view.menu, null)
  assert.equal(view.counts.done, 0)
  assert.equal(writes, 1)
  pane.options.review_rows = true
  assert.doesNotMatch(text(render()), /to review/)
  settle(cx)
  assert.equal(writes, 1)
  assert.ok(calls.every(([order]) => Array.isArray(order)))
})

const { tipLayout, wrapField } = await import('../mods/herdr-watchdesk/tips.js')

function tipTarget(id) {
  const node = line(id)
  return find(node, 'space-title-' + id) ?? find(node, 'row-title-' + view.list.findIndex(r => r.id === id)) ?? node
}

function viewportHost(t, width, height) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    viewport_size: () => ({ width, height }),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete globalThis.window
  })
}

function tooltipHost(t, width = 1000, height = 640) {
  viewportHost(t, width, height)
  let pending
  const context = { ...cx, timer: { after(ms, fn) {
    assert.ok(ms > 0)
    pending = fn
    return { cancel() { pending = null } }
  } } }
  return (id, bounds = { x: 0, y: 20, width: 250, height: 30 }) => {
    const node = tipTarget(id)
    node.hoverChange(true, context)
    node.motion({ bounds }, context)
    assert.ok(!find(render(), 'focus-tip'))
    return () => { pending?.(context); return find(render(), 'focus-tip') }
  }
}

test('space, tab and chat hover cards have bounded, non-repeated fields and no unbounded native tooltip', (t) => {
  const hover = tooltipHost(t)
  pane.panes[0].title = title
  const original = structuredClone(pane)
  for (const id of ['s', 't', 'a']) {
    const card = hover(id)()
    assert.equal(card.width, 336)
    assert.ok(card.maxHeight <= 116)
    assert.equal(text(card).split(path).length, 2)
    assert.ok(text(card).split('Store').length <= 2)
    assert.ok(text(card).split('Payments').length <= 2)
    assert.ok(text(card).split('Validate order').length <= 2)
    assert.ok(card.childNodes.length <= 5)
    assert.ok(card.childNodes.every((line) => Array.from(text(line)).length <= 56))
    const node = line(id)
    assert.ok(!Object.hasOwn(node, 'hint'))
    if (id !== 's') assert.ok(node.accessible.includes(title))
    tipTarget(id).hoverChange(false, cx)
    assert.ok(!find(render(), 'focus-tip'))
  }
  assert.deepEqual(pane, original)
  assert.deepEqual(calls, [])
})

test('edge placement flips above or below and aligns left or right at 150% zoom', (t) => {
  const hover = tooltipHost(t, 480, 420)
  pane.zoom = 1.5
  for (const x of [0, 240]) for (const y of [0, 375]) {
    const bounds = { x, y, width: 240, height: 45 }
    const card = hover('s', bounds)()
    const popup = find(render(), 'focus-tip-anchor')
    const corner = (y ? 'bottom_' : 'top_') + (x ? 'right' : 'left')
    assert.equal(popup.corner, corner)
    const left = x ? x + bounds.width - card.width * pane.zoom : x
    const top = y ? y - card.maxHeight * pane.zoom : y + bounds.height
    assert.ok(left >= 0 && left + card.width * pane.zoom <= 480)
    assert.ok(top >= 0 && top + card.maxHeight * pane.zoom <= 420)
    tipTarget('s').hoverChange(false, cx)
  }
  const small = tipLayout({ width: 212, height: 170 }, { x: 0, y: 70, width: 205, height: 30 }, 1, false)
  assert.ok(small.height <= 70 && small.width < 212)
})

test('a folder used as both terminal title and path appears once, including in the tab preview', (t) => {
  const hover = tooltipHost(t)
  view.state.folds.log = false
  for (const id of ['z', 'log']) {
    const card = hover(id)()
    assert.equal(text(card).split(path).length, 2)
    assert.equal(card.accessible.split(path).length, 2)
    tipTarget(id).hoverChange(false, cx)
  }
})

test('moving, scrolling, menus, filtering and Escape dismiss pending or visible tips safely', (t) => {
  const hover = tooltipHost(t)
  const flush = hover('a')
  tipTarget('a').hoverChange(false, cx)
  assert.ok(!flush())
  hover('t')()
  find(render(), 'focus-list').wheel({}, cx)
  assert.ok(!find(render(), 'focus-tip'))
  hover('a')()
  line('a').rightDown({}, cx)
  assert.ok(!find(render(), 'focus-tip'))
  key('escape')
  hover('a')()
  key('escape')
  assert.ok(!find(render(), 'focus-tip'))
  hover('a')()
  assert.ok(!find(filter('not-present'), 'focus-tip'))
  assert.ok(!find(filter(''), 'focus-tip'))
  assert.deepEqual(calls, [])
})

test('I and Show details expose full Unicode titles and paths, with keyboard paging and dismissal', (t) => {
  tooltipHost(t, 290, 270)
  const longPath = 'C:\\work\\' + '📚注文'.repeat(55) + '\\checkout'
  const longTitle = 'Révision 👩🏾‍💻 ' + 'unbroken'.repeat(60)
  pane.panes[0].cwd = longPath
  pane.terminals[0].title = longTitle
  assert.equal(wrapField(longTitle, 15).join(''), longTitle)
  assert.equal(wrapField(longPath, 12).join(''), longPath)
  line('a').rightDown({}, cx)
  find(render(), 'action-Show details').click({}, cx)
  const card = find(render(), 'focus-tip')
  assert.ok(card.accessible.includes(longTitle))
  assert.ok(card.accessible.includes(longPath))
  assert.ok(card.width < 290 && card.maxHeight < 270)
  const contents = find(card, 'focus-details').childNodes.map(text).join('')
  assert.ok(contents.includes(longTitle) && contents.includes(longPath))
  card.outside({}, cx)
  assert.ok(!find(render(), 'focus-tip'))
  key('i')
  assert.ok(find(render(), 'focus-details'))
  key('pagedown')
  assert.ok(view.tip.at > 0)
  key('pageup')
  assert.equal(view.tip.at, 0)
  key('escape')
  assert.ok(!find(render(), 'focus-tip'))
  view.input.fire('focus', cx)
  key('i')
  assert.ok(!find(render(), 'focus-tip'))
  assert.deepEqual(calls, [])
})

test('composite shell titles retain their full label without echoing the path on hover', (t) => {
  const hover = tooltipHost(t)
  view.state.folds.log = false
  pane.panes[1].title = 'Build · ' + path
  const card = hover('z')()
  assert.equal(text(card).split(path).length, 2)
  assert.match(text(card), /Build/)
  assert.ok(card.accessible.includes(pane.panes[1].title))
})

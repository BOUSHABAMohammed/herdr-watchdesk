import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { mountDialog, pane, reset, settle, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { dimensions, projectViewport } = await import('../mods/herdr-watchdesk/projectHeaders.js')
const { assignNewColors, colorChoices, isHex, paneSelection, pruneColors, setProjectColor } = await import('../mods/herdr-watchdesk/colors.js')
const cx = { focus_handle: () => ({ focus() {}, is_focused: () => false }), stop_propagation() {}, notify() {}, timer, spawn() {} }
const theme = { chrome: '#101114', foreground: '#eeeeee', accent: '#82ccff', hover: '#ffffff0d', muted: '#909090' }
function setup() {
  reset({ theme, options: { project_headers: 'balanced', empty: true, row_actions: 'hover' },
    spaces: [{ id: 'a', name: 'Design', active: true, tabs: [{ id: 'task', name: 'Idea', active: true }] },
      { id: 'b', name: 'Build', tabs: [] }], panes: [] })
  const v = new Focus()
  v.init({}, cx)
  const elements = function* (node) {
    if (typeof node !== 'object') return
    yield node
    for (const child of node.childNodes) yield* elements(child)
  }
  const get = id => [...elements(v.render(cx))].find(node => node.elementId === id)
  return { v, get, elements, dialog: () => mountDialog(Focus, v, cx) }
}

test('headers keep row indices, expose responsive actions and support Classic', () => {
  const { get, v, elements } = setup()
  for (const width of [212, 270, 390]) {
    get('focus').resize({ width }, cx)
    const project = get('row0')
    assert.match(project.fillColor, /^#[a-f0-9]{6}$/)
    assert.ok([...elements(project)].some(node => node.asset === 'mods/herdr-watchdesk/folder-open.svg'))
    assert.equal(get('focus-list').childNodes.length, v.list.length)
    project.hoverChange(true, cx)
    assert.ok(get('close-space-a'))
    const actions = ['new-tab-a', 'close-space-a', 'project-menu-a']
    assert.deepEqual(get('row0').childNodes.map(node => node.elementId).filter(id => actions.includes(id)),
      width >= 270 ? actions : actions.slice(1))
    get('project-menu-a').click({ click_count: 1 }, cx)
    assert.ok(get('action-New task'))
    v.menu = null
    project.hoverChange(false, cx)
    assert.equal(get('close-space-a'), undefined)
  }
  pane.options.project_headers = 'classic'
  assert.ok(![...elements(get('row0'))].some(node => node.asset === 'mods/herdr-watchdesk/folder-open.svg'))
})

test('custom dimensions are bounded, cancellable and resettable', () => {
  const { v, get, dialog } = setup()
  pane.options.project_headers = 'custom'
  function open() {
    get('settings').click({}, cx)
    dialog().click('pick-Custom project headers…')
    return dialog()
  }
  let d = open()
  d.click('gap1'); d.click('cancel')
  assert.equal(v.state.headerDimensions, undefined)
  d = open(); d.click('gap1'); d.click('apply'); get('row0')
  assert.equal(v.headerStyle.gap, 10)
  d = open(); d.click('reset'); d.click('apply'); get('row0')
  assert.deepEqual(v.headerStyle, dimensions({ height: -1, gap: 999 }))
})

test('custom color validates the dialog reply and reaches the pane palette', () => {
  const { v, get, dialog } = setup()
  get('row0').rightDown({}, cx)
  get('action-Color…').click({}, cx)
  dialog().click('pick-custom')
  const d = dialog()
  d.copy.input.set_value('#ABC'); d.click('apply-hex')
  assert.ok(d.get('dialog-alert'))
  d.copy.input.set_value('#E892A4'); d.click('apply-hex')
  get('row0')
  assert.equal(v.spaceTints.get('a'), '#e892a4')
  assert.deepEqual(v.state.recentColors, ['#e892a4'])
  assert.equal(paneSelection(theme, '#e892a4').bar, '#e892a4')
  assert.ok(colorChoices(v, { id: 'b' }).some(c => c.token === '#e892a4' && c.hint))
})

test('remount keeps manual colors, recent HEX, hidden projects, dimensions and automatic assignment baseline', t => {
  const { v, get } = setup()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let saved
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem() { return saved }, setItem(_, value) { saved = value },
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  pane.checking = false
  pane.options.auto_project_colors = true
  pane.machines = [{ name: null, layout: 'ready' }]
  get('row0')
  v.state.colors = { a: 'none', b: '#e892a4' }
  v.state.hiddenSpaces = ['b']
  v.state.recentColors = ['#e892a4']
  v.state.headerDimensions = dimensions({ height: 40 })
  get('row0'); settle(cx)
  const restored = new Focus()
  restored.init({}, cx)
  pane.spaces.push({ id: 'c', name: 'New', tabs: [] })
  restored.render(cx)
  assert.equal(restored.state.headerDimensions.height, 40)
  assert.deepEqual(restored.state.recentColors, ['#e892a4'])
  assert.equal(restored.state.colors.a, 'none')
  assert.ok(isHex(restored.state.colors.c))
  assert.notEqual(restored.state.colors.c, '#e892a4')
  assert.deepEqual(restored.state.hiddenSpaces, ['b'])
  restored.state.hiddenSpaces = []
  restored.render(cx)
  assert.equal(restored.spaceTints.get('b'), '#e892a4')
})

test('automatic colors seed each machine, preserve none, reserve hidden colors and balance reuse', () => {
  const v = { t: theme, state: { hiddenSpaces: ['hidden'], colors: { hidden: '#ee879b' } }, options: { auto_project_colors: true } }
  const data = { machines: [{ name: null, layout: 'ready' }], spaces: [{ id: 'original' }] }
  const update = () => assignNewColors(v, data, data.spaces)
  update()
  data.spaces.push(...Array.from({ length: 23 }, (_, i) => ({ id: 'new' + i })))
  update()
  assert.equal(v.state.colors.original, undefined)
  assert.equal(new Set(Object.values(v.state.colors)).size, 24)
  data.spaces.push({ id: 'extra' }); update()
  assert.ok(isHex(v.state.colors.extra))
  setProjectColor(v.state, { id: 'new0' }, 'none')
  v.options.auto_project_colors = false
  data.spaces.push({ id: 'manual' }); update()
  v.options.auto_project_colors = true
  data.machines.push({ name: 'remote', layout: 'ready' })
  data.spaces.push({ id: 'remote/existing', machine: 'remote' }); update()
  const before = structuredClone(v.state.colors)
  data.spaces.reverse(); update()
  assert.deepEqual(v.state.colors, before)
  assert.equal(v.state.colors.new0, 'none')
  assert.equal(v.state.colors.manual, undefined)
  assert.equal(v.state.colors['remote/existing'], undefined)
  reset({ machines: data.machines })
  pruneColors(v.state, data.spaces, undefined, 0)
  pruneColors(v.state, data.spaces, undefined, 90000)
  assert.equal(v.state.colors.hidden, '#ee879b')
})

test('a partial or disconnected remote snapshot does not delete colors', () => {
  const remote = { name: 'remote', layout: 'ready' }
  reset({ machines: [remote] })
  const state = { colors: { 'remote/a': 'ansi2' } }
  pruneColors(state, [], undefined, 0)
  assert.equal(state.colors['remote/a'], 'ansi2')
  remote.layout = 'loading'
  pruneColors(state, [], undefined, 100000)
  remote.layout = 'ready'
  pruneColors(state, [], undefined, 120000)
  assert.equal(state.colors['remote/a'], 'ansi2')
  pruneColors(state, [{ id: 'remote/a' }], undefined, 125000)
  pruneColors(state, [], undefined, 240000)
  assert.equal(state.colors['remote/a'], 'ansi2')
  pruneColors(state, [], undefined, 305000)
  assert.equal(state.colors['remote/a'], undefined)
})

test('scroll context uses measured rows, gaps and active project boundaries', () => {
  const a = { kind: 'space', active: true }, b = { kind: 'space' }
  const rows = [a, {}, b, {}].map(i => ({ i }))
  const at = top => projectViewport(rows, [32, 50, 32, 80], dimensions(), top, 60)
  assert.equal(projectViewport(rows, [], dimensions(), 0, 60), null)
  assert.equal(at(0).sticky, null)
  assert.equal(at(40).sticky, a)
  assert.equal(at(40).active, null)
  assert.equal(at(90).sticky, null)
  assert.equal(at(123).sticky, b)
  assert.equal(at(90).active, a)
  a.active = false; b.active = true
  assert.equal(at(0).active, b)
  assert.equal(at(40).active, null)
})

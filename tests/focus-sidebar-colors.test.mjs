import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { div, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { paneSelection, sidebarInk, setProjectColor } = await import('../mods/herdr-watchdesk/colors.js')
const { row } = await import('../mods/herdr-watchdesk/ui.js')
const dark = { chrome: '#101114', hover: '#ffffff0d', foreground: '#eeeeee', accent: '#99bbee', ansi2: '#a1c48c' }
const cx = { focus_handle: () => ({ focus() {}, is_focused: () => false }), notify() {} }
const all = el => typeof el === 'string' ? [] : [el, ...el.childNodes.flatMap(all)]
let view

beforeEach(() => {
  reset({ theme: dark, options: { empty: true, guides: true, row_actions: 'hover' },
    spaces: [{ id: 's', name: 'Garden', active: true, tabs: [
      { id: 't', name: '1', active: true }, { id: 'u', name: '2' },
    ] }],
    panes: ['a', 'b'].map(id => ({ tab: 't', terminal: id, pane: 'p-' + id, focused: id === 'a' })),
    terminals: ['a', 'b'].map(address => ({ address, title: address, status: 'idle' })), agents: [],
  })
  view = new Focus()
  view.init({}, cx)
  setProjectColor(view.state, { id: 's' }, 'ansi2')
})

function render() {
  const tree = all(view.render(cx))
  return Object.fromEntries(view.list.map((r, index) => [r.id, tree.find(el => el.elementId === 'row' + index)]))
}
const title = el => all(el).find(e => e.truncated === true)
const bars = el => el.childNodes.filter(e => e.width === 3)

test('space and tabs retain their hue; weight follows the active path and reset restores theme colors', () => {
  const { s, t, u, a } = render()
  for (const item of [s, t, u]) assert.equal(title(item).tint, dark.ansi2)
  for (const item of [s, t, a]) assert.equal(title(item).semibold, true)
  assert.notEqual(title(u).semibold, true)
  assert.equal(title(a).tint, dark.foreground)
  setProjectColor(view.state, { id: 's' }, null)
  const defaults = render()
  assert.equal(title(defaults.t).tint, dark.accent)
  assert.equal(bars(defaults.a)[0].fillColor, dark.accent)
  assert.notEqual(title(defaults.u).tint, dark.ansi2)
})

test('hover and keyboard focus never move the active bar; only a native pane switch moves it', () => {
  const { a, b } = render()
  assert.equal(bars(a)[0].fillColor, dark.ansi2)
  assert.equal(a.fillColor, paneSelection(dark, 'ansi2').fill)
  assert.equal(Object.hasOwn(a, 'hoverStyle'), false)
  assert.equal(b.hoverStyle(div()).fillColor, dark.hover)
  assert.equal(bars(b).length, 0)
  view.handle.is_focused = () => true
  view.at = view.list.findIndex(r => r.id === 'b')
  const focused = render()
  assert.ok(focused.b.childNodes.some(el => el.borderWidth === 2))
  assert.equal(bars(focused.b).length, 0)
  assert.equal(bars(focused.a).length, 1)
  pane.panes.forEach(p => { p.focused = p.terminal === 'b' })
  const switched = render()
  assert.equal(bars(switched.a).length, 0)
  assert.equal(bars(switched.b).length, 1)
  const alias = { ...view.list.find(r => r.id === 'b'), alias: true }
  assert.equal(bars(row(view, alias, 99)).length, 0)
})

test('Classic: only the visible fold containing the active pane gets a bar, never the pane fill', () => {
  pane.options.project_headers = 'classic'
  pane.options.density = 'watchdesk'
  render()
  view.state.folds = { s: false, t: true, u: true }
  const task = render()
  assert.equal(bars(task.t)[0].fillColor, dark.ansi2)
  assert.match(task.t.accessible, /Contains active pane/)
  assert.equal(Object.hasOwn(task.t, 'fillColor'), false)
  assert.equal(bars(task.s).length + bars(task.u).length, 0)
  view.state.folds.s = true
  const space = render().s
  assert.equal(bars(space)[0].fillColor, dark.ansi2)
  assert.match(space.accessible, /Contains active pane/)
  pane.options.density = 'detailed'
  assert.equal(bars(render().s).length, 0)
  pane.options.density = 'watchdesk'
  view.state.folds = { s: false, t: false }
  assert.equal(bars(render().a).length, 1)
})

test('contrast uses the composited hover surface, including light themes and pale ANSI colors', () => {
  assert.equal(sidebarInk(dark.ansi2, dark.chrome, dark.hover), dark.ansi2)
  const light = { ...dark, chrome: '#ffffff', foreground: '#151515', ansi2: '#ccffcc', hover: '#00000010' }
  const ink = sidebarInk(light.ansi2, light.chrome, light.hover)
  assert.notEqual(ink, light.ansi2)
  assert.ok(parseInt(ink.slice(3, 5), 16) > parseInt(ink.slice(1, 3), 16))
  const { title, bar, fill } = paneSelection(light, 'ansi2')
  assert.equal(title, light.foreground)
  assert.notEqual(bar, light.ansi2)
  assert.notEqual(fill, light.chrome)
})

// Map Herdr's native modules to this fixture in the test process only.
export function resolve(name, context, next) {
  if (['herdr', 'gpui-kit', 'gpui-base', 'fs/promises'].includes(name)) return { url: import.meta.url, shortCircuit: true }
  return next(name, context)
}

export const home = () => '/home', keys = () => []
export const calls = []
export let pane
export function reset(current) {
  pane = current
  calls.length = 0
  queued.length = 0
}
// cx.timer.after queues its callback. settle() runs the queue as if each delay had passed.
const queued = []
export const timer = {
  every() {},
  after(ms, fn) {
    const task = { fn, cancelled: false, cancel() { task.cancelled = true } }
    queued.push(task)
    return task
  },
}
export function settle(cx) {
  while (queued.length) {
    const task = queued.shift()
    if (!task.cancelled) task.fn(cx)
  }
}
export const panes = () => pane.panes ?? [pane]
export const run = (...args) => {
  calls.push(args)
  pane.onRun?.(...args)
  if (args[0] === 'pane.split' && pane.splitError) throw Error('Split rejected')
}
export const notify = (args) => run('notify', args)
export const openOverlay = (args) => run('overlay', args)
export const closeOverlay = (id) => run('close', id)
export const terminalRows = (id, start, count) => pane.rows ? pane.rows(id, start, count) : ({
  rows: Array.from({ length: count }, (_, n) => ({ cells: [{ text: pane.sample + (start + n) }] })),
})
export const appHome = () => pane.home ?? '/fixture'
export const unlink = async (path) => run('unlink', path)
export const writeTextFile = async (...args) => {
  if (!pane.write) throw Error('Unexpected write')
  return pane.write(...args)
}
export const hc = async args => {
  run('hc', args)
  if (pane.hc) return pane.hc(args)
  if (args[0] === 'label') return { code: 0, stdout: '' }
  throw Error('Unexpected hc command ' + args[0])
}
export const exec = async (...args) => {
  run('exec', ...args)
  if (pane.exec) return pane.exec(...args)
  return { code: 0, stdout: JSON.stringify({ text: 'Final only' }) }
}
export const shared = key => pane.shared?.[key]
export const setShared = (key, value) => {
  if (pane.sharedError) throw Error('Could not persist')
  pane.shared ??= {}
  pane.shared[key] = structuredClone(value)
}
// Graphite-like tokens. The mod must read status colors from the theme.
export const theme = () => ({ working: '#38b77b', blocked: '#e5484d', ansi3: '#ea9138', ansi1: '#e66566' })
export const props = () => pane.props
export const spaces = () => pane.spaces ?? []
export const knownAgents = async (options) => {
  run('knownAgents', options)
  return pane.available ?? []
}
export const agents = () => pane.agents ?? [], terminals = () => pane.terminals ?? [], machines = () => pane.machines ?? []
export const settings = () => ({ zoom: pane.zoom ?? 1 })
export const layoutOptions = () => pane.options ?? {}, checking = () => pane.checking !== false
export const nextCommand = run, setAgentOrder = run, playSound = run, window = () => ({platform:pane?.platform,buttons:pane?.platform === 'windows'})
export class View {}
export const ScrollHandle = { new: () => ({ scroll_to_item() {}, viewport_size: () => ({ height: 180 }) }) }
export const InputState = { new: ({ placeholder }) => {
  const handlers = {}
  let value = ''
  return {
    placeholder, focus() {}, on(event, fn) { handlers[event] = fn },
    set_value(text) { value = text }, value: () => value,
    fire(event, cx) { handlers[event](null, cx) },
  }
} }
export const Input = { new: () => div() }
export const Popup = { new: (id, trigger) => div().id(id).child(trigger) }
const attached = new WeakSet()
function attachOnce(el) {
  if (!el || typeof el !== 'object') return
  if (attached.has(el)) throw Error('Element attached twice')
  attached.add(el)
}
export function div() {
  const element = { childNodes: [], then: false }
  const proxy = new Proxy(element, {
    get: (target, key) => target[key] ?? ((...args) => {
      if (attached.has(proxy) && ['child','children','content'].includes(key)) throw Error('Modified after attachment')
      if (key === 'child' || key === 'content') attachOnce(args[0])
      if (key === 'children') args[0].forEach(attachOnce)
      if (key === 'on_click') element.click = args[0]
      if (key === 'on_mouse_up') element[args[0] + 'Up'] = args[1]
      if (key === 'on_mouse_down') element[args[0] + 'Down'] = args[1]
      if (key === 'on_mouse_down_out') element.outside = args[0]
      if (key === 'on_key_down') element.keydown = args[0]
      if (key === 'on_hover') element.hoverChange = args[0]
      if (key === 'on_mouse_move') element.motion = args[0]
      if (key === 'on_scroll_wheel') element.wheel = args[0]
      if (key === 'max_h') element.maxHeight = args[0]
      if (key === 'spin') element.spinMs = args[0]
      if (key === 'text_color') element.tint = args[0]
      if (key === 'flex_wrap') element.wraps = true
      if (key === 'aria_active_descendant') element.activeDescendant = true
      if (key === 'role') element.semanticRole = args[0]
      if (key === 'aria_selected') element.isSelected = args[0]
      if (key === 'tooltip') element.hint = args[0]
      if (key === 'when' && args[0]) args[1](proxy)
      if (key === 'on_size_change') element.resize = args[0]
      if (key === 'accessibility_label') element.accessible = args[0]
      if (key === 'w') element.width = args[0]
      if (key === 'pl') element.indent = args[0]
      if (key === 'anchor') element.corner = args[0]
      if (key === 'content') element.childNodes.push(args[0])
      if (key === 'id') element.elementId = args[0]
      if (key === 'child') element.childNodes.push(args[0])
      if (key === 'children') element.childNodes.push(...args[0])
      if (key === 'child' && typeof args[0] === 'string') element.text = args[0]
      return proxy
    }),
  })
  return proxy
}
export const h_flex = div, v_flex = div, image = div
export const svg = (path) => Object.assign(div(), { asset: path })
export const TextView = { markdown: (id, text) => { run('markdown', text); return div() } }

export const layout = () => pane.layout || {}

export const PathBuilder = { fill: div }
export const Background = { linear_gradient: div }
export const Button = { new: id => div().id(id) }

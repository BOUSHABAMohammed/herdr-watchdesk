// Map Herdr's native modules to this fixture in the test process only.
export function resolve(name, context, next) {
  if (['herdr', 'gpui-kit', 'gpui-base', 'fs/promises'].includes(name)) return { url: import.meta.url, shortCircuit: true }
  return next(name, context)
}

export const home = () => '/home', keys = () => pane?.bindings ?? []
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
export const readTextFile = async (...args) => pane.readTextFile(...args)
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
export const theme = () => ({ working: '#38b77b', blocked: '#e5484d', ansi3: '#ea9138', ansi1: '#e66566', ...pane?.theme })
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
// As in Herdr, notifying during render throws. Enforced for every suite, whatever context it passes.
// The violation is also thrown after render, so a catch in the mod cannot hide it.
export class View {
  constructor() {
    const render = this.render
    if (!render) return
    this.render = (cx) => {
      if (!cx) return render.call(this, cx)
      const { notify, spawn } = cx
      let violation
      cx.notify = () => { throw violation = Error('cx.notify() during render') }
      // Spawned work runs after render in Herdr, even where a fixture starts it at once.
      if (spawn) cx.spawn = job => spawn.call(cx, c => job(Object.create(c, { notify: { value: notify } })))
      try {
        const tree = render.call(this, cx)
        if (violation) throw violation
        return tree
      } finally { Object.assign(cx, { notify, spawn }) }
    }
  }
}
export const focused = () => pane.focused
export const Scrollbar = { vertical: id => Object.assign(div(), { scrollTarget: id }) }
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
export const VirtualListScrollHandle = ScrollHandle
export const v_virtual_list = (id, count, size, key, draw) => Object.assign(div().id(id), {
  itemCount: count, itemKey: key, drawRange: draw,
})
export const watchFolder = () => { throw Error('No native watcher in tests') }
export const Editor = { new: () => div() }
export const EditorState = { new: opts => ({ ...opts, set_value(value) { this.value = value }, release() { this.released = true } }) }
export const TextareaState = InputState
export const Input = { new: () => div() }
export const Textarea = Input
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
      if (key === 'on_item_click') element.clickItem = args[0]
      if (key === 'on_link_click') element.follow = args[0]
      if (key === 'on_selection_change') element.selectText = args[0]
      if (key === 'raw_html') element.htmlEnabled = args[0]
      if (key === 'selectable') element.canSelect = args[0]
      if (key === 'on_mouse_up') element[args[0] + 'Up'] = args[1]
      if (key === 'on_window_mouse_up') element.windowUp = args[1]
      if (key === 'on_mouse_down') element[args[0] + 'Down'] = args[1]
      if (key === 'on_mouse_down_out') element.outside = args[0]
      if (key === 'on_key_down') element.keydown = args[0]
      if (key === 'on_hover') element.hoverChange = args[0]
      if (key === 'on_mouse_move') element.motion = args[0]
      if (key === 'on_scroll_wheel') element.wheel = args[0]
      if (key === 'max_h') element.maxHeight = args[0]
      if (key === 'py') element.paddingY = args[0]
      if (key === 'track_scroll') element.scrollHandle = args[0]
      if (key === 'overflow_y_scrollbar') element.scrollbarY = true
      if (key === 'mode') element.scrollMode = args[0]
      if (key === 'overflow_y_scroll') element.scrollY = true
      if (key === 'border_1') element.borderWidth = 1
      if (key === 'border_color') element.borderColor = args[0]
      if (key === 'spin') element.spinMs = args[0]
      if (key === 'text_color') element.tint = args[0]
      if (key === 'bg') element.fillColor = args[0]
      if (key === 'hover') element.hoverStyle = args[0]
      if (key === 'font_semibold') element.semibold = true
      if (key === 'border_2') element.borderWidth = 2
      if (key === 'flex_wrap') element.wraps = true
      if (key === 'truncate') element.truncated = true
      if (key === 'whitespace_normal') element.wrapped = true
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
export const TextView = { markdown: (id, text) => { run('markdown', text); return div().id(id) } }

export const layout = () => pane.layout || {}

export const PathBuilder = { fill: div }
export const Background = { linear_gradient: div }
export const Button = { new: id => div().id(id) }

// The dialog last opened from `view`, as Herdr mounts it: a second copy of the mod with props.
// Its replies reach the sidebar as commands.
export function mountDialog(Mod, view, cx) {
  const spec = calls.findLast(([name, args]) => name === 'overlay' && args.props?.dialog)[1]
  const copy = new Mod()
  const put = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete pane[key]
      else pane[key] = value
    }
  }
  const withProps = (fn) => {
    const before = { props: pane.props, onRun: pane.onRun }
    pane.props = JSON.parse(JSON.stringify({ ...spec.props, overlay: 'dialog' }))
    pane.onRun = (name) => {
      if (!name.startsWith?.('herdr-watchdesk.dialog:')) return
      assertCommand(name)
      const inner = { props: pane.props, onRun: pane.onRun }
      put(before)
      view.command(name.slice('herdr-watchdesk.'.length), cx)
      put(inner)
    }
    try { return fn() } finally { put(before) }
  }
  const find = (el, id) => typeof el === 'string' || !el ? undefined : el.elementId === id ? el
    : el.childNodes.reduce((found, child) => found || find(child, id), undefined)
  withProps(() => copy.init({}, cx))
  const render = () => withProps(() => copy.render(cx))
  return {
    spec, copy, render,
    get: (id) => find(render(), id),
    click(id) {
      const el = find(render(), id)
      if (!el) throw Error('No ' + id + ' in dialog')
      withProps(() => el.click({ click_count: 1 }, cx))
    },
    key(key) { const el = render(); withProps(() => el.keydown({ key, modifiers: {} }, cx)) },
  }
}
// Herdr splits a mod command at its first dot.
function assertCommand(name) {
  if (/[.\s]/.test(name.slice('herdr-watchdesk.'.length))) throw Error('Unsafe command ' + name)
}

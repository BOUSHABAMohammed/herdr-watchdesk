import { div } from 'gpui-kit'
import { h_flex, v_flex, Input, InputState, ScrollHandle } from 'gpui-base'
import { closeOverlay, openOverlay, run, settings, theme } from 'herdr'
import { hideTip } from './tips.js'
import { isHex, resolveColor } from './colors.js'
import { controls, dimensions } from './projectHeaders.js'
import { ideasView, initIdeas } from './ideasDialog.js'
import { initTeams, teamsView } from './teamsDialog.js'
import { translate } from './strings.js'
import { NAME_LIMIT } from './teams.js'

// One centered dialog at a time. A dialog is another copy of the mod with its own storage, so
// it only shows the data it was given and replies with a command. The sidebar owns every change.
const COMMAND = 'herdr-watchdesk.dialog:'
const sizes = { hex: [390, 238], dimensions: [430, 420], ideas: [510, 430], choices: [400, 520], role: [420, 280], activity: [560, 520], shortcuts: [460, 600], teams: [600, 620] }

/** @param {any} v @param {string} kind @param {object} data @param {(reply: any, cx: any) => void} onReply */
export function openDialog(v, kind, data, onReply = () => {}) {
  hideTip(v)
  v.menu = v.choice = null
  const nonce = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  v.dialog = { nonce, onReply }
  const size = globalThis.window?.viewport_size?.()
  const zoom = Number(settings().zoom) || 1
  const fit = (max, span) => span ? Math.max(1, Math.min(max, span / zoom - 32)) : max
  const [width, height] = sizes[kind]
  openOverlay({ mod: 'herdr-watchdesk', kind: 'dialog', modal: true,
    width: fit(width, size?.width), height: fit(height, size?.height),
    props: { dialog: { kind, nonce, language: v.options?.language, ...data } } })
}

// Dots would split the command name, and the text may hold anything a user typed.
const encode = value => encodeURIComponent(JSON.stringify(value)).replace(/\./g, '%2E')

export function reply(view, data) {
  run(COMMAND + encode({ ...data, nonce: view.data.nonce }))
}

/** Sidebar side. Replies from an older dialog are ignored. */
export function dialogReply(v, text, cx) {
  let data
  try { data = JSON.parse(decodeURIComponent(text)) } catch { return }
  if (!v.dialog || data?.nonce !== v.dialog.nonce) return
  const { onReply } = v.dialog
  // Start, a picked row and a role end their dialog, so never run them twice.
  if (data.start !== undefined || data.choose !== undefined || data.role !== undefined) v.dialog = null
  onReply(data, cx)
}

export function initDialog(view, data, cx) {
  view.data = data
  view.options = { language: data.language }
  view.handle = cx.focus_handle()
  view.scroll = ScrollHandle.new()
  view.handle.focus()
  if (data.kind === 'choices') view.at = Math.max(0, data.choices.findIndex(c => c.checked))
  if (data.kind === 'role') initRole(view)
  if (data.kind === 'dimensions') view.draft = dimensions(data.value)
  if (data.kind === 'hex') {
    view.input = InputState.new({ placeholder: '#E892A4' })
    if (isHex(data.value)) view.input.set_value(data.value)
    view.input.on('submit', (_, c) => { saveHex(view); c.notify() })
    view.input.on('change', (_, c) => { view.error = null; c.notify() })
    view.input.focus()
  }
  if (data.kind === 'ideas') initIdeas(view, cx)
  if (data.kind === 'teams') initTeams(view, cx)
}

export function closeSelf(view) {
  if (view.finished) return
  view.finished = true
  closeOverlay(view.overlay)
}

function finish(view, data) {
  if (view.finished) return
  closeSelf(view)
  reply(view, data)
}

/** @param {'plain' | 'primary' | 'danger'} look */
export function dialogButton(view, id, text, action, look = 'plain', enabled = true) {
  const t = view.t, primary = look === 'primary' && enabled
  const b = h_flex().id(id).role('button').accessibility_label(text).flex_none().items_center().h(30).px(12).rounded(7)
    .border_1().border_color(primary ? t.accent : t.border).bg(primary ? t.accent : t.surface).font_medium()
    .text_color(!enabled ? t.dim : primary ? t.accent_foreground : look === 'danger' ? t.ansi1 : t.foreground)
  if (enabled) b.cursor_pointer().hover(s => s.opacity(0.85))
  return b.child(text).on_click((e, cx) => {
    cx.stop_propagation()
    if (!enabled || e.click_count > 1) return
    action(cx)
    cx.notify()
  })
}

/** @param {[string | undefined, string]} [alert] why the buttons refuse: shown above them, never scrolled away */
export function shell(view, title, body, buttons, onKey = undefined, alert = undefined) {
  const t = view.t
  const box = v_flex().id('watchdesk-dialog').role('dialog').accessibility_label(title)
    .track_focus(view.handle).size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => {
      if (e.key === 'escape') {
        cx.stop_propagation()
        if (view.back) { view.back(); cx.notify() } else closeSelf(view)
      } else onKey?.(e, cx)
    })
    .child(h_flex().flex_none().items_center().gap(8)
      .child(div().flex_1().min_w(0).whitespace_normal().font_semibold().text_size(17).child(title))
      .child(div().text_size(11).text_color(t.muted).child('Esc')))
    .child(body)
  if (alert?.[0]) box.child(div().id('dialog-alert').flex_none().whitespace_normal().text_size(12)
    .text_color(alert[1]).child(alert[0]))
  if (buttons.length) box.child(h_flex().flex_none().justify_end().gap(8).children(buttons))
  return box
}

const views = { hex: hexView, dimensions: dimensionsView, ideas: ideasView, choices: choicesView, role: roleView, activity: activityView, shortcuts: shortcutsView, teams: teamsView }

export function dialogView(view, { dialog, overlay }, cx) {
  view.t = /** @type {Record<string, `#${string}`>} */ (theme())
  view.overlay = overlay
  return views[dialog.kind](view, dialog, cx)
}

// --- Move, color and settings: pick one row.
function choicesView(view, data) {
  const t = view.t, list = data.choices
  const choose = c => finish(view, { choose: c.id })
  const body = v_flex().id('choices').flex_1().min_h(0).gap(2).overflow_y_scrollbar().track_scroll(view.scroll)
  list.forEach((c, n) => {
    const row = h_flex().id('pick-' + c.id).role('button').accessibility_label(c.label).flex_none().items_center()
      .min_h(32).px(9).py(4).gap(9).rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((e, cx) => {
        cx.stop_propagation()
        if (!(e.click_count > 1)) choose(c)
      })
    if (n === view.at) row.bg(t.selected).text_color(t.accent).aria_active_descendant()
    if (c.token) row.child(div().size(12).rounded(6).flex_none().bg(resolveColor(t, c.token) || t.muted))
    else if (c.swatch === false) row.child(div().size(12).rounded(6).flex_none().border_1().border_color(t.muted))
    // Wrap: what tells two destinations apart is often at the end of the label.
    const text = v_flex().flex_1().min_w(0).child(div().whitespace_normal().child(c.label))
    if (c.hint) text.child(div().truncate().text_size(11).text_color(c.warn ? t.ansi3 : t.muted).child(c.hint))
    row.child(text)
    if (c.checked) row.child(div().text_color(t.muted).child('✓'))
    body.child(row)
  })
  return shell(view, data.title, body, [dialogButton(view, 'cancel', translate(view, 'Cancel'), () => closeSelf(view))], (e, cx) => {
    if (e.key === 'enter') {
      if (!e.is_held) choose(list[view.at])
    } else if (e.key === 'down' || e.key === 'up') {
      view.at = (view.at + (e.key === 'down' ? 1 : -1) + list.length) % list.length
      view.scroll.scroll_to_item(view.at)
    } else return
    cx.stop_propagation()
    cx.notify()
  })
}

function saveHex(view) {
  const choose = view.input.value().trim()
  if (!isHex(choose)) { view.error = 'Enter six hexadecimal digits after #.'; return }
  finish(view, { choose })
}

function hexView(view, data) {
  const hex = view.input.value().trim()
  const body = v_flex().flex_1().min_h(0).gap(8)
    .child('Custom color · #RRGGBB')
    .child(field(view, Input.new(view.input), 'hex-value').h(34))
    .child(div().h(8).rounded(4).bg(isHex(hex) ? hex : view.t.border))
  return shell(view, data.title, body, [
    dialogButton(view, 'cancel', 'Cancel', () => closeSelf(view)),
    dialogButton(view, 'apply-hex', 'Apply', () => saveHex(view), 'primary'),
  ], undefined, [view.error, view.t.ansi1])
}

function dimensionsView(view) {
  const body = v_flex().id('dimensions').flex_1().min_h(0).gap(10).overflow_y_scrollbar()
    .child(div().whitespace_normal().text_color(view.t.muted).child('Used when Look → Project headers is set to Custom.'))
  for (const [key, name, values] of controls) {
    const at = values.indexOf(view.draft[key])
    const step = delta => dialogButton(view, key + delta, delta < 0 ? '−' : '+', () => {
      view.draft[key] = values[at + delta]
    }, 'plain', values[at + delta] !== undefined).accessibility_label((delta < 0 ? 'Decrease ' : 'Increase ') + name)
    body.child(h_flex().items_center().flex_none().gap(8).child(div().flex_1().child(name))
      .child(step(-1)).child(div().w(46).child(view.draft[key] + (key === 'tint' ? '%' : ' px'))).child(step(1)))
  }
  return shell(view, 'Custom project headers', body, [
    dialogButton(view, 'reset', 'Reset', () => { view.draft = dimensions() }),
    dialogButton(view, 'cancel', 'Cancel', () => closeSelf(view)),
    dialogButton(view, 'apply', 'Apply', () => finish(view, { choose: view.draft }), 'primary'),
  ])
}

// --- Role or alias of one agent.
export const tones = [['default', 'Default'], ['accent', 'Accent color'], ['working', 'Working color'], ['done', 'Done color'], ['blocked', 'Waiting color']]

function initRole(view) {
  view.input = InputState.new({ placeholder: translate(view, 'Role or alias') })
  view.input.set_value(view.data.role || '')
  view.tone = view.data.tone || 'default'
  view.input.on('submit', (_, cx) => { saveRole(view); cx.notify() })
  view.input.focus()
}

function saveRole(view) {
  const role = view.input.value().trim()
  if (role.length > NAME_LIMIT) return view.error = 'Shorten the name to ' + NAME_LIMIT + ' characters.'
  finish(view, { role, tone: view.tone })
}

export function field(view, input, id) {
  const t = view.t
  return input.id(id).w_full().flex_none().px(9).rounded(7).border_1().border_color(t.border).bg(t.background || t.surface)
    .text_size(13).text_color(t.foreground)
}

function roleView(view, data) {
  const t = view.t
  const bar = h_flex().gap(6).items_center()
  for (const [tone, name] of tones)
    bar.child(div().id('tone-' + tone).role('button').accessibility_label(name).tooltip(name).size(24).rounded(12)
      .cursor_pointer().p(4).border_1().border_color(view.tone === tone ? t.foreground : t.popover)
      .child(div().size(14).rounded(7).bg(tone === 'default' ? t.muted : t[tone]))
      .on_click((_, cx) => { cx.stop_propagation(); view.tone = tone; cx.notify() }))
  const body = v_flex().flex_1().min_h(0).gap(10)
    .child(div().text_color(t.muted).whitespace_normal().child('Shown in the sidebar instead of the program name.'))
    .child(field(view, Input.new(view.input), 'role-name').h(34)).child(bar)
  return shell(view, translate(view, 'Role or alias') + ' · ' + data.name, body, [
    ...(data.role ? [dialogButton(view, 'clear-role', translate(view, 'Clear'), () => finish(view, { role: '', tone: 'default' }))] : []),
    dialogButton(view, 'cancel', translate(view, 'Cancel'), () => closeSelf(view)),
    dialogButton(view, 'apply-role', translate(view, 'Save'), () => saveRole(view), 'primary'),
  ], undefined, [view.error, t.ansi1])
}

// --- Recent status changes.
function activityView(view, data) {
  const t = view.t
  const events = view.cleared ? [] : data.events
  const body = v_flex().id('events').flex_1().min_h(0).gap(8).overflow_y_scrollbar()
  const heading = text => div().flex_none().font_medium().text_color(t.accent).child(translate(view, text))
  if (!events.length) body.child(div().child(translate(view, 'No changes recorded yet')))
  else {
    body.child(heading(data.recap.length ? 'Since last visit' : 'No new changes'))
    for (const item of data.recap) body.child(div().flex_none().whitespace_normal().child(item))
    body.child(heading('Activity'))
    for (const e of events)
      body.child(v_flex().flex_none().child(div().truncate().child(e.name + ' · ' + translate(view, e.status)))
        .child(div().text_size(11).text_color(t.muted).truncate().child(new Date(e.at).toLocaleTimeString() + ' · ' + e.context)))
  }
  return shell(view, translate(view, 'Activity'), body, [
    ...(events.length ? [dialogButton(view, 'clear-log', translate(view, 'Clear activity'), () => {
      view.cleared = true
      reply(view, { clear: true })
    })] : []),
    dialogButton(view, 'cancel', translate(view, 'Close'), () => closeSelf(view), 'primary'),
  ])
}

// --- Keyboard reference.
const shortcuts = [
  ['↑ ↓ ← → Space', 'Move, fold and expand'], ['Enter', 'Open'], ['/', 'Filter'], ['[ ]', 'Previous or next view'],
  ['B', 'Capture an idea'], ['N', 'Next agent that needs you'], ['T', 'New task in the space'], ['V', 'Split the task'],
  ['R', 'Rename'], ['M', 'Move to another space'], ['P', 'Pin or unpin'], ['X', 'Close the task or pane'],
  ['Z / ⇧Z', 'Fold this space / all spaces'], ['⌥↑ ⌥↓', 'Reorder'], ['I', 'Details'], ['PgUp PgDn', 'Scroll the details'],
  ['H', 'Conversation history'], ['⇧F10', 'Row menu'], ['?', 'This list'],
  ['Esc', 'Close, clear the filter or return to the terminal'],
]
// A detached agent has no pane, so these keys act on its terminal instead.
const detachedShortcuts = [
  ['Enter', 'Peek'], ['K', 'Keep in pane: reattach in a new task'], ['X', 'Review before terminating'],
  ['P', 'Pin or unpin in Herdr'],
]

function shortcutsView(view) {
  const t = view.t
  const body = v_flex().id('shortcuts').flex_1().min_h(0).gap(5).overflow_y_scrollbar()
    .child(div().flex_none().pb(5).text_color(t.muted).whitespace_normal().child(translate(view,
      'Letters work on the outlined row. In an open right-click menu, only the letters shown beside its actions work. Clicking a row moves the keyboard to its terminal.')))
  const line = ([keys, text]) => h_flex().flex_none().gap(12)
    .child(div().w(100).flex_none().text_color(t.accent).child(keys))
    .child(div().flex_1().min_w(0).whitespace_normal().child(translate(view, text)))
  body.children(shortcuts.map(line))
    .child(div().flex_none().pt(8).font_semibold().child(translate(view, 'On a detached agent')))
    .children(detachedShortcuts.map(line))
  return shell(view, translate(view, 'Keyboard shortcuts'), body,
    [dialogButton(view, 'cancel', translate(view, 'Close'), () => closeSelf(view), 'primary')])
}

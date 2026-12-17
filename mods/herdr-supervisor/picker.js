import { div } from 'gpui-kit'
import { h_flex, v_flex, ScrollHandle } from 'gpui-base'
import { notify, panes } from 'herdr'
import { colorChoices } from './colors.js'
import { tabLabel } from './model.js'
import { destinations, moveWarning, paneProblem, snapshotPanes, tabProblem, transfer } from './transfer.js'

const line = () => h_flex().flex_none().items_center()

// One inline chooser at a time: Move to… or Color…. Arrows, Enter, Escape.
export function openPicker(v, picker) {
  if (!picker.choices.length) return notify({ title: picker.empty || 'Nothing to choose', level: 'info' })
  v.menu = v.choice = null
  v.picker = { ...picker, at: Math.max(0, picker.choices.findIndex((c) => c.checked)), scroll: ScrollHandle.new() }
  reveal(v.picker)
  v.handle.focus()
}

// Child 0 is the heading.
function reveal(p) {
  p.scroll.scroll_to_item(p.at + 1)
}

export function closePicker(v) {
  v.picker = null
  v.handle.focus()
}

function choose(v, choice, cx) {
  closePicker(v)
  choice.run(cx)
}

export function pickerKey(v, key, cx, held = false) {
  const p = v.picker
  const n = p.choices.length
  // A held Enter that opened the picker must not also accept a choice.
  if (key === 'enter' && held) return true
  if (key === 'escape') closePicker(v)
  else if (key === 'down') p.at = (p.at + 1) % n
  else if (key === 'up') p.at = (p.at - 1 + n) % n
  else if (key === 'enter') choose(v, p.choices[p.at], cx)
  else return false
  if (v.picker === p) reveal(p)
  return true
}

export function pickerPanel(v) {
  const p = v.picker
  const box = v_flex().id('supervisor-picker').flex_none().mx(8).mb(6).p(6).rounded(8).gap(1)
    .bg(v.t.surface).border_1().border_color(v.t.border).text_size(12).max_h(300).overflow_y_scrollbar().track_scroll(p.scroll)
    .child(line().pb(4).font_medium().child(div().flex_1().truncate().child(p.title))
      .child(div().text_size(11).text_color(v.t.muted).child('↑↓ · Enter · Esc')))
  p.choices.forEach((c, n) => {
    const row = line().id('pick-' + c.id).min_h(26).px(6).gap(6).rounded(5).cursor_pointer()
      .hover((s) => s.bg(v.t.hover))
      .on_click((_, cx) => {
        cx.stop_propagation()
        choose(v, c, cx)
        cx.notify()
      })
    if (n === p.at) row.bg(v.t.selected).text_color(v.t.accent)
    if (c.token) row.child(div().size(10).rounded(5).flex_none().bg(v.t[c.token]))
    else if (c.swatch === false) row.child(div().size(10).rounded(5).flex_none().border_1().border_color(v.t.muted))
    const text = v_flex().flex_1().min_w(0).child(div().truncate().child(c.label))
    if (c.hint) text.child(div().truncate().text_size(11).text_color(v.t.ansi3 || v.t.muted).child(c.hint))
    row.child(text)
    if (c.checked) row.child(div().text_color(v.t.muted).child('✓'))
    box.child(row)
  })
  return box
}

export function openColorPicker(v, project) {
  openPicker(v, {
    title: 'Color · ' + project.name,
    choices: colorChoices(v, project).map((c) => ({ ...c, swatch: c.token ? undefined : false })),
  })
}

function spawnTransfer(v, cx, args) {
  cx.spawn(async (c) => {
    await transfer(v, c, args)
    c.notify()
  })
}

// Keyboard and menu equivalent of dragging a tab or pane onto another space.
export function openMovePicker(v, i) {
  const isTab = i.kind === 'tab'
  const problem = isTab ? tabProblem(i.id) : paneProblem(i)
  if (problem) return notify({ title: 'Cannot move', body: problem, level: 'warning' })
  const sourceTab = isTab ? i.id : i.tab
  const sourceSpace = isTab ? i.space.id : v.model.tabs.get(i.tab)?.space.id
  const expect = snapshotPanes(panes().filter((p) => isTab ? p.tab === i.id : p.terminal === i.id))
  const choices = []
  for (const { space, label } of destinations(v, sourceSpace)) {
    choices.push({
      id: 'new-' + space.id, label: 'New tab in ' + label,
      hint: moveWarning(isTab ? 'tab' : 'pane', sourceTab, false),
      run: (cx) => spawnTransfer(v, cx, isTab
        ? { destSpace: space.id, wholeTab: i.id, focus: 'tab', expect }
        : { addresses: [i.id], destSpace: space.id, expect }),
    })
    if (isTab) continue
    space.children.forEach((tab, n) => {
      const twin = space.children.filter((t) => tabLabel(t) === tabLabel(tab)).length > 1
      choices.push({
        id: 'into-' + tab.id, label: '   Split into ' + tabLabel(tab) + (twin ? ' (#' + (n + 1) + ')' : '') + ' · ' + label,
        hint: moveWarning('pane', sourceTab, true),
        run: (cx) => spawnTransfer(v, cx, { addresses: [i.id], destSpace: space.id, destTab: tab.id, expect }),
      })
    })
  }
  openPicker(v, {
    title: 'Move ' + (isTab ? tabLabel(i) : i.name) + ' to…',
    choices,
    empty: 'No other local space to move to',
  })
}

export { spawnTransfer }

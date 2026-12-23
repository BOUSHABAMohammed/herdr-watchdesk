import { div, image, svg } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { age, button, color, keyTag, keysWork, replyPill, workingLoader } from './ui.js'
import { memoryOf, peek, reattach, requestTerminate } from './detached.js'
import { statusLabel } from './model.js'
import { translate } from './strings.js'

export const KEYS = 'Enter peek · K reattach · X terminate · P pin'

function icon(d, t) {
  if (d.status === 'working') return workingLoader(t)
  if (d.status === 'failed') return div().font_bold().text_color(color(t, 'failed')).child('!')
  if (d.status === 'blocked') return div().text_color(color(t, 'blocked', d.waitKind)).child(d.waitKind === 'question' ? '●' : '◆')
  if (d.program?.icon)
    return d.program.tint ? svg(d.program.icon).size(14).flex_none().text_color(t.foreground)
      : image(d.program.icon).size(14).flex_none()
  return div().text_color(color(t, d.status)).child(d.status === 'unknown' ? '◌' : '●')
}

/** The facts on a detached row: project, status, inactivity and memory. */
export function detachedFacts(v, d) {
  const status = translate(v, statusLabel(d.status, d.waitKind))
  const idle = d.since && d.status !== 'working' ? translate(v, 'inactive') + ' ' + age(d.since) : ''
  const memory = memoryOf(v, d)
  return [d.project.name, d.machine, status, idle, memory].filter(Boolean)
}

function actions(v, b, r, index) {
  const d = r.i
  const select = () => {
    v.at = index
    v.handle.focus()
  }
  const show = v.options.row_actions !== 'hover' || v.hoverRow === 'detached:' + d.id ||
    v.handle.is_focused() && v.at === index
  if (v.options.row_actions === 'hover')
    b.on_hover((on, cx) => {
      if (!on && v.hoverRow !== 'detached:' + d.id) return
      v.hoverRow = on ? 'detached:' + d.id : null
      cx.notify()
    })
  if (!show) return
  const guard = (fn) => (e) => {
    if (e.click_count > 1 || v.list[index] !== r) return
    select()
    fn()
  }
  b.child(button(v, 'reattach-' + d.id, '↗', guard(() => reattach(d, v.state)), v.t.muted,
    translate(v, 'Reattach in a new task') + keyTag(v, index, 'K')).w(26).h(23).flex_none().justify_center()
    .on_mouse_down('left', (_, cx) => cx.stop_propagation()))
  b.child(button(v, 'terminate-' + d.id, '×', guard(() => requestTerminate(v, d)), v.t.muted,
    translate(v, 'Terminate…') + keyTag(v, index, 'X')).w(26).h(23).flex_none().justify_center().text_size(16)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation()))
}

export function detachedRow(v, b, r, index) {
  const d = r.i, t = v.t
  const facts = detachedFacts(v, d)
  const name = (d.nativePin ? '★ ' : '') + d.name + (d.title && d.title !== d.name ? ' · ' + d.title : '')
  const text = v_flex().flex_1().min_w(0).gap(1)
  const notice = d.unread && { text: translate(v, 'Unread'), hint: translate(v, 'Unreviewed replies') }
  text.child(div().truncate().child(name))
  const tint = ['working', 'blocked', 'failed'].includes(d.status) ? color(t, d.status, d.waitKind) : t.muted
  text.child(div().text_size(11).text_color(tint).truncate().child(facts.join(' · ')))
  const hint = [d.nativePin && 'Pinned in Herdr', d.name, d.title, ...facts, d.cwd, d.id, keysWork(v, index) && KEYS].filter(Boolean).join(' · ')
  // A fixed column keeps names aligned whatever the status glyph or program icon.
  b.child(h_flex().w(16).flex_none().justify_center().child(icon(d, t))).child(text).role('button').accessibility_label(hint).tooltip(hint)
  actions(v, b, r, index)
  if (notice) b.child(replyPill(v, 'detached-' + d.id, notice, () => peek(d, v.state)))
  return b
}

import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { closeOverlay, run, theme } from 'herdr'
import { keyboard } from './closeDialog.js'
import { inspectDetached } from './detached.js'

const hints = {
  cancel: 'Cancel · Esc',
  review: 'Review · Peek at the agent without terminating it.',
  terminate: 'Terminate · End the program and its sub-agents.',
}

function choices(info) {
  const items = [['cancel', 'Cancel']]
  if (info) items.push(['review', 'Review'])
  if (info?.canTerminate) items.push(['terminate', 'Terminate anyway'])
  return items
}

function finish(v, overlay) {
  v.finished = true
  closeOverlay(overlay)
}

// Dispatch only what the person saw: the same terminal, activity, replies and pins.
function decide(v, props, shown, action, cx) {
  const { detachedTarget: target, overlay } = props
  if (v.finished) return
  if (action === 'cancel') return finish(v, overlay)
  const fresh = inspectDetached(target, v.load)
  if (!fresh || (action === 'terminate' && (fresh.revision !== shown?.revision || !fresh.canTerminate))) {
    v.choice = 'cancel'
    v.changed = true
    return cx.notify()
  }
  finish(v, overlay)
  run(action === 'review' ? 'terminal.peek' : 'terminal.kill', { terminal: target.terminal })
}

function control(v, [id, label], act) {
  const t = v.t, selected = id === v.choice
  return div().id(id).role('button').accessibility_label(hints[id]).tooltip(hints[id]).flex_none().cursor_pointer()
    .px(11).py(7).rounded(7).font_semibold().border_1().border_color(selected ? t.accent : t.border)
    .bg(selected ? t.selected : t.surface).text_color(id === 'terminate' ? t.ansi1 : t.foreground)
    .when(selected, b => b.aria_active_descendant()).hover(s => s.bg(t.hover))
    .child(label).on_click((e, cx) => {
      cx.stop_propagation()
      if (!(e.click_count > 1)) act(id, cx)
    })
}

function details(v, info) {
  const t = v.t
  const body = v_flex().id('terminate-details').min_h(0).flex_1().gap(10).overflow_y_scrollbar()
  if (!info) return body.child(div().whitespace_normal().child(
    'The agent changed, ended or has a pane again. Nothing was terminated. Cancel and try again.'))
  body.child(v_flex().flex_none().rounded(8).p(10).gap(3).bg(t.surface)
    .child(div().font_semibold().text_size(15).truncate().child(info.title))
    .child(div().text_size(12).truncate().child(info.context))
    .child(div().text_size(11).text_color(t.muted).truncate().child(info.reference)))
  if (info.warnings) body.child(div().font_medium().whitespace_normal().text_color(t.ansi3).child(info.warnings))
  body.child(div().whitespace_normal().child(info.reason))
  if (v.changed) body.child(div().whitespace_normal().text_color(t.ansi3).child('Agent activity changed. Check the details again.'))
  return body
}

export function detachedDialog(v, props) {
  const info = inspectDetached(props.detachedTarget, v.load)
  const items = choices(info)
  if (v.revision !== info?.revision) v.choice = 'cancel'
  v.revision = info?.revision
  const act = (id, cx) => decide(v, props, info, id, cx)
  const t = v.t = /** @type {Record<string, `#${string}`>} */ (theme())
  const title = 'Terminate detached agent?'
  const label = [title, info?.title, info?.context, info?.reference, info?.warnings, info?.reason,
    !info && 'Target unavailable. Nothing was terminated.'].filter(Boolean).join(' · ')
  return v_flex().id('confirm-terminate').role('alert_dialog').accessibility_label(label)
    .track_focus(v.handle).size_full().p(18).gap(14).bg(t.popover).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => keyboard(v, items, act, e, cx))
    .child(h_flex().flex_none().items_center().gap(9)
      .child(h_flex().size(26).items_center().justify_center().rounded(13).bg(t.surface)
        .text_color(t.ansi1).font_bold().text_size(18).child('!'))
      .child(div().font_semibold().text_size(18).child(title)))
    .child(details(v, info))
    .child(h_flex().w_full().flex_none().flex_wrap().justify_end().gap(8).border_t(1).border_color(t.border).pt(12)
      .children(items.map(item => control(v, item, act))))
}

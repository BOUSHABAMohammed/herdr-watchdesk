import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { closeOverlay, notify, run, theme } from 'herdr'
import { ensureTerminal, replacementReady } from './keepSpace.js'
import { inspectClose } from './closing.js'
import { openHistory } from './conversations.js'

export function initClose(v, cx, load) {
  v.handle = cx.focus_handle()
  v.handle.focus()
  v.load = load
  v.choice = 'cancel'
}

function choices(info) {
  const items = [['cancel', 'Cancel']]
  if (info?.review) items.push(['review', 'Review'])
  if (info?.archive) items.push(['archive-first', 'Archive tab first…'])
  if (info) items.push(['close', 'Close anyway'])
  return items
}

function finish(v, overlay) {
  v.finished = true
  closeOverlay(overlay)
}

/** @param {Record<string, any>} v @param {{notify: Function}} cx */
function returnToList(v, cx) {
  v.starting = null
  v.targetPane = null
  v.invalidIdle = v.changed = false
  v.revision = null
  v.choice = 'cancel'
  cx.notify()
}

/** @param {{closeTarget: any, overlay: string, idleReview?: boolean}} props */
function decide(v, props, shown, action, cx) {
  const { closeTarget: target, overlay, idleReview } = props
  if (v.finished || (idleReview && v.targetPane !== target)) return
  if (action === 'cancel') return idleReview ? returnToList(v, cx) : finish(v, overlay)
  if (v.invalidIdle || v.starting) return
  const current = inspectClose(target, v.load)
  if (!current || current.revision !== shown?.revision || !choices(current).some(([id]) => id === action)) {
    v.choice = 'cancel'
    if (target.idleGuard) v.invalidIdle = true
    v.changed = true
    return cx.notify()
  }
  if (action === 'close' && current.replacement) return replaceLast(v, props, current, cx)
  dispatch(v, props, current, action, cx)
}

/** @param {any} v @param {any} props @param {any} shown @param {any} cx */
function replaceLast(v, props, shown, cx) {
  const target = props.closeTarget
  v.starting = target
  cx.spawn(async (/** @type {any} */ c) => {
    try {
      await ensureTerminal(shown.replacement, target.tab, c)
      if (v.finished || v.starting !== target) return
      const current = inspectClose(target, v.load, true)
      if (!current || current.revision !== shown.revision || !replacementReady(shown.replacement, target.tab))
        throw Error('The original session changed.')
      dispatch(v, props, current, 'close', c)
    } catch (error) {
      if (!v.finished && v.starting === target) notify({title: 'Nothing closed', body: String(error), level: 'warning'})
    } finally {
      v.starting = null
      c.notify()
    }
  })
  cx.notify()
}

/** @param {any} v @param {any} props @param {any} current @param {string} action @param {any} cx */
function dispatch(v, props, current, action, cx) {
  const { closeTarget: target, overlay, idleReview } = props
  if (idleReview && action === 'close') {
    run('pane.close', { pane: target.pane })
    return returnToList(v, cx)
  }
  finish(v, overlay)
  if (action === 'review') return run('herdr-watchdesk.review:' + current.review.group + ':' + current.review.id)
  if (action === 'archive-first') return openHistory(target.tab)
  if (action !== 'close') return
  if (target.kind === 'pane') run('pane.close', { pane: target.pane })
  else run('tab.close', { id: target.tab })
}

export function keyboard(v, items, act, e, cx) {
  cx.stop_propagation()
  if (e.key === 'escape') return act('cancel', cx)
  if (e.modifiers?.platform || e.modifiers?.alt || e.modifiers?.control) return
  if (e.key === 'enter' || e.key === 'space') {
    if (!e.is_held) act(v.choice, cx)
    return
  }
  if (!['tab', 'left', 'right', 'up', 'down'].includes(e.key)) return
  const back = e.key === 'left' || e.key === 'up' || (e.key === 'tab' && e.modifiers?.shift)
  const at = items.findIndex(([id]) => id === v.choice)
  v.choice = items[(at + (back ? -1 : 1) + items.length) % items.length][0]
  cx.notify()
}

function control(v, item, act) {
  const [id, label] = item
  const t = v.t, selected = id === v.choice, danger = id === 'close'
  const hint = id === 'archive-first' ? 'Archive tab first · Preview the whole tab. Terminals stay open.'
    : id === 'review' ? 'Review · Show the affected agent without closing its terminal.'
    : id === 'cancel' ? 'Cancel · Esc' : 'Close anyway'
  return div().id(id).role('button').accessibility_label(hint).tooltip(hint).flex_none().cursor_pointer()
    .px(11).py(7).rounded(7).font_semibold().border_1().border_color(selected ? t.accent : t.border)
    .bg(selected ? t.selected : t.surface).text_color(danger ? t.ansi1 : t.foreground)
    .when(selected, b => b.aria_active_descendant()).hover(s => s.bg(t.hover))
    .child(label).on_click((e, cx) => {
      cx.stop_propagation()
      if (!(e.click_count > 1)) act(id, cx)
    })
}

function details(v, info) {
  const t = v.t
  const body = v_flex().id('close-details').min_h(0).flex_1().gap(10).overflow_y_scrollbar()
  if (v.starting) return body.child(div().child('Opening a replacement terminal…'))
  if (!info) return body.child(div().whitespace_normal().child(
    'The original target changed or is unavailable. Nothing was closed. Cancel and try again.'))
  const card = v_flex().flex_none().rounded(8).p(10).gap(3).bg(t.surface)
    .child(div().font_semibold().text_size(15).truncate().child(info.title))
    .child(div().text_size(12).truncate().child(info.context))
    .child(div().text_size(11).text_color(t.muted).truncate().child(info.reference))
  body.child(card).child(div().font_medium().whitespace_normal().child(info.warnings))
    .child(div().whitespace_normal().child(info.reason))
    .child(div().text_color(t.muted).whitespace_normal().child('History is not saved automatically.'))
  if (v.changed) body.child(div().whitespace_normal().text_color(t.ansi3).child('Agent activity changed. Check the details again.'))
  return body
}

export function closeDialog(v, props) {
  const info = v.starting || v.invalidIdle ? undefined : inspectClose(props.closeTarget, v.load)
  if (!v.starting && props.closeTarget.idleGuard && !info) v.invalidIdle = true
  const items = choices(info)
  if (v.revision !== info?.revision) v.choice = 'cancel'
  v.revision = info?.revision
  const act = (id, cx) => decide(v, props, info, id, cx)
  const t = v.t = /** @type {Record<string, `#${string}`>} */ (theme())
  const title = 'Close ' + props.closeTarget.kind + '?'
  const label = [title, info?.title, info?.context, info?.reference, info?.warnings, info?.reason,
    info ? 'History is not saved automatically.' : 'Target unavailable. Nothing was closed.'].filter(Boolean).join(' · ')
  return v_flex().id('confirm-close').role('alert_dialog').accessibility_label(label)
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

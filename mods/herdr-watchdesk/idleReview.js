import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { agents, layoutOptions, closeOverlay, machines, openOverlay, panes, settings, spaces, terminals, theme } from 'herdr'
import { tabLinks } from './archivedTabs.js'
import { closeDialog } from './closeDialog.js'
import { identity } from './closing.js'
import { idleGuard, idleSince } from './idleGuard.js'
import { snapshot, tabLabel } from './model.js'
import { translate } from './strings.js'
import { mirrorUnknown } from './storage.js'

/** @param {{menu: string, choice?: string, flush?: Function, mirrorRev?: number}} view */
export function openIdleReview(view) {
  view.menu = view.choice = null
  view.flush?.()
  const size = globalThis.window?.viewport_size?.()
  const zoom = Number(settings().zoom) || 1
  /** @param {number} max @param {number} span */
  const fit = (max, span) => span ? Math.max(1, Math.min(max, span / zoom - 32)) : max
  openOverlay({ mod: 'herdr-watchdesk', kind: 'dialog', modal: true,
    width: fit(560, size?.width), height: fit(460, size?.height),
    props: { idleReview: true, mirrorRev: view.mirrorRev ?? -1 } })
}

/** @param {ReturnType<typeof import('./model.js').emptyState>} state @param {number} mirrorRev */
export function candidates(state, mirrorRev) {
  if (mirrorUnknown(state, mirrorRev) || !machines().some(m => !m.name && m.layout === 'ready')) return
  const data = { agents: agents(), terminals: terminals(), spaces: spaces(), panes: panes(), ready: false }
  const model = snapshot(data, state, 0)
  const links = tabLinks(data)
  const options = layoutOptions()
  const list = []
  for (const item of model.agents) {
    const tab = model.tabs.get(item.tab)
    if (!tab || links.get(tab.id)?.hidden) continue
    const guard = idleGuard(data, state, tab, item)
    if (!guard) continue
    const hidden = state.hiddenSpaces?.includes(tab.space.id)
    const target = { kind: 'pane', tab: tab.id, pane: item.pane, terminal: item.id,
      guard: identity(model, tab), idleGuard: guard, mirrorRev }
    const since = idleSince(item.since, item.raw.status_ms)
    const hours = Math.floor((Date.now() - since) / 3600000)
    list.push({ since, target, title: [tab.space.name, tabLabel(tab), item.name].join(' / '),
      detail: [hidden && translate({ options }, 'Hidden space'), item.id, hours + translate({ options }, 'h since status change')].filter(Boolean).join(' · ') })
  }
  return list.sort((a,b) => a.since - b.since)
}

/**
 * @typedef {ReturnType<typeof candidates>} Rows
 * @typedef {{targetPane?: object, choice?: string, load?: Function, handle: any, selectedIdle?: string,
 *   reviewed?: boolean, finished?: boolean, dismissPending?: boolean,
 *   scroll?: ReturnType<typeof import("gpui-base").ScrollHandle.new>, options?: object, t?: Record<string, `#${string}`>}} Dialog
 */

/** @param {Dialog} view @param {Rows[number]} row @param {{notify: Function}} cx */
function choose(view, row, cx) {
  if (view.targetPane || !row) return
  view.reviewed = true
  view.targetPane = row.target
  view.choice = 'cancel'
  cx.notify()
}

/** @param {Dialog} view @param {Rows[number]} row */
function reviewRow(view, row) {
  const { t } = view
  const id = row.target.terminal
  const label = translate(view, 'Review…')
  return h_flex().id('idle-' + id).role('button').accessibility_label(label + ' ' + row.title + ' · ' + row.detail)
    .flex_none().items_center().rounded(8).gap(10).p(10).cursor_pointer()
    .bg(view.selectedIdle === id ? t.selected : t.surface).hover(s => s.bg(t.hover))
    .child(v_flex().flex_1().min_w(0).gap(4)
      .child(div().font_semibold().truncate().child(row.title))
      .child(div().text_size(12).text_color(t.muted).truncate().child(row.detail)))
    .child(div().text_color(t.accent).child(label))
    .on_click((e, cx) => {
      cx.stop_propagation()
      if (!(e.click_count > 1)) choose(view, row, cx)
    })
}

/** @param {Dialog} view @param {Rows} list */
function reviewList(view, list) {
  const body = v_flex().id('idle-list').min_h(0).flex_1().gap(7).overflow_y_scrollbar().track_scroll(view.scroll)
  if (list?.length) return body.children(list.map(row => reviewRow(view, row)))
  const message = list ? 'No eligible agents.' : 'Session state unavailable. Reopen when Herdr is connected.'
  return body.child(div().whitespace_normal().child(translate(view, message)))
}

/** @param {Dialog} view @param {Rows} rows @param {Function} cancel @param {any} e @param {any} cx */
function navigate(view, rows, cancel, e, cx) {
  cx.stop_propagation()
  if (e.key === 'escape') return cancel()
  const at = rows.findIndex(r => r.target.terminal === view.selectedIdle)
  if (e.key === 'enter' && !e.is_held) return choose(view, rows[at], cx)
  if (!rows.length || !['up', 'down'].includes(e.key)) return
  const next = e.key === 'down' ? (at + 1) % rows.length : at <= 0 ? rows.length - 1 : at - 1
  view.selectedIdle = rows[next].target.terminal
  view.scroll.scroll_to_item(next)
  cx.notify()
}

/** @typedef {{overlay: string, mirrorRev: number}} ReviewProps */

// Pane closure is queued. Wait for a fresh, available list before dismissing.
/** @param {Dialog} view @param {ReviewProps} props @param {any} cx */
function dismissIfEmpty(view, props, cx) {
  if (view.dismissPending || view.finished) return
  view.dismissPending = true
  cx.timer.after(50, () => {
    view.dismissPending = false
    if (view.finished || view.targetPane || candidates(view.load(), props.mirrorRev)?.length !== 0) return
    view.finished = true
    closeOverlay(props.overlay)
  })
}

/** @param {Dialog} view @param {ReviewProps} props @param {any} cx */
export function idleReview(view, props, cx) {
  if (view.targetPane) return closeDialog(view, { ...props, closeTarget: view.targetPane })
  const list = candidates(view.load(), props.mirrorRev)
  if (view.reviewed && list?.length === 0) dismissIfEmpty(view, props, cx)
  const t = view.t = /** @type {Record<string, `#${string}`>} */ (theme())
  view.options = layoutOptions()
  const cancel = () => {
    view.finished = true
    closeOverlay(props.overlay)
  }
  const label = translate(view, 'Cancel')
  const title = translate(view, 'Review idle agents')
  return v_flex().id('idle-review').role('dialog').accessibility_label(title)
    .track_focus(view.handle).size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => navigate(view, list || [], cancel, e, cx))
    .child(div().font_semibold().text_size(18).child(title))
    .child(div().whitespace_normal().child(translate(view, 'Local Claude, Codex and Pi panes idle for at least one hour, including hidden spaces.')))
    .child(reviewList(view, list))
    .child(h_flex().justify_end().flex_none().child(div().id('dismiss-idle').role('button')
      .accessibility_label(label).cursor_pointer().px(12).py(7).rounded(7).bg(t.surface)
      .hover(s => s.bg(t.hover)).child(label).on_click(cancel)))
}

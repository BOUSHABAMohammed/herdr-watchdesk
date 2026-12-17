import { summary } from './missions.js'
import { translate } from './strings.js'
import { div, svg, image } from 'gpui-kit'
import { h_flex, v_flex, Input, Popup } from 'gpui-base'
import { selectedProject } from './supervision.js'
import { home, run } from 'herdr'
import { splitDirection, splitFromRow } from './split.js'
import { endedReply } from './history.js'
import { closeKind } from './closing.js'
import { statusLabel, tabLabel } from './model.js'
import { isPinned } from './projects.js'
import { describe, rowText, short } from './presentation.js'
import { rowTip } from './tips.js'
import {
  pages, visibilityAction, menuKey, menuActions, settingsActions, review, showMenu, selectAction,
  newTab, newTabFromRow, closeFromRow, closeSpaceFromRow, actionKey, foldLabel, spaceExpanded, toggleTabFolds,
} from './actions.js'
import { projectColor } from './colors.js'
import { dropPlan, hoverDrop, press, recentlyDragged } from './drag.js'

export const line = () => h_flex().flex_none().items_center()
const label = (s) => div().flex_1().min_w(0).truncate().child(String(s))
// Theme tokens keep contrast on light and dark themes. Questions and approvals stay distinct.
export const color = (t, status, waitKind = undefined) =>
  ({
    failed: t.ansi1,
    blocked: waitKind === 'question' ? t.blocked : t.ansi3,
    working: t.working,
    done: t.done,
    idle: t.dim,
    unknown: t.muted,
  })[status] || t.muted
function age(at) {
  if (!at) return ''
  const m = Math.max(0, Math.floor((Date.now() - at) / 60000))
  return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd'
}

function button(v, id, text, action, tint = v.t.muted, hint = text) {
  return line()
    .id(id)
    .role('button')
    .accessibility_label(hint)
    .h(26)
    .px(5)
    .rounded(5)
    .cursor_pointer()
    .tooltip(hint)
    .text_color(tint)
    .hover((s) => s.bg(v.t.hover).text_color(v.t.foreground))
    .on_click((e, cx) => {
      cx.stop_propagation()
      action(e)
      cx.notify()
    })
    .child(text)
}

function pageTabs(v) {
  const n = v.inboxCount
  const tabs = line().role('tab_list').accessibility_label('Watchdesk views')
    .flex_wrap().gap(v.wide ? 3 : 1).text_size(v.narrow ? 11 : v.wide ? 13 : 12)
  for (const page of pages) {
    if (page === 'Hidden Spaces' && v.state.page !== page) continue
    if (v.state.page === 'Hidden Spaces' && page === 'Inbox') continue
    const current = v.state.page === page
    const title = translate(v, page) + (page === 'Inbox' && n ? '  ' + n : '')
    const tint = current ? v.t.foreground : v.t.muted
    tabs.child(button(v, page, title, () => v.change(page), tint, page + ' · [ / ] to switch tabs')
      .role('tab').aria_selected(current).accessibility_label(title)
      .px(v.narrow ? 3 : 4).font_medium().when(current, (b) => b.bg(v.t.selected)))
  }
  return tabs
}

function headerTools(v) {
  const title = v.stackHeader ? '⚙ Herdr Watchdesk' : '⚙'
  const settings = button(v, 'settings', title, () => {
    v.handle.focus()
    v.picker = null
    v.choice = null
    v.menu = v.menu === 'settings' ? null : 'settings'
  }, v.t.foreground, 'Watchdesk settings, Look options and layouts')
  const hide = button(v, 'hide', '‹', () => run('layout.hide', { id: 'sidebar' }), v.t.dim, 'Hide sidebar · ⌘B')
  return line().when(v.narrow, (b) => b.w_full().justify_between()).child(settings).child(hide)
}

export function header(v) {
  const bar = (v.stackHeader ? v_flex().flex_none().py(4) : line().h(40))
    .id('top').px(6).on_mouse_down('left', (e, cx) => {
      if (e.click_count === 2) run('layout.resize', { id: 'sidebar', px: 300 })
    })
  if (v.stackHeader) return bar.child(headerTools(v)).child(pageTabs(v))
  return bar.child(pageTabs(v)).child(div().flex_1()).child(headerTools(v))
}

export function emptyList(v) {
  const box = v_flex().p(10).gap(5).text_color(v.t.muted)
  if (v.query) return box.child(translate(v, 'No matches'))
  if (v.state.page === 'Hidden Spaces')
    return box.child(translate(v, 'No hidden spaces')).child(div().text_size(12).whitespace_normal()
      .child('Use the crossed-out eye in Spaces to hide a space here.'))
  if (v.state.page === 'Spaces' && v.model.roots.some((s) => v.state.hiddenSpaces.includes(s.id)))
    return box.child(translate(v, 'No visible spaces')).child(button(v, 'view-hidden', 'View hidden spaces',
      () => v.change('Hidden Spaces'), v.t.accent))
  if (v.state.page === 'Inbox') return box.child(translate(v, 'All caught up'))
  return box.child(translate(v, 'Nothing here yet'))
}

export function storageNotice(v) {
  return div().id('storage-notice').role('alert').flex_none().mx(8).my(4).px(8).py(5).rounded(6)
    .bg(v.t.surface).border_1().border_color(v.t.ansi3).text_size(11).text_color(v.t.foreground)
    .whitespace_normal().child(v.storageError)
}

export function banner(v) {
  const bar = line().px(8).gap(4).h(30)
  for (const status of ['blocked', 'failed']) {
    const n = v.counts[status]
    if (n)
      bar.child(
        button(
          v,
          'alert' + status,
          translate(v, statusLabel(status, v.counts.waitKind)) + ' · ' + n,
          () => v.change('Agents', status),
          color(v.t, status, v.counts.waitKind),
        ),
      )
  }
  return bar
}

function filterLabels(v) {
  if (v.state.page === 'Hidden Spaces') return {
    scope: 'Hidden Spaces · Names, tabs, paths',
    hint: 'Filter hidden spaces by name, machine, path or tab title',
  }
  if (v.state.page === 'Teams') return { scope: translate(v, 'Teams'), hint: 'Search visible projects, teams or roles' }
  const agents = ['Agents', 'Inbox'].includes(v.state.page)
  const scope = agents ? 'Agents across all spaces' : 'Spaces · Tabs · Panes · Agents'
  const replies = v.options.review_rows === false ? '' : ' and reply titles'
  const source = agents ? 'Agents, including hidden spaces' : 'Visible space tree'
  const hint = source + ' · Filter names, programs, titles, paths' + replies + '. No message or output search.'
  return { scope, hint }
}

export function search(v) {
  const { scope, hint } = filterLabels(v)
  const field = line().id('filter').mx(9).h(30).px(7).gap(5).rounded(6).bg(v.t.hover)
    .tooltip(hint).accessibility_label(hint)
    .child(svg('mods/workspace-chrome/search.svg').size(14).flex_none().text_color(v.t.muted))
    .child(Input.new(v.input).min_w(0).flex_1().h_full().text_size(12).text_color(v.t.foreground))
  if (v.query) field.child(button(v, 'clear', '×', () => v.clear(), v.t.foreground, 'Clear filter · Esc'))
  field.child(button(v, 'filters', '≡', () => { v.tools = !v.tools }, v.t.muted, 'Agent filters and saved searches'))
  const box = v_flex().flex_none().mb(6).child(field)
  const focused = selectedProject(v)
  if (focused && v.state.page === 'Spaces')
    box.child(button(v, 'all-projects', '×  ' + focused.name, () => { v.state.concentrate = null }, v.t.accent, 'Show all projects'))
  if (v.query || v.searching)
    box.child(div().mx(11).mt(4).text_size(11).text_color(v.t.muted).truncate().child(scope))
  return box
}

export function panel(v) {
  return actionPanel(v, null).mx(6).mb(5)
}

function menuHeading(v, i) {
  const target = i && describe(i, v.model)
  const box = v_flex().px(5).pb(4).border_b(1).border_color(v.t.border)
  box.child(line().font_medium()
    .child(label(target?.title || translate(v, 'Watchdesk settings')))
    .child(button(v, 'dismiss', '×', () => { v.menu = null }, v.t.muted, 'Close menu · Esc')))
  if (target) {
    box.accessibility_label(target.hint)
    const preview = target.preview === target.path ? null : target.preview
    for (const text of [target.type, preview, target.project]) {
      if (text && text !== target.title)
        box.child(div().truncate().text_color(v.t.muted).child(text))
    }
  }
  return box
}

function actionPanel(v, i) {
  const actions = i ? menuActions(v, i) : settingsActions(v)
  const box = v_flex().flex_none().p(6).rounded(8).bg(v.t.surface).text_size(12)
    .id('actions-list').max_h(360).overflow_y_scrollbar().border_1().border_color(v.t.border).child(menuHeading(v, i))
  for (const [title, fn] of actions) {
    const action = button(v, 'action-' + title, translate(v, title), () => selectAction(v, fn), v.t.foreground)
    const key = i && actionKey(v, title)
    if (key) action.child(div().flex_1()).child(div().text_color(v.t.muted).child(key))
    if (!i && v.narrow) action.text_size(11)
    if (title === v.choice) action.bg(v.t.selected).text_color(v.t.accent)
    box.child(action)
  }
  return box
}

function anchoredMenu(v, i, trigger) {
  const key = v.menuKey
  const id = (i.kind || 'pane') + '-actions-' + i.id
  const menu = actionPanel(v, i).id(id).w(v.narrow ? 196 : 256).shadow_lg().mt(3)
    .on_mouse_down_out((_, cx) => {
      if (v.menu !== i.id || key !== v.menuKey) return
      v.menu = null
      cx.notify()
    })
  // Popup measures only its trigger, leaving row height and scroll indices intact.
  return Popup.new('anchor-' + id, trigger.w_full()).w_full().flex_none().anchor('top_left').content(menu)
}

function openRowMenu(v, r, index, cx) {
  cx.stop_propagation()
  showMenu(v, r, index)
  cx.notify()
}

function workingLoader(t) {
  return svg('mods/workspace-chrome/spinner.svg').size(12).flex_none().text_color(color(t, 'working')).spin(900)
}

function branchCounts(v, container, { i, counts }, stacked) {
  const keys = ['blocked', 'failed', 'working', 'done'].filter(
    (k) => counts[k] && (k !== 'done' || v.options.review_rows !== false),
  )
  if (!keys.length) return
  const bar = stacked ? line().w_full().flex_wrap().gap(5) : container
  for (const k of keys) {
    const description = translate(v, statusLabel(k, counts.waitKind)) + ' · ' + counts[k]
    const showLoader = k === 'working' && (i.kind === 'tab' || i.kind === 'space')
    const symbol = { failed: '!', blocked: counts.waitKind === 'question' ? '?' : '◆', working: '●', done: '✓' }[k]
    const counter = showLoader ? line().gap(3).child(workingLoader(v.t)) : div()
    bar.child(counter.flex_none().tooltip(description).accessibility_label(description)
      .text_color(color(v.t, k, counts.waitKind)).text_size(11).child(symbol + counts[k]))
  }
  if (stacked) container.child(bar)
}

function badge(v, b, r, index, stacked) {
  if (r.counts && v.options.counts) branchCounts(v, b, r, stacked)
  const count = r.i.results?.length
  if (v.options.review_rows === false || !count) return
  const hint = 'Show or hide unreviewed replies'
  b.child(button(v, 'reviews' + index, '● ' + count + ' to review',
    () => v.toggleReviews(r.i), v.t.done, hint)
    .accessibility_label(count + ' to review · ' + hint))
}

function nodeIcon(i, t) {
  if (!i.agent) return div().text_color(t.dim).child('>_')
  if (i.status === 'working' && !i.ended) return workingLoader(t)
  if (i.waitKind === 'question') return div().text_color(color(t, i.status, i.waitKind)).child('●')
  if (i.status === 'failed') return div().font_bold().text_color(color(t, 'failed')).child('!')
  if (i.status === 'blocked') return div().text_color(color(t, 'blocked')).child('◆')
  if (i.program?.icon)
    return i.program.tint ? svg(i.program.icon).size(14).flex_none().text_color(t.foreground)
      : image(i.program.icon).size(14).flex_none()
  return div().text_color(color(t, i.status, i.waitKind)).child(i.status === 'unknown' ? '◌' : '●')
}

function addButton(v, id, hint, label, action, enabled = true) {
  return button(v, id, '+', e => {
    if (e.click_count > 1) return
    action()
  }, enabled ? v.t.foreground : v.t.dim, hint)
    .w(26).justify_center().text_size(16)
    .accessibility_label(label)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function spaceTabButton(v, r, index, info) {
  const i = r.i
  const member = i.spaceIds ? ' · Space ' + (i.spaceIds.indexOf(i.targetId) + 1) + ' of ' + i.spaceIds.length : ''
  const destination = i.machine || info.path
  const context = member || (destination ? ' · ' + short(destination, 22) : '')
  const tip = 'New tab in ' + short(i.name, 20) + context + ' · T'
  return addButton(v, 'new-tab-' + i.id, tip, 'New tab in ' + info.project + member + ' · T',
    () => newTabFromRow(v, r, index))
}

// Folds the whole space when it is fully open, else opens it and every tab.
function foldAllButton(v, i, index) {
  const open = spaceExpanded(v, i)
  const hint = foldLabel(v, i) + ' · Z'
  const icon = svg('mods/herdr-watchdesk/' + (open ? 'fold-all' : 'unfold-all') + '.svg')
    .size(15).flex_none().text_color(v.t.muted)
  return button(v, 'fold-all-' + i.id, icon, (e) => {
    if (e.click_count > 1) return
    v.handle.focus()
    v.at = index
    toggleTabFolds(v, [i])
  }, v.t.muted, hint)
    .w(26).justify_center()
    .accessibility_label(hint + ' · ' + i.name)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function closeSpaceButton(v, r, index, info) {
  const hint = translate(v, 'Close space…') + ' · ' + info.title
  return button(v, 'close-space-' + r.i.id, '×', e => {
    if (e.click_count > 1 || v.list[index] !== r) return
    closeSpaceFromRow(v, r.i)
  }, v.t.muted, hint).w(24).justify_center().text_size(16)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function visibilityButton(v, i, index, info) {
  const project = [info.title, i.machine, info.path].filter(Boolean).join(' · ')
  const [label, act] = visibilityAction(v, i)
  const hint = i.spaceIds ? 'Hide ' + i.spaceIds.length + ' spaces in this project' : label
  const icon = svg('mods/herdr-watchdesk/' + (i.hidden ? 'eye' : 'eye-off') + '.svg')
    .size(16).flex_none().text_color(v.t.muted)
  const id = (i.hidden ? 'restore-space-' : 'hide-space-') + i.id
  return button(v, id, icon, (e) => {
    // The next space may have just moved under the pointer.
    if (e.click_count > 1) return
    v.handle.focus()
    v.at = index
    selectAction(v, act)
  }, v.t.muted, hint)
    .accessibility_label(hint + ' · ' + project)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function splitButton(v, r, index, info) {
  const action = 'Split ' + splitDirection
  const target = r.i.preview
  const name = target?.name || target?.title || target?.mod || target?.pane
  const ready = !!r.source?.pane && !r.i.incomplete
  const summary = [action, short(info.title, 20), name && short(name, 18), 'V'].filter(Boolean)
  const hint = ready ? summary.join(' · ') : 'New pane unavailable · Check the tab'
  const context = [ready ? action : hint, info.title, info.project, name, 'V'].filter(Boolean).join(' · ')
  return addButton(v, 'new-pane-' + r.id, hint, context, () => splitFromRow(v, r, index), ready)
}

function closeButton(v, r, index, kind, info) {
  const action = 'Close ' + kind
  const tab = kind === 'pane' && v.model.tabs.get(r.i.tab)
  const context = [info.title, tab && tabLabel(tab), info.project, r.i.pane, 'X'].filter(Boolean).join(' · ')
  const id = 'close-' + kind + '-' + (r.i.pane || r.id) + (r.alias ? '-alias' : '')
  return button(v, id, '×', e => {
    if (!(e.click_count > 1)) closeFromRow(v, r, index)
  }, v.t.muted, action + ' · ' + short(info.title, 30) + ' · X')
    .w(26).justify_center().text_size(16)
    .accessibility_label(action + ' · ' + context)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function newReplyCount(n) {
  if (n) return { text: n + ' new', hint: n === 1 ? '1 agent with a new reply' : n + ' agents with new replies' }
}

function replyNotice(v, r) {
  const i = r.i
  if (i.newReply && !r.alias) return { text: translate(v, 'New reply'), hint: translate(v, 'New reply') }
  if (v.options.counts === false || i.hidden) return
  // Use only the visible native tabs of this project, including when expanded.
  const n = i.kind === 'space' ? i.children.reduce((sum, tab) => sum + tab.newReplies, 0) : i.newReplies
  return newReplyCount(n)
}

function replyPill(v, id, notice) {
  return div().id('new-reply-' + id).flex_none().rounded(5).px(6).py(2)
    .bg(v.t.accent).text_color(v.t.accent_foreground).font_semibold().text_size(11)
    .tooltip(notice.hint).accessibility_label(notice.hint).child(notice.text)
}

function nodeText(v, r, title, details, notice) {
  const i = r.i
  const text = v_flex().flex_1().min_w(0).gap(1)
  if (i.tone && v.t[i.tone]) text.text_color(v.t[i.tone])
  const name = (isPinned(i, v.state) ? '★ ' : '') + title
  text.child(notice ? line().w_full().gap(4).child(label(name)).child(replyPill(v, i.id, notice))
    : div().truncate().child(name))
  for (const [n, detail] of details.entries()) {
    const tint = i.agent && !n && !i.ended && i.status !== 'idle' ? color(v.t, i.status, i.waitKind) : v.t.muted
    text.child(div().text_size(11).text_color(tint).truncate().child(detail))
  }
  return text
}

function teamSummary(v, text, team) {
  const { blocked, failed } = team.counts
  const tint = blocked ? color(v.t, 'blocked') : failed ? color(v.t, 'failed') : v.t.muted
  text.child(div().text_size(11).whitespace_normal().text_color(tint).child(summary(v, team)))
}

function compactStatus(v, b, i) {
  const status = i.newReply ? 'done' : i.status
  const word = translate(v, i.newReply ? 'New reply' : statusLabel(status, i.waitKind))
  b.child(div().flex_none().text_size(11).text_color(color(v.t, status, i.waitKind)).child(word))
}

function node(v, b, r, index) {
  const i = r.i, t = v.t
  const { title, details, info, elapsed } = rowText(v, r, age(i.since))
  if (v.temporaryTab === i.id) details.unshift(translate(v, 'Archived · temporary view'))
  const notice = replyNotice(v, r)
  const text = nodeText(v, r, r.mission || title, r.compact || r.mission ? [] : details, notice)
  if (r.mission)
    teamSummary(v, text, r.team)
  else if (r.team && !r.counts && v.options.counts && r.team.members.length > 1) teamSummary(v, text, r.team)
  if (!i.kind && (!v.narrow || v.state.page === 'Spaces')) b.child(nodeIcon(i, t))
  if (v.state.page === 'Spaces' && !i.kind && !i.active && (!i.tone || i.tone === 'default')) text.text_color(t.muted)
  const space = i.kind === 'space'
  const close = v.state.page === 'Agents' ? r.idleGuard && 'pane'
    : v.state.page === 'Spaces' && v.temporaryTab !== (i.tab || i.id) && closeKind(i)
  // Keep the title card out of the hover area of the action buttons.
  if (space || close) rowTip(v, text.id(space ? 'space-title-' + i.id : 'row-title-' + index), menuKey(r), info, i)
  else rowTip(v, b, menuKey(r), info, i)
  const stacked = v.narrow || !v.wide && (notice || !!r.counts || v.options.density === 'watchdesk' && i.results?.length)
  if (stacked) badge(v, text, r, index, true)
  if (space) spaceDot(v, b, i)
  b.child(text)
  if (r.branch && !i.kind) b.child(foldButton(v, r, index))
  if (r.compact && !notice) compactStatus(v, b, i)
  if (!r.compact && elapsed && !v.narrow && !notice)
    b.child(div().flex_none().text_size(11).text_color(t.dim).child(elapsed))
  if (!stacked) badge(v, b, r, index, false)
  rowActions(v, b, r, index, info, space, close)
  describeActions(v, b, r, index, info, space, close, notice)
  if (i.active && !r.alias) i.kind ? b.text_color(t.accent) : b.bg(t.selected)
  if (i.kind) b.font_medium()
}

function spaceDot(v, b, i) {
  const token = projectColor(v.state, i)
  if (!token) return
  b.child(div().size(8).rounded(4).flex_none().bg(v.t[token] || v.t.muted)
    .accessibility_label('Space color'))
}

function rowActions(v, b, r, index, info, space, close) {
  const i = r.i
  if (v.state.page === 'Inbox' && i.agent && !i.ended)
    b.child(button(v, 'reply-' + i.id, v.narrow ? '↩' : translate(v, 'Quick reply'),
      () => run('terminal.peek', { terminal: i.id }), v.t.accent, translate(v, 'Quick reply') + ' · ' + (i.role || i.name)))
  const canAdd = space && !i.hidden && v.state.page === 'Spaces'
  const active = v.hoverRow === menuKey(r) || v.handle.is_focused() && v.at === index || v.menu === i.id
  const show = v.options.row_actions !== 'hover' || active
  if (v.options.row_actions === 'hover' && (space || close))
    b.on_hover((on, cx) => {
      const key = menuKey(r)
      if (!on && v.hoverRow !== key) return
      v.hoverRow = on ? key : null
      cx.notify()
    })
  if (show && canAdd) b.child(foldAllButton(v, i, index))
  if (show && canAdd) b.child(spaceTabButton(v, r, index, info))
  if (show && space) b.child(visibilityButton(v, i, index, info))
  if (show && canAdd && !v.narrow && !i.spaceIds) b.child(closeSpaceButton(v, r, index, info))
  if (show && close === 'tab') b.child(splitButton(v, r, index, info))
  if (show && close) b.child(closeButton(v, r, index, close, info))
}

function describeActions(v, b, r, index, info, space, close, notice) {
  const i = r.i
  const canAdd = space && !i.hidden && v.state.page === 'Spaces'
  const hint = i.hidden ? 'Hidden space · ' + info.hint : [info.hint, notice?.hint].filter(Boolean).join(' · ')
  const split = close === 'tab' ? ' · V to split ' + splitDirection : ''
  const key = canAdd ? ' · T for new tab' : close ? split + ' · X to close ' + close : ''
  b.role('button').accessibility_label(hint + key)
    .when((canAdd || close || i.ended) && v.at === index && !v.menu && !v.searching, el => el.aria_active_descendant())
    .on_mouse_down('right', (_, cx) => openRowMenu(v, r, index, cx))
}

function savedReplies(v, b, r, index) {
  const i = r.i
  const labelText = i.results.length + ' to review'
  const name = i.name + (i.suffix || '')
  const hint = 'Show or hide saved replies · ' + labelText + ' · ' + i.crumb + ' · ' + name
  b.role('button').accessibility_label(hint).tooltip('Show or hide saved replies')
    .child(v.state.folds['reviews:' + i.id] !== false && !v.query ? '▸' : '▾')
    .when(v.at === index && !v.menu && !v.searching, el => el.aria_active_descendant())
    .text_size(11).text_color(v.t.done)
    .child(label(name)).child(div().flex_none().child(labelText))
}

function foldButton(v, r, index) {
  return button(v, 'branch' + index, r.closed ? '▸' : '▾', () => {
    v.at = index
    v.handle.focus()
    v.toggle(r)
  }, v.t.dim, 'Toggle branch').w(17).justify_center()
}

// Tint the guides of a colored space's descendants.
function guideTint(v, r) {
  const i = r.i
  if (!i || !v.spaceTints?.size || i.kind === 'space') return
  const space = i.kind === 'tab' ? i.space : v.model.tabs.get(i.tab)?.space
  return space && v.spaceTints.get(space.id)
}

function treeIndent(v, b, r) {
  if (!r.depth) return b.pl(3)
  const width = v.narrow ? 6 : 10
  const step = width + 5 + 7
  const left = v.narrow ? Math.min(30, 7 + 10 * (r.depth - 1)) : 11 + Math.min(4, r.depth - 1) * step
  b.pl(left)
  const guide = div().flex_none().w(width).h(17).mt(-17)
  if (v.options.guides) {
    const token = guideTint(v, r)
    guide.border_l(1.5).border_b(1.5).rounded_bl(6).border_color((token && v.t[token]) || v.t.input || v.t.border)
  }
  b.child(guide)
  if (r.kind === 'node' && !r.i.kind) b.min_h(26).py(0).text_size(12.5)
  if (r.i?.kind === 'tab' && r.branch && !r.closed) b.py(1)
}

function dragLook(v, b, r, index) {
  b.on_window_mouse_move((e, cx) => hoverDrop(v, index, e, cx))
  if (v.drag.source === r) b.opacity(0.45)
  if (v.drop?.index !== index) return
  const plan = dropPlan(v, v.drag.source, r, v.drop.after)
  if (!plan) return
  const accent = plan.run ? v.t.accent : v.t.ansi1
  if (plan.kind === 'before') b.border_t(2).border_color(accent)
  else if (plan.kind === 'after') b.border_b(2).border_color(accent)
  else b.border_1().border_color(accent).bg(v.t.hover)
}

// The drop preview under the tree: what releasing here does.
export function dragBar(v) {
  const plan = v.drop && dropPlan(v, v.drag.source, v.list[v.drop.index], v.drop.after)
  const text = plan ? plan.label : 'Drop on a space or tab · Esc to cancel'
  const box = v_flex().flex_none().mx(8).my(4).px(8).py(5).rounded(6).bg(v.t.surface).border_1()
    .border_color(plan?.run ? v.t.accent : v.t.border).text_size(11)
    .child(div().truncate().text_color(plan && !plan.run ? v.t.ansi1 : v.t.foreground).child(text))
  // Always two lines: a growing preview would shift the rows under a still pointer.
  return box.h(44).child(div().truncate().text_color(v.t.ansi3 || v.t.muted).child(plan?.warning || ' '))
}

export function row(v, r, index) {
  const t = v.t,
    i = r.i
  const b = line()
    .id('row' + index)
    .min_h(29)
    .py(3)
    .pr(5)
    .gap(5)
    .rounded(5)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down('left', (e) => press(v, r, index, e))
    .on_click((e, cx) => {
      if (recentlyDragged(v)) return
      if (i?.kind === 'space' && e.click_count === 2) return openRowMenu(v, r, index, cx)
      v.at = index
      v.handle.focus()
      v.activate(r, cx)
      cx.notify()
    })
  if (v.handle.is_focused() && index === v.at) b.bg(t.selected).text_color(t.accent)
  if (v.drag) dragLook(v, b, r, index)
  treeIndent(v, b, r)
  if (r.kind === 'head') {
    b
      .font_medium()
      .text_color(color(t, r.status, r.waitKind))
      .child(r.closed ? '▸' : '▾')
      .child(label(translate(v, r.name)))
    b.child(String(r.count))
    if (r.newReplies && v.options.counts !== false) {
      const notice = newReplyCount(r.newReplies)
      b.child(replyPill(v, r.id, notice)).role('button').accessibility_label(r.name + ' · ' + notice.hint)
    }
    return b
  }
  if (r.branch && i?.kind) b.child(foldButton(v, r, index))
  else if (!r.branch && !r.group && !v.narrow && !i?.hidden && (!r.depth || i?.kind))
    b.child(div().w(17))
  if (r.kind === 'node') node(v, b, r, index)
  if (r.kind === 'saved') savedReplies(v, b, r, index)
  if (r.kind === 'all') b.text_size(11).text_color(t.done).child('Mark all as reviewed')
  if (r.kind === 'past')
    b.text_size(12)
      .text_color(t.dim)
      .role('button').accessibility_label(i.name + ' · Ended · No linked output')
      .tooltip('Session ended · No linked output')
      .child(label(i.name + ' · No linked output'))
      .child(age(i.since))
  if (r.result) {
    const action = !i.ended ? 'Open reply' : endedReply(i, r.result) ? 'Check saved reply' : 'No linked output'
    b.role('button').tooltip(action + ' · ' + short(r.result.title, 32))
      .when(v.at === index && !v.menu && !v.searching, el => el.aria_active_descendant())
      .accessibility_label(action + ' · ' + r.result.title)
      .text_size(11)
      .child(label('Reply · ' + r.result.title))
      .child(age(r.result.at))
      .child(button(v, 'ack' + index, '✓', () => review(v, i, r.result), t.done, 'Mark as reviewed'))
  }
  if (r.kind === 'node' && v.menu === i.id && v.at === index) return anchoredMenu(v, i, b)
  return b
}

export function footer(v) {
  const space = v.model.roots.find((s) => s.active)
  const bar = line().border_t(1).border_color(v.t.border).px(6).gap(4).h(40).text_size(12)
  bar.child(button(v, 'new-space', translate(v, '+ Space'), () => run('space.new', {
    machine: '', folder: home(),
  }), v.t.foreground, 'New space in your local home folder')
    .bg(v.t.hover).font_medium())
  if (space) {
    const hint = 'New tab in ' + describe(space, v.model).project
    const tip = 'New tab in ' + short(space.name, 28)
    bar.child(button(v, 'new-tab', translate(v, '+ Tab'), () => newTab(space), v.t.foreground, tip)
      .accessibility_label(hint).bg(v.t.hover).font_medium())
    bar.child(label('in ' + space.name).text_size(11).text_color(v.t.muted).tooltip(tip).accessibility_label(hint))
  } else bar.child(div().flex_1())
  return bar.child(button(v, 'palette', '⌘', () => run('app.palette'), v.t.muted, 'Command palette'))
}

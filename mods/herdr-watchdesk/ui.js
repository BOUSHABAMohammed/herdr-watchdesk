import { summary } from './missions.js'
import { counted, translate } from './strings.js'
import { div, svg, image } from 'gpui-kit'
import { h_flex, v_flex, Input, Popup } from 'gpui-base'
import { selectedProject } from './supervision.js'
import { showTasks } from './reviewStack.js'
import { ideaCount, openIdeas } from './ideas.js'
import { home, run, settings } from 'herdr'
import { splitDirection, splitFromRow } from './split.js'
import { closeKind } from './closing.js'
import { statusLabel, tabLabel } from './model.js'
import { isPinned } from './projects.js'
import { describe, rowText, short, watchdeskTree } from './presentation.js'
import { hideTip, rowTip } from './tips.js'
import {
  pages, visibilityAction, showAllHidden, menuKey, menuActions, showMenu, selectAction, openItem, openSettings,
  newTab, newTabFromRow, closeFromRow, closeSpaceFromRow, actionKey, occupies,
} from './actions.js'
import { headerFill, paneSelection, projectColor, resolveColor, sidebarInk } from './colors.js'
import { dropPlan, hoverDrop, press, recentlyDragged } from './drag.js'
import { detachedRow } from './detachedRows.js'
import { peek } from './detached.js'

export const line = () => h_flex().flex_none().items_center()
const label = (s) => div().flex_1().min_w(0).truncate().child(String(s))
// Theme tokens keep contrast on light and dark themes. Questions and approvals stay distinct.
export const color = (t, status, waitKind = undefined) =>
  ({
    failed: t.ansi1,
    blocked: waitKind === 'question' || waitKind === 'action' ? t.blocked : t.ansi3,
    working: t.working,
    done: t.done,
    idle: t.dim,
    unknown: t.muted,
  })[status] || t.muted
export function age(at) {
  if (!at) return ''
  const m = Math.max(0, Math.floor((Date.now() - at) / 60000))
  return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.floor(m / 60) + 'h' : Math.floor(m / 1440) + 'd'
}

export function button(v, id, text, action, tint = v.t.muted, hint = text) {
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
    tabs.child(button(v, page, title, () => v.change(page), tint, page + (lettersWork(v) ? ' · [ / ] to switch views' : ''))
      .role('tab').aria_selected(current).accessibility_label(title)
      .px(v.narrow ? 3 : 4).font_medium().when(current, (b) => b.bg(v.t.selected)))
  }
  return tabs
}

function headerTools(v) {
  const title = v.stackHeader ? '⚙ Herdr Watchdesk' : '⚙'
  const settings = button(v, 'settings', title, () => openSettings(v), v.t.foreground, 'Watchdesk settings, Look options and layouts')
  const hide = button(v, 'hide', '‹', () => run('layout.hide', { id: 'sidebar' }), v.t.dim, 'Hide sidebar · ⌘B')
  const tools = line().when(v.narrow, (b) => b.w_full().justify_between()).child(settings)
  const active = v.projectContext?.active
  if (v.options.project_return && active) tools.child(button(v, 'return-active', '↩', () => v.command('reveal'),
    v.t.accent, 'Return to active task · ' + active.name))
  return tools.child(hide)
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
  if (v.state.page === 'Hidden Spaces') {
    const n = v.state.hiddenSpaces.length
    const title = n ? counted(v, n, 'hidden space unavailable', 'hidden spaces unavailable') : translate(v, 'No hidden spaces')
    const help = n ? 'These spaces may be offline or closed.' : 'Right-click a space and choose Hide from Spaces.'
    return box.child(title).child(div().text_size(12).whitespace_normal().child(translate(v, help)))
  }
  if (v.state.page === 'Spaces' && v.state.hiddenSpaces.length)
    return box.child(translate(v, 'No visible spaces'))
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
    scope: 'Hidden Spaces · Names, tasks, paths',
    hint: 'Filter hidden spaces by name, machine, path or task title',
  }
  if (v.state.page === 'Teams') return { scope: translate(v, 'Teams'), hint: 'Search visible projects, teams or roles' }
  const agents = ['Agents', 'Inbox'].includes(v.state.page)
  const scope = agents ? 'Agents across all spaces' : 'Spaces · Tasks · Panes · Agents'
  const source = agents ? 'Agents, including hidden spaces' : 'Visible space tree'
  const hint = source + ' · Filter names, programs, titles, paths. No message or output search.'
  return { scope, hint }
}

export function search(v) {
  const { scope, hint } = filterLabels(v)
  const field = line().id('filter').mx(9).h(30).px(7).gap(5).rounded(6).bg(v.t.hover)
    .tooltip(hint).accessibility_label(hint)
    .child(svg('mods/workspace-chrome/search.svg').size(14).flex_none().text_color(v.t.muted))
    .child(Input.new(v.input).min_w(0).flex_1().h_full().text_size(12).text_color(v.t.foreground))
  if (v.query) field.child(button(v, 'clear', '×', () => v.clear(), v.t.foreground, 'Clear filter' + (v.menu ? '' : escTag(v))))
  field.child(button(v, 'filters', '≡', () => { v.tools = !v.tools }, v.t.muted, 'Agent filters'))
  const box = v_flex().flex_none().mb(6).child(field)
  const n = v.state.hiddenSpaces.length
  if (n && v.state.page === 'Spaces') {
    const label = counted(v, n, 'hidden', 'hidden')
    box.child(button(v, 'view-hidden', label, () => v.change('Hidden Spaces'), v.t.accent,
      translate(v, 'View hidden spaces') + ' · ' + n).mx(6).text_size(12))
  } else if (n && v.state.page === 'Hidden Spaces') {
    box.child(button(v, 'show-all-hidden', translate(v, 'Show all hidden spaces'), e => {
      // This replaces the hidden count under the pointer after the first click.
      if (e.click_count > 1) return
      showAllHidden(v)
    }, v.t.accent).mx(6).text_size(12))
  }
  const focused = selectedProject(v)
  if (focused && v.state.page === 'Spaces')
    box.child(button(v, 'all-projects', '×  ' + focused.name, () => { v.state.concentrate = null }, v.t.accent, 'Show all projects'))
  if (v.query || v.searching)
    box.child(div().mx(11).mt(4).text_size(11).text_color(v.t.muted).truncate().child(scope))
  return box
}

function menuHeading(v, i) {
  const target = describe(i, v.model, v)
  const box = v_flex().flex_none().px(5).pb(4).border_b(1).border_color(v.t.border)
  box.child(line().font_medium()
    .child(label(target.title))
    .child(button(v, 'dismiss', '×', () => { v.menu = null }, v.t.muted, 'Close menu' + escTag(v))))
  box.accessibility_label(target.hint)
  const preview = target.preview === target.path ? null : target.preview
  for (const text of [target.type, preview, target.project]) {
    if (text && text !== target.title)
      box.child(div().truncate().text_color(v.t.muted).child(text))
  }
  return box
}

function actionPanel(v, i) {
  const actions = menuActions(v, i)
  // Popup handles edge placement. Limit the menu only when the window is too short.
  const height = globalThis.window?.viewport_size?.().height
  const limit = height ? Math.max(1, Math.floor(height / (Number(settings().zoom) || 1) - 32)) : 360
  const box = v_flex().flex_none().px(6).py(8).rounded(8).bg(v.t.surface).text_size(12)
    .max_h(limit).overflow_y_scrollbar().track_scroll(v.menuScroll)
    .border_1().border_color(v.t.border).child(menuHeading(v, i))
  for (const [title, fn] of actions) {
    const action = button(v, 'action-' + title, translate(v, title), () => selectAction(v, fn), v.t.foreground)
    const key = v.handle.is_focused() && actionKey(v, title)
    if (key) action.child(div().flex_1()).child(div().text_color(v.t.muted).child(key))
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

export function workingLoader(t) {
  return svg('mods/workspace-chrome/spinner.svg').size(12).flex_none().text_color(color(t, 'working')).spin(900)
}

function branchCounts(v, container, { i, counts, closed }, stacked) {
  const keys = ['blocked', 'failed', 'working'].filter(k => counts[k])
  if (!keys.length) return
  const bar = stacked ? line().w_full().flex_wrap().gap(5) : container
  for (const k of keys) {
    const description = translate(v, statusLabel(k, counts.waitKind)) + ' · ' + counts[k]
    // Only the outermost folded row animates; open rows leave it to the rows below.
    const showLoader = k === 'working' && closed && (i.kind === 'tab' || i.kind === 'space')
    const symbol = { failed: '!', blocked: counts.waitKind === 'question' ? '?' : '◆', working: '●' }[k]
    const counter = showLoader ? line().gap(3).child(workingLoader(v.t)) : div()
    bar.child(counter.flex_none().tooltip(description).accessibility_label(description)
      .text_color(color(v.t, k, counts.waitKind)).text_size(11).child(symbol + counts[k]))
  }
  if (stacked) container.child(bar)
}

function nodeIcon(i, t) {
  if (!i.agent) return div().text_color(t.dim).child('>_')
  if (i.status === 'working' && !i.ended) return workingLoader(t)
  if (i.waitKind === 'question') return div().text_color(color(t, i.status, i.waitKind)).child('●')
  if (i.status === 'failed') return div().font_bold().text_color(color(t, 'failed')).child('!')
  if (i.status === 'blocked') return div().text_color(color(t, 'blocked', i.waitKind)).child('◆')
  if (i.program?.icon)
    return i.program.tint ? svg(i.program.icon).size(14).flex_none().text_color(t.foreground)
      : image(i.program.icon).size(14).flex_none()
  return div().text_color(color(t, i.status, i.waitKind)).child(i.status === 'unknown' ? '◌' : '●')
}

// Bare letters reach Watchdesk only while the sidebar has the keyboard. Otherwise they are
// typed into the terminal, so only the keyboard-selected row advertises them.
export const ownsKeys = (v, index) => v.handle.is_focused() && v.at === index
// An open row menu or the search field takes the letters for itself.
// Escape reaches the sidebar from itself or its search field, never from a terminal.
const escTag = v => v.handle.is_focused() || v.searching ? ' · Esc' : ''
export const lettersWork = v => v.handle.is_focused() && !v.menu && !v.searching
export const keysWork = (v, index) => v.at === index && lettersWork(v)
export const keyTag = (v, index, key) => keysWork(v, index) ? ' · ' + key : ''

// Row buttons fit inside the shortest row, so showing them never changes its height.
const rowButton = (b, width = 26) => b.w(width).h(23).flex_none().justify_center()

function addButton(v, id, hint, label, action, enabled = true) {
  return rowButton(button(v, id, '+', e => {
    if (e.click_count > 1) return
    action()
  }, enabled ? v.t.foreground : v.t.dim, hint))
    .text_size(16)
    .accessibility_label(label)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function spaceTabButton(v, r, index, info) {
  const i = r.i
  const member = i.spaceIds ? ' · Space ' + (i.spaceIds.indexOf(i.targetId) + 1) + ' of ' + i.spaceIds.length : ''
  const destination = i.machine || info.path
  const context = member || (destination ? ' · ' + short(destination, 22) : '')
  const tip = 'New task in ' + short(i.name, 20) + context + keyTag(v, index, 'T')
  return addButton(v, 'new-tab-' + i.id, tip, 'New task in ' + info.project + member + keyTag(v, index, 'T'),
    () => newTabFromRow(v, r, index))
}

function closeSpaceButton(v, r, index, info) {
  const hint = translate(v, 'Close space…') + ' · ' + info.title
  return rowButton(button(v, 'close-space-' + r.i.id, '×', e => {
    if (e.click_count > 1 || v.list[index] !== r) return
    closeSpaceFromRow(v, r.i)
  }, v.t.muted, hint)).text_size(16)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

// Hidden Spaces only. Hiding a space is in its right-click menu.
function restoreButton(v, i, index, info) {
  const project = [info.title, i.machine, info.path].filter(Boolean).join(' · ')
  const [hint, act] = visibilityAction(v, i)
  const icon = svg('mods/herdr-watchdesk/eye.svg')
    .size(16).flex_none().text_color(v.t.muted)
  return rowButton(button(v, 'restore-space-' + i.id, icon, (e) => {
    // The next space may have just moved under the pointer.
    if (e.click_count > 1) return
    v.handle.focus()
    v.at = index
    selectAction(v, act)
  }, v.t.muted, hint))
    .accessibility_label(hint + ' · ' + project)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function splitButton(v, r, index, info) {
  const action = 'Split ' + splitDirection
  const task = r.task || r.i
  const target = task.preview
  const name = target?.name || target?.title || target?.mod || target?.pane
  const ready = !!r.source?.pane && !task.incomplete
  const summary = [action, short(info.title, 20), name && short(name, 18), keysWork(v, index) && 'V'].filter(Boolean)
  const hint = ready ? summary.join(' · ') : 'New pane unavailable · Check the task'
  const context = [ready ? action : hint, info.title, info.project, name, keysWork(v, index) && 'V'].filter(Boolean).join(' · ')
  return addButton(v, 'new-pane-' + task.id, hint, context, () => splitFromRow(v, r, index), ready)
}

function closeButton(v, r, index, kind, info) {
  const action = kind === 'tab' ? 'Close task' : 'Close pane'
  const tab = kind === 'pane' && v.model.tabs.get(r.i.tab)
  const context = [info.title, tab && tabLabel(tab), info.project, r.i.pane, keysWork(v, index) && 'X'].filter(Boolean).join(' · ')
  const id = 'close-' + kind + '-' + (r.i.pane || r.id) + (r.alias ? '-alias' : '')
  return rowButton(button(v, id, '×', e => {
    if (!(e.click_count > 1)) closeFromRow(v, r, index)
  }, v.t.muted, action + ' · ' + short(info.title, 30) + keyTag(v, index, 'X')))
    .text_size(16)
    .accessibility_label(action + ' · ' + context)
    .on_mouse_down('left', (_, cx) => cx.stop_propagation())
}

function newReplyCount(v, n) {
  if (n) return { text: counted(v, n, 'done', 'done'),
    hint: counted(v, n, 'agent finished · Not read yet', 'agents finished · Not read yet') }
}

// A detached agent with an unread reply may still be working: never call it done.
function unreadCount(v, n) {
  return { text: counted(v, n, 'unread', 'unread'),
    hint: counted(v, n, 'agent with unreviewed replies', 'agents with unreviewed replies') }
}

// Only helpers from this native tab disappear under the fold, not aliases.
function foldedReplies(v, parent) {
  let count = 0, target
  function collect(item) {
    if (item.tab !== parent.tab) return
    if (item.newReply) {
      count++
      if (!target || item.since < target.since) target = item
    }
    item.children.forEach(collect)
  }
  collect(parent)
  if (!count || (count === 1 && parent.newReply)) return
  return { ...newReplyCount(v, count), target }
}

function replyNotice(v, r) {
  const i = r.i
  if (r.alias) return
  if (r.closed && !i.kind && r.counts?.done && v.options.counts !== false) {
    const notice = foldedReplies(v, i)
    if (notice) return notice
  }
  if (i.newReply) return { text: translate(v, 'Done'), hint: translate(v, 'Finished · Not read yet') }
  if (!r.closed || v.options.counts === false || i.hidden) return
  // Expanded branches delegate each completion to their visible children.
  const n = i.kind === 'space' ? i.children.reduce((sum, tab) => sum + tab.newReplies, 0) : i.newReplies
  const notice = newReplyCount(v, n)
  if (notice && i.kind === 'tab' && watchdeskTree(v))
    notice.hint += ' · ' + translate(v, 'Opens the oldest unread reply')
  return notice
}

// Unread agents of a row, oldest first. A space or tab badge opens the first one.
function unreadAgents(v, i) {
  if (!i.kind) return i.newReply ? [i] : []
  const tabs = new Set(i.kind === 'space' ? i.children.map(tab => tab.id) : [i.id])
  return v.model.agents.filter(a => a.newReply && tabs.has(a.tab)).sort((a, b) => a.since - b.since)
}

function openUnread(v, r, cx, target) {
  const agent = target ?? unreadAgents(v, r.i)[0]
  // The pane can change occupants before the sidebar redraws.
  if (!agent || !occupies(agent)) return
  hideTip(v)
  v.menu = null
  openItem(agent, undefined, cx)
}

export function replyPill(v, id, notice, open = undefined) {
  const pill = div().id('new-reply-' + id).flex_none().rounded(5).px(6).py(2)
    .bg(v.t.accent).text_color(v.t.accent_foreground).font_semibold().text_size(11)
    .tooltip(notice.hint + (open ? ' · ' + translate(v, 'Click to open') : '')).accessibility_label(notice.hint).child(notice.text)
  if (!open) return pill
  // The press must not start a row drag, nor the click also open the row.
  return pill.role('button').cursor_pointer().on_mouse_down('left', (_, cx) => cx.stop_propagation())
    .on_click((e, cx) => {
      cx.stop_propagation()
      if (!(e.click_count > 1)) open(cx)
      cx.notify()
    })
}

function nodeText(v, r, title, details, selection) {
  const i = r.i
  const text = v_flex().flex_1().min_w(0).gap(1)
  if (i.tone && v.t[i.tone]) text.text_color(v.t[i.tone])
  const name = (isPinned(r.task || i, v.state) ? '★ ' : '') + title
  const label = div().truncate().child(name)
  if (selection) label.font_semibold().text_color(selection.title)
  if (v.state.page === 'Spaces' && i.kind) {
    const token = i.kind === 'space' ? projectColor(v.state, i) : guideTint(v, r)
    const current = i.active && !r.alias
    const ink = resolveColor(v.t, token) || (current ? v.t.accent : null)
    const header = i.kind === 'space' && v.headerStyle
    if (ink) label.text_color(sidebarInk(ink, header ? headerFill(v, i) : v.t.chrome, v.t.hover))
    if (current || header) label.font_semibold()
  }
  text.child(label)
  for (const [n, detail] of details.entries()) {
    const tint = i.agent && !n && !i.ended && i.status !== 'idle' ? color(v.t, i.status, i.waitKind) : v.t.muted
    text.child(div().text_size(11).text_color(tint).truncate().child(detail))
  }
  return text
}

function teamSummary(v, text, team, showDone = false) {
  const { blocked, failed } = team.counts
  const tint = blocked ? color(v.t, 'blocked') : failed ? color(v.t, 'failed') : v.t.muted
  // Done already has a dedicated badge on the folded tab or its members.
  const details = summary(v, showDone ? team : { counts: { ...team.counts, done: 0 } })
  if (details) text.child(div().text_size(11).whitespace_normal().text_color(tint).child(details))
}

function compactStatus(v, b, i) {
  // Aliases get plain status text, never a second actionable Done badge.
  const status = i.newReply ? 'done' : i.status
  const word = translate(v, i.newReply ? 'Done' : statusLabel(status, i.waitKind))
  b.child(div().flex_none().text_size(11).text_color(color(v.t, status, i.waitKind)).child(word))
}

function node(v, b, r, index, selection) {
  const i = r.i, t = v.t
  const { title, details, info, elapsed } = rowText(v, r, age(i.since))
  if (v.temporaryTab === i.id) details.unshift(translate(v, 'Archived · temporary view'))
  const notice = replyNotice(v, r)
  const text = nodeText(v, r, r.mission || title, r.compact || r.mission ? [] : details, selection)
  if (r.mission && r.closed) teamSummary(v, text, r.team, !notice)
  const agentBranch = r.branch && !i.kind
  const leading = agentBranch && watchdeskTree(v)
  if (leading) b.child(foldButton(v, r, index))
  if (!i.kind && (!v.narrow || v.state.page === 'Spaces')) b.child(nodeIcon(i, t))
  if (v.state.page === 'Spaces' && !i.kind && !i.active && (!i.tone || i.tone === 'default')) text.text_color(t.muted)
  const space = i.kind === 'space'
  const close = v.state.page === 'Agents' ? (r.idleGuard || r.closable) && 'pane'
    : v.state.page === 'Spaces' && v.temporaryTab !== (i.tab || i.id) && closeKind(i)
  // Keep the title card out of the hover area of the action buttons.
  const key = menuKey(r)
  const target = space || close ? text.id(space ? 'space-title-' + i.id : 'row-title-' + index) : b
  rowTip(v, target, key, info, i, keysWork(v, index))
  const stacked = v.narrow || !v.wide && (notice || !!r.counts)
  if (stacked && r.counts && v.options.counts) branchCounts(v, text, r, true)
  if (space) spaceIcon(v, b, i, r.closed)
  b.child(text)
  if (agentBranch && !leading) b.child(foldButton(v, r, index))
  // Hover buttons come before anything permanent: the title gives way, nothing else moves.
  rowActions(v, b, r, index, info, space, close, key)
  if (r.compact && (!i.newReply || r.alias)) compactStatus(v, b, i)
  if (!r.compact && elapsed && !v.narrow && !i.newReply)
    b.child(div().flex_none().text_size(11).text_color(t.dim).child(elapsed))
  if (!stacked && r.counts && v.options.counts) branchCounts(v, b, r, false)
  if (notice) b.child(replyPill(v, i.id, notice, cx => openUnread(v, r, cx, notice.target)))
  describeActions(v, b, r, index, info, space, close, notice)
  if (v.state.page !== 'Spaces') {
    if (i.active && !r.alias) i.kind ? b.text_color(t.accent) : b.bg(t.selected)
    if (i.kind) b.font_medium()
  }
}

function spaceIcon(v, b, i, closed) {
  const token = projectColor(v.state, i)
  const ink = resolveColor(v.t, token) || v.t.muted
  if (v.headerStyle && v.options.project_folders !== false) {
    const name = closed ? 'folder' : 'folder-open'
    b.child(svg('mods/herdr-watchdesk/' + name + '.svg').size(16).flex_none()
      .text_color(sidebarInk(ink, headerFill(v, i), v.t.hover, 3)).accessibility_label('Project'))
  } else if (token) b.child(div().size(8).rounded(4).flex_none().bg(ink).accessibility_label('Space color'))
}

// What the agent is waiting for. A finished agent needs nothing, so it gets no button.
export function inboxAction(i) {
  if (!i.agent) return
  if (i.status === 'failed') return 'Inspect'
  if (i.ended || i.status !== 'blocked') return
  return { question: 'Quick reply', permission: 'Review' }[i.waitKind] || 'Inspect'
}

function rowActions(v, b, r, index, info, space, close, key) {
  const i = r.i
  const respond = v.state.page === 'Inbox' && inboxAction(i)
  if (respond)
    b.child(button(v, 'reply-' + i.id, v.narrow ? '↩' : translate(v, respond),
      // An ended session has no terminal to peek: open what clicking its row opens.
      () => i.ended ? v.activate(r) : run('terminal.peek', { terminal: i.id }), v.t.accent, translate(v, respond) + ' · ' + (i.role || i.name)))
  const canAdd = space && !i.hidden && v.state.page === 'Spaces'
  const active = v.hoverRow === key || v.handle.is_focused() && v.at === index || v.menu === i.id
  const show = v.options.row_actions !== 'hover' || active
  if (v.options.row_actions === 'hover' && (space || close))
    b.on_hover((on, cx) => {
      if (!on && v.hoverRow !== key) return
      v.hoverRow = on ? key : null
      cx.notify()
    })
  if (canAdd && v.headerStyle) {
    // Fixed slots keep the title, counts and idea badge still on hover.
    const slot = make => b.child(show ? make().w(21).px(2) : div().flex_none().w(21).h(23))
    if (!v.narrow) slot(() => spaceTabButton(v, r, index, info))
    if (!i.spaceIds) slot(() => closeSpaceButton(v, r, index, info))
    slot(() => rowButton(button(v, 'project-menu-' + i.id, '⋯', e => {
      if (!(e.click_count > 1) && v.list[index] === r) showMenu(v, r, index)
    }, v.t.muted, 'Project actions · ' + i.name)).on_mouse_down('left', (_, cx) => cx.stop_propagation()))
  } else if (show && canAdd) b.child(spaceTabButton(v, r, index, info))
  if (show && space && i.hidden) b.child(restoreButton(v, i, index, info))
  if (!v.headerStyle && show && canAdd && !v.narrow && !i.spaceIds) b.child(closeSpaceButton(v, r, index, info))
  if (show && (close === 'tab' || close && r.task)) b.child(splitButton(v, r, index, info))
  if (show && close) b.child(closeButton(v, r, index, close, info))
  // Keep persistent badges to the right of every hover-only control.
  const count = canAdd && ideaCount(v, i)
  if (count) b.child(button(v, 'ideas-' + i.id, '💡 ' + count, e => {
    if (e.click_count <= 1 && v.list[index] === r) openIdeas(v, i)
  }, v.t.foreground, 'Ideas · ' + count).flex_none().h(23).on_mouse_down('left', (_, cx) => cx.stop_propagation()))
}

function describeActions(v, b, r, index, info, space, close, notice) {
  const i = r.i
  const canAdd = space && !i.hidden && v.state.page === 'Spaces'
  const hint = i.hidden ? translate(v, 'Hidden space') + ' · ' + info.hint : [info.hint, notice?.hint].filter(Boolean).join(' · ')
  const split = close === 'tab' || r.task ? ' · V to split ' + splitDirection : ''
  const key = canAdd ? ' · T for new task' : close ? split + ' · X to close ' + (close === 'tab' ? 'task' : close) : ''
  const active = r.containsActive && watchdeskTree(v) ? ' · ' + translate(v, 'Contains active pane') : ''
  b.role('button').accessibility_label(hint + active + (keysWork(v, index) ? key : ''))
    .when((canAdd || close || i.ended) && v.at === index && !v.menu && !v.searching, el => el.aria_active_descendant())
    .on_mouse_down('right', (_, cx) => openRowMenu(v, r, index, cx))
}

function foldButton(v, r, index) {
  if (v.query) return div().w(17).flex_none()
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
  const at = depth => v.narrow ? Math.min(30, 7 + 10 * (depth - 1)) : 11 + Math.min(4, depth - 1) * step
  const left = at(r.depth)
  b.pl(left).child(div().flex_none().w(width))
  if (v.options.guides) {
    const token = guideTint(v, r)
    const tint = resolveColor(v.t, token) || v.t.input || v.t.border
    const guide = x => div().absolute().top(0).left(x).border_color(tint)
    // The last sibling gets a rounded corner. Others branch off the trunk, drawn once below.
    const elbow = guide(left).h_1_2().w(width).border_b(1.5)
    b.relative().child(r.guides?.[r.depth] ? elbow : elbow.border_l(1.5).rounded_bl(6))
    // Rows touch, so full-height lines join into one trunk down to the last sibling.
    for (let l = 1; l <= r.depth; l++)
      if (r.guides?.[l] && (l === r.depth || at(l) < left)) b.child(guide(at(l)).bottom(0).border_l(1.5))
  }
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
  const text = plan ? plan.label : 'Drop on a space or task' + (escTag(v) && escTag(v) + ' to cancel')
  const box = v_flex().flex_none().mx(8).my(4).px(8).py(5).rounded(6).bg(v.t.surface).border_1()
    .border_color(plan?.run ? v.t.accent : v.t.border).text_size(11)
    .child(div().truncate().text_color(plan && !plan.run ? v.t.ansi1 : v.t.foreground).child(text))
  // Always two lines: a growing preview would shift the rows under a still pointer.
  return box.h(44).child(div().truncate().text_color(v.t.ansi3 || v.t.muted).child(plan?.warning || ' '))
}

export function row(v, r, index) {
  const t = v.t,
    i = r.i
  const inTree = v.state.page === 'Spaces' && r.kind === 'node'
  const currentPane = inTree && !i.kind && !r.alias && i.active && v.model.tabs.get(i.tab)?.active
  const selection = currentPane ? paneSelection(t, guideTint(v, r)) : null
  const b = line()
    .id('row' + index)
    .min_h(29)
    .py(3)
    .pr(5)
    .gap(5)
    .rounded(5)
    .cursor_pointer()
    .when(!selection, el => el.hover(s => s.bg(t.hover)))
    .on_mouse_down('left', (e) => press(v, r, index, e))
    .on_click((e, cx) => {
      if (recentlyDragged(v)) return
      if (i?.kind === 'space' && e.click_count === 2) return openRowMenu(v, r, index, cx)
      v.at = index
      v.handle.focus()
      v.activate(r, cx)
      cx.notify()
    })
  // Absolute decorations never shift labels or take space from badges. Keyboard
  // navigation can target a different row without moving the current pane marker.
  const style = inTree && i.kind === 'space' && v.headerStyle
  const accent = style && i.active && v.options.project_highlight !== false
  if (style) {
    b.min_h(style.height).rounded(style.radius).bg(headerFill(v, i))
    if (index) b.mt(style.gap)
    b.pl(6).gap(v.narrow ? 2 : 4)
  }
  if (selection) b.bg(selection.fill)
  if (selection || (r.containsActive && watchdeskTree(v)) || (accent && style.edge)) {
    const token = i.kind === 'space' ? projectColor(v.state, i) : guideTint(v, r)
    const bar = selection?.bar ?? sidebarInk(resolveColor(t, token) || t.accent, t.chrome, t.hover, 3)
    b.relative().child(div().absolute().left(selection ? 3 : 1).top(4).bottom(4).w(accent && style.edge || 3).rounded(2).bg(bar))
  }
  if (ownsKeys(v, index)) {
    const ring = div().absolute().inset_0().rounded(style ? style.radius : 5)
    if (inTree) ring.border_2().border_color(sidebarInk(t.muted || t.foreground, selection?.fill || t.chrome, t.hover, 3))
    else {
      b.bg(t.selected).text_color(t.accent)
      ring.border_1().border_color(t.accent)
    }
    b.relative().child(ring)
  }
  if (v.drag) dragLook(v, b, r, index)
  if (!style) treeIndent(v, b, r)
  if (r.kind === 'head') {
    b
      .font_medium()
      .text_color(color(t, r.status, r.waitKind))
      .child(v.query ? '' : r.closed ? '▸' : '▾')
      .child(label(translate(v, r.name)))
    b.child(String(r.count))
    if (r.newReplies && v.options.counts !== false) {
      const notice = r.id === 'group:detached' ? unreadCount(v, r.newReplies) : newReplyCount(v, r.newReplies)
      // The Detached badge peeks at its first unread agent. The others only count.
      const open = r.unread && (() => peek(r.unread, v.state))
      b.child(replyPill(v, r.id, notice, open)).role('button').accessibility_label(translate(v, r.name) + ' · ' + notice.hint)
    }
    return b
  }
  if (r.kind === 'detached') return detachedRow(v, b, r, index)
  if (r.branch && i?.kind) b.child(foldButton(v, r, index))
  else if (!r.branch && !r.group && !v.narrow && !i?.hidden && (!r.depth || i?.kind))
    b.child(div().w(17))
  if (r.kind === 'node') node(v, b, r, index, selection)
  if (r.kind === 'past')
    b.text_size(12)
      .text_color(t.dim)
      .role('button').accessibility_label(i.name + ' · ' + translate(v, 'Ended · No linked output'))
      .tooltip(translate(v, 'Session ended · No linked output'))
      .child(label(i.name + ' · ' + translate(v, 'No linked output')))
      .child(age(i.since))
  if (r.kind === 'node' && v.menu === i.id && v.at === index) return anchoredMenu(v, i, b)
  return b
}

export function footer(v) {
  const space = v.model.roots.find((s) => s.active)
  const bar = line().border_t(1).border_color(v.t.border).px(6).gap(4).h(40).text_size(12)
  bar.child(button(v, 'new-space', translate(v, '+ Space'), () => {
    showTasks()
    run('space.new', { machine: '', folder: home() })
  }, v.t.foreground, 'New space in your local home folder')
    .bg(v.t.hover).font_medium())
  if (space) {
    const hint = 'New task in ' + describe(space, v.model).project
    const tip = 'New task in ' + short(space.name, 28)
    bar.child(button(v, 'new-tab', translate(v, '+ Task'), () => newTab(space), v.t.foreground, tip)
      .accessibility_label(hint).bg(v.t.hover).font_medium())
    bar.child(label('in ' + space.name).text_size(11).text_color(v.t.muted).tooltip(tip).accessibility_label(hint))
  } else bar.child(div().flex_1())
  return bar.child(button(v, 'palette', '⌘', () => run('app.palette'), v.t.muted, 'Command palette'))
}

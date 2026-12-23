import { div } from 'gpui-kit'
import { h_flex, v_flex, Input } from 'gpui-base'
import { closeOverlay, theme } from 'herdr'
import { changeVisibility, linkedTab, tabLinks } from './archivedTabs.js'
import { readConversation, refresh, deleteArchive } from './conversations.js'

const line = () => h_flex().flex_none().items_center().gap(6)
const note = (v, text) => div().text_size(12).text_color(v.t.muted).whitespace_normal().child(text)
function date(stamp) {
  const ms = Date.parse(stamp)
  if (!Number.isFinite(ms)) return ''
  return new Date(ms).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}
const location = e => [e.project, e.name, e.agent.name].join('  /  ')
const identity = e => [e.machine, e.agent.cwd || e.path, e.agent.provider, e.agent.id,
  e.agent.parent && 'Helper of ' + e.agent.parent, e.agent.ended && 'Ended'].filter(Boolean).join(' · ')

function button(v, id, title, click, selected = false) {
  return div().id(id).role('button').accessibility_label(title).cursor_pointer()
    .flex_none().rounded(6).px(9).py(5).font_medium()
    .text_color(selected ? v.t.accent : v.t.foreground).bg(selected ? v.t.selected : v.t.surface)
    .hover(s => s.bg(v.t.hover)).child(title)
    .on_click((_, cx) => {
      cx.stop_propagation()
      if (v.busy && id !== 'exit') return
      click(cx)
      cx.notify()
    })
}

function browse(v, cx, scope, archive = undefined) {
  v.tab = v.saved = null
  v.archive = archive
  v.scope = scope
  if (archive) v.input.set_value('')
  refresh(v, cx)
}

function searchBar(v) {
  const scopes = line()
  for (const scope of v.archivesOnly ? ['Archived'] : ['All', 'Active', 'Archived'])
    scopes.child(button(v, scope, scope, cx => browse(v, cx, scope), v.scope === scope))
  if (v.archive) scopes.child(button(v, 'all-tabs', 'Show all tasks', cx => browse(v, cx, 'Archived')))
  return v_flex().flex_none().gap(8).child(scopes)
    .child(line().rounded(6).bg(v.t.surface).px(8).h(34)
      .child(Input.new(v.input).min_w(0).flex_1().h_full())
      .child(button(v, 'clear-history', 'Clear', cx => { v.input.set_value(''); refresh(v, cx) }))
      .child(button(v, 'search-history', 'Search', cx => refresh(v, cx), true)))
}

function outputOption(v) {
  return line()
    .child(button(v, 'output', (v.includeOutput ? '✓ ' : '') + 'Include terminal excerpts', cx => {
      v.includeOutput = !v.includeOutput
      refresh(v, cx)
    }, !!v.includeOutput))
    .child(note(v, 'Fallback only · Up to 128 retained rows per attached agent. May contain secrets.').flex_1().min_w(0))
}

function preview(v, entries) {
  const available = entries.filter(e => e.count).length
  const partial = entries.some(e => e.agent.warning)
  const status = available + ' of ' + entries.length + ' agents with text'
  const box = v_flex().flex_none().gap(6)
  if (v.saved) return box
    .child(div().font_semibold().child((partial ? 'Partial snapshot saved' : 'Snapshot saved') + ' · ' + status))
    .child(note(v, 'This copy does not update. Hiding or showing the task in Watchdesk leaves its terminals untouched.'))
    .child(line().child(button(v, 'archives', 'View archives', cx => browse(v, cx, 'Archived'))))
  box.child(note(v, 'Saving hides this task from Watchdesk Spaces. Terminals stay open. Local, unencrypted text only. No session restore.'))
  const bar = line().child(note(v, status).flex_1())
  if (available) bar.child(button(v, 'save', partial ? 'Save partial snapshot & hide task' : 'Archive & hide task',
    cx => refresh(v, cx, 0, true), true))
  else box.child(note(v, 'No messages to archive. Keep the task open if you need its contents.'))
  return box.child(bar)
}

function details(v, entry) {
  const a = entry.agent
  const ref = [entry.saved ? 'Archived ' + date(entry.saved) : 'Open task', entry.space, entry.id, a.session]
  const box = v_flex().flex_none().gap(3)
    .child(div().font_semibold().whitespace_normal().child(location(entry)))
    .child(note(v, identity(entry))).child(note(v, ref.filter(Boolean).join(' · ')))
    .child(note(v, [a.title, a.source, a.warning].filter(Boolean).join(' · ')).max_h(42).overflow_hidden())
  if (a.session) box.child(line()
    .child(button(v, 'copy-session', 'Copy session ID', cx => cx.write_to_clipboard(a.session)))
    .child(note(v, 'Read-only. Resuming requires the original session in the agent.').flex_1().min_w(0)))
  return box
}

function card(v, e, n) {
  const a = e.agent
  const status = [e.saved ? 'Archived ' + date(e.saved) : 'Open task', a.source, a.warning,
    e.count && e.count + (e.count === 1 ? ' message' : ' messages'), e.hits && e.hits + ' matched'].filter(Boolean).join(' · ')
  const box = v_flex().id('conversation-' + n).flex_none().gap(3).rounded(7).p(10)
    .bg(n === v.at ? v.t.selected : v.t.surface)
    .child(div().font_semibold().truncate().child(location(e)))
    .child(note(v, identity(e)).truncate())
    .child(note(v, status).when(!!a.warning, b => b.text_color(v.t.ansi3)))
  if (a.title) box.child(note(v, a.title).truncate())
  if (!e.count) return box
  return box.role('button').accessibility_label(location(e) + ' · ' + status).cursor_pointer()
    .hover(s => s.bg(v.t.hover)).child(div().truncate().child(e.snippet))
    .on_click((_, cx) => {
      if (v.busy) return
      v.at = n
      readConversation(v, cx, e)
    })
}

function visibilityBar(v, entry, live) {
  const title = live.hidden ? 'Unarchive task' : 'Hide task from Spaces'
  const hint = live.hidden ? 'Hidden from Spaces' : 'Open task'
  return line().mt(4)
    .child(div().flex_1().min_w(0).truncate().font_medium().child(live.title + ' · ' + hint))
    .child(button(v, 'visibility-' + live.id, title, () => {
      v.error = changeVisibility(entry, !live.hidden, live.anchors)
    }, live.hidden).accessibility_label(title + ' · ' + live.title))
}

function unlistedTabs(v, list, links, shown = new Set()) {
  // Recovery stays available even if a snapshot is missing or unreadable.
  if (v.scope !== 'Archived' || v.query || v.archive) return
  for (const live of links.values())
    if (live.hidden && !shown.has(live.key)) list.child(visibilityBar(v, live, live))
}

function conversations(v, list, entries) {
  const links = tabLinks()
  const shown = new Set()
  entries.forEach((e, n) => {
    const live = e.archive && linkedTab(e, links)
    const key = live ? live.key : e.archive
    const item = v_flex().flex_none().gap(4)
    if (key && !shown.has(key)) {
      shown.add(key)
      item.child(live ? visibilityBar(v, e, live)
        : note(v, 'Snapshot only · No matching open task. This copy cannot restore a session.'))
    }
    list.child(item.child(card(v, e, n)))
  })
  unlistedTabs(v, list, links, shown)
}

function results(v) {
  const { entries, broken, missing, total } = v.list
  const list = v_flex().id('history-results-' + v.offset).flex_1().min_h(0).overflow_y_scrollbar()
    .gap(6).track_scroll(v.historyScroll)
  if (broken) list.child(note(v, broken + ' unreadable archives skipped.'))
  if (missing) list.child(note(v, missing + ' agents with limited or unavailable history.'))
  if (!entries.length) list.child(note(v, v.query ? 'No matches in available history.' :
    v.tab ? 'No agents in this task.' : v.scope === 'Archived' ? 'No archived conversations.' : 'No conversations available.'))
  conversations(v, list, entries)
  const box = v_flex().flex_1().min_h(0).gap(8)
  if (v.tab) box.child(preview(v, entries))
  box.child(list)
  if (total > 30) box.child(line()
    .when(v.offset > 0, b => b.child(button(v, 'prev', 'Previous', cx => refresh(v, cx, v.offset - 30))))
    .child(note(v, (v.offset + 1) + '–' + (v.offset + entries.length) + ' of ' + total))
    .when(v.offset + entries.length < total, b => b.child(button(v, 'next', 'Next', cx => refresh(v, cx, v.offset + 30)))))
  return box
}

function back(v) {
  v.page = v.error = v.confirmDelete = null
  v.handle.focus()
}

function navigation(v) {
  const { start, length, nextHit, prevHit, entry } = v.page
  const bar = line().child(button(v, 'back', 'Back', () => back(v)))
  const go = (name, index) => bar.child(button(v, name, name, cx => readConversation(v, cx, entry, index)))
  if (start) go('Earlier', Math.max(0, start - 12))
  if (start + 12 < length) go('Later', start + 12)
  if (prevHit != null) go('Previous match', prevHit)
  if (nextHit != null) go('Next match', nextHit)
  if (entry.archive && !v.tab && !v.archive)
    bar.child(button(v, 'whole-tab', 'Whole task', cx => browse(v, cx, 'Archived', entry.archive)))
  return bar
}

function deletion(v, entry) {
  if (v.confirmDelete !== entry.archive)
    return button(v, 'delete-snapshot', 'Delete snapshot…', () => { v.confirmDelete = entry.archive })
  return v_flex().flex_none().gap(4)
    .child(note(v, 'Permanently delete this entire task snapshot, including all agents? Live tasks and original transcripts are unaffected.'))
    .child(line().child(button(v, 'cancel-delete', 'Cancel', () => { v.confirmDelete = null }))
      .child(button(v, 'confirm-delete', 'Delete permanently', cx => deleteArchive(v, cx, entry))))
}

function reader(v) {
  const { entry, messages, start } = v.page
  const body = v_flex().id('messages-' + start).flex_1().min_h(0).overflow_y_scrollbar().gap(12)
  for (const message of messages) {
    const from = { user: 'You', assistant: entry.agent.name, terminal: 'Terminal excerpt' }[message.role]
    const title = [from, date(message.time), message.continued && 'Continued'].filter(Boolean).join(' · ')
    // Plain text only. Historical Markdown must not load remote content or execute links.
    body.child(v_flex().flex_none().gap(5).rounded(6).bg(v.t.surface).p(10)
      .child(div().font_semibold().text_color(v.t.accent).child(title))
      .child(div().whitespace_normal().child(message.text)))
  }
  const box = v_flex().flex_1().min_h(0).gap(10).child(navigation(v)).child(details(v, entry))
  if (entry.archive) box.child(deletion(v, entry))
  return box.child(body)
}

function key(v, e, cx, close) {
  if (e.key === 'escape') {
    if (v.page && !v.busy) back(v)
    else close()
  } else if (v.busy || v.editing || v.page) return
  else if (e.key === '/' && !v.tab) v.input.focus()
  else if (e.key === 'enter' && v.list?.entries[v.at]) readConversation(v, cx, v.list.entries[v.at])
  else if (['up', 'down'].includes(e.key) && v.list?.entries.length) {
    v.at = Math.max(0, Math.min(v.list.entries.length - 1, v.at + (e.key === 'up' ? -1 : 1)))
    v.historyScroll.scroll_to_item(v.at)
  } else return
  cx.stop_propagation()
  cx.notify()
}

// Escape closes only while this window has the keyboard, and goes back first from a transcript.
const closeLabel = v => (v.handle.is_focused() || v.editing) && !(v.page && !v.busy) ? 'Close · Esc' : 'Close'

export function historyDialog(v, overlay) {
  v.t = theme()
  const close = () => closeOverlay(overlay)
  const title = v.tab ? 'Archive task' : v.archive ? 'Archived task' : 'Conversation history'
  const box = v_flex().id('library').size_full().track_focus(v.handle).bg(v.t.popover).p(16).gap(10)
    .text_size(13).text_color(v.t.foreground).on_key_down((e, cx) => key(v, e, cx, close))
    .child(line().child(div().flex_1().font_semibold().text_size(15).child(title))
      .when(!v.saved && !v.page, b => b.child(button(v, 'refresh', 'Refresh', cx => refresh(v, cx))))
      .child(button(v, 'exit', closeLabel(v), close)))
  if (v.archivesOnly) box.child(note(v, 'Local conversation access is off. Enable it in Settings → Look for live history.'))
  if (!v.page && !v.tab) box.child(searchBar(v))
  if (!v.page && !v.saved && v.scope !== 'Archived') box.child(outputOption(v))
  if (v.error) box.child(note(v, v.error).text_color(v.t.ansi1))
  if (!v.busy && v.error && !v.list)
    unlistedTabs(v, box, tabLinks())
  if (v.busy) return box.child(note(v, 'Accessing local history…'))
  if (v.page) return box.child(reader(v))
  return v.list ? box.child(results(v)) : box
}

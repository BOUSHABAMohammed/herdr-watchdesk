import { showTasks } from './reviewStack.js'
import { openIdeas } from './ideas.js'
import { openIdleReview } from './idleReview.js'
import { keepHelper } from './keep.js'
import { extraActions } from './tools.js'
import { projectKey } from './supervision.js'
import { translate } from './strings.js'
import { notify, run, panes, spaces, terminalRows, terminals } from 'herdr'
import { hideTip, showDetails, tipKey } from './tips.js'
import { splitFromRow } from './split.js'
import { closeKind, requestClose, requestSpaceClose } from './closing.js'
import { reattach, requestTerminate, togglePin } from './detached.js'
import { hasOlderUnread, scrollLines } from './history.js'
import { offerEndedReview, offerReview } from './reader.js'
import { openHistory } from './conversations.js'
import { chooseAgent } from './discussion.js'
import { isPinned, isCurrentProject } from './projects.js'
import { cancelDrag, orderedProjects, reorderable } from './drag.js'
import { openDialog } from './dialog.js'
import { openColorPicker, openMovePicker, openPicker } from './picker.js'
import { dimensions } from './projectHeaders.js'
import { neighbourProject, neighbourTab, reorderProjects, reorderTab, canReorderProjects, canReorderTabs, tabProblem } from './transfer.js'

function jump(item, result) {
  // Output and wheel movement can change these numbers without a Watchdesk render.
  const pane = panes().find((p) => p.pane === item.pane && p.terminal === item.id)
  if (!pane?.focused) return
  const lines = scrollLines(item.id, result, pane.scroll, terminalRows)
  if (lines === undefined) return offerReview(item, result)
  if (lines) run('terminal.scroll', { terminal: item.id, lines })
}

// Is the terminal the sidebar showed still in the same place? Read live: Herdr can change before a redraw.
export function occupies({ id, pane, tab, raw }, created = raw?.created_ms) {
  const terminal = terminals().find(t => t.address === id)
  if (terminal?.created_ms !== created) return false
  if (pane) return panes().some(p => p.pane === pane && p.terminal === id && p.tab === tab)
  return !!terminal && !panes().some(p => p.terminal === id)
}

export function openItem(i, result, cx) {
  if (result?.olderUnread) return
  if (i.kind) {
    showTasks()
    return run(i.kind + '.select', { id: i.targetId ?? i.id })
  }
  if (i.ended) return offerEndedReview(i, result)
  if (!i.pane) {
    run('terminal.peek', { terminal: i.id })
    if (result) offerReview(i, result)
    return
  }
  showTasks()
  run('pane.focus', { pane: i.pane })
  if (!result) return
  if (!result.end) return offerReview(i, result)
  // pane.focus is queued. Let the view attach before reading its live scroll.
  return cx.timer.after(40, () => jump(i, result))
}

export const pages = ['Spaces', 'Agents', 'Inbox', 'Teams', 'Hidden Spaces']

export function visibilityAction(view, item) {
  if (item.hidden) return ['Restore to Spaces', () => {
    const state = view.state
    state.hiddenSpaces = state.hiddenSpaces.filter((id) => id !== item.id)
    if (state.concentrate && state.concentrate !== projectKey(item)) state.concentrate = null
  }]
  return ['Hide from Spaces', () => hideProject(view, item)]
}

function hideProject(view, item) {
  if (departed(view, item)) return
  const hidden = view.state.hiddenSpaces
  for (const id of item.spaceIds ?? [item.id]) {
    if (!hidden.includes(id)) hidden.push(id)
  }
}

export function newTab(space) {
  const id = space.targetId ?? space.id
  if (!id || space.hidden || (space.spaceIds && !space.spaceIds.includes(id))) return
  showTasks()
  run('tab.new', { space: id })
}

export function newTabFromRow(view, row, index) {
  const space = row.i
  if (view.state.page !== 'Spaces' || space.kind !== 'space' || space.hidden) return
  const current = view.list[index]
  if (!current?.i || menuKey(current) !== menuKey(row)) return
  if (!isCurrentProject(space, spaces(), panes(), view.state, view.options)) return
  hideTip(view)
  view.at = index
  selectAction(view, () => newTab(space))
}

export function closeFromRow(view, row, index) {
  if (view.list[index] !== row || row.kind !== 'node') return
  const agents = view.state.page === 'Agents'
  if (view.state.page !== 'Spaces' && !(agents && (row.idleGuard || row.closable))) return
  view.at = index
  requestClose(view, row.i, row.idleGuard, agents)
}

export function closeSpaceFromRow(view, space) {
  const id = space.targetId ?? space.id
  if (!id || !spaces().some(s => s.id === id)) return
  if (departed(view, space)) return
  requestSpaceClose(view, id)
}

// A group acts on all its members or on its active one: not once they changed since it was drawn.
export const departed = (view, space) =>
  !!space.spaceIds && !isCurrentProject(space, spaces(), panes(), view.state, view.options)

const renameItem = (view, i) => {
  if (!departed(view, i)) run(i.kind + '.rename', { id: i.targetId ?? i.id })
}

// A grouped space can change members before the sidebar redraws. Never act on a departed one.
export const whileCurrent = (view, space, act) => () => {
  if (isCurrentProject(space, spaces(), panes(), view.state, view.options)) act()
}

export function menuActions(view, i) {
  const id = i.targetId ?? i.id
  const details = ['Show details', () => showDetails(view, view.menuKey)]
  const closeSpace = ['Close space…', () => closeSpaceFromRow(view, i)]
  if (i.hidden) return [visibilityAction(view, i), closeSpace, ['Color…', () => openColorPicker(view, i)], ['Rename', () => run('space.rename', { id: i.id })], details]
  const list = [[isPinned(i, view.state) ? 'Unpin' : 'Pin', () => view.pin(i)]]
  if (i.kind) list.push(['Rename', () => renameItem(view, i)])
  if (i.kind === 'space') {
    list.unshift(['New discussion…', whileCurrent(view, i, () => chooseAgent(id, view.options?.language))],
      ['New task', whileCurrent(view, i, () => newTab(i))])
    list.push(['Color…', () => openColorPicker(view, i)])
    if (view.state.page === 'Spaces' && !view.query) list.push([foldLabel(view, i), () => toggleTabFolds(view, [i])])
    list.push(closeSpace, visibilityAction(view, i))
  }
  if (movableRow(view, i)) list.push(['Move to…', () => openMovePicker(view, i)])
  if (i.kind === 'tab' && view.temporaryTab !== i.id) {
    if (view.options?.conversations === true) list.push(['Archive task…', () => openHistory(i.id, view)])
    list.push(['Close task', () => requestClose(view, i)])
  }
  if (i.ended && i.status === 'failed')
    list.push([
      'Dismiss failure',
      () => {
        view.state.records[id].dismissed = true
      },
    ])
  if (i.pane) list.push(['Rename pane', () => run('pane.rename', { pane: i.pane })])
  if (view.temporaryTab !== i.tab && closeKind(i) === 'pane' && view.state.page === 'Spaces')
    list.push(['Close pane', () => requestClose(view, i)])
  if (!i.kind && !i.pane && !i.ended)
    list.push(['Keep in pane', () => keepHelper(i)])
  list.splice(i.kind === 'space' ? 2 : list.length, 0, ...extraActions(view, i))
  const row = view.list?.[view.at]
  if (row?.i === i && row.task && view.temporaryTab !== row.task.id) {
    const task = row.task
    const current = fn => () => {
      if (view.list[view.at] === row && occupies(i) && panes().filter(p => p.tab === task.id).length === 1) fn()
    }
    // X and the single Close action keep the pane's guarded last-pane flow.
    list[0][0] = isPinned(i, view.state) ? 'Unpin pane' : 'Pin pane'
    const taskActions = [
      ['Rename task', current(() => renameItem(view, task))],
      ['Split right', current(() => splitFromRow(view, row, view.at))],
      ['Split down', current(() => splitFromRow(view, row, view.at, 'down'))],
      [isPinned(task, view.state) ? 'Unpin task' : 'Pin task', current(() => view.pin(task))],
      ...(!tabProblem(task.id) ? [['Move task to…', current(() => openMovePicker(view, task))]] : []),
      ...extraActions(view, task).map(([title, fn]) => [title, current(fn)]),
    ]
    if (view.options?.conversations === true) taskActions.push(['Archive task…', current(() => openHistory(task.id, view))])
    list.unshift(...taskActions)
  }
  list.push(details)
  return list
}

export function openSettings(view) {
  const actions = settingsActions(view)
  openPicker(view, { title: translate(view, 'Watchdesk settings'),
    choices: actions.map(([title, run]) => ({ id: title, label: translate(view, title), run })) })
}

// Include detached and hidden agents too. The selection acknowledges only
// the specific older warning shown here, never the latest or a future turn.
function olderReplies(view) {
  const choices = [{ id: 'keep', label: translate(view, 'Keep all warnings'), run() {} }]
  const live = new Map(terminals().map(t => [t.address, t]))
  for (const [id, record] of Object.entries(view.state.records)) {
    if (!hasOlderUnread(record)) continue
    const { results, tab } = record
    const stamp = t => JSON.stringify([!!t, t?.created_ms, t?.turn, t?.state])
    const identity = stamp(live.get(id))
    const item = view.model?.items.get(id)
    const name = [item?.crumb, item?.role || record.name, id].filter(Boolean).join(' · ')
    choices.push({ id: 'older-' + choices.length, label: name,
      hint: translate(view, 'Clear older warning only. Latest reply unchanged.'), warn: true,
      run: () => {
        if (view.state.records[id] !== record || record.results !== results || record.tab !== tab ||
            stamp(terminals().find(t => t.address === id)) !== identity)
          return notify({ title: translate(view, 'Agent changed. Reopen older replies.'), level: 'warning' })
        record.results = [results[0]]
        view.flush()
      } })
  }
  openPicker(view, { title: translate(view, 'Acknowledge older replies'), choices })
}

export function showAllHidden(view) {
  view.state.hiddenSpaces = []
  view.state.concentrate = null
  view.change('Spaces')
}

export function settingsActions(view) {
  return [
    ['Watchdesk options in Look…', () => run('app.settings', { section: 'look' })],
    ['Custom project headers…', () => openDialog(view, 'dimensions', { value: view.state.headerDimensions }, data => {
      if (data.choose) view.state.headerDimensions = dimensions(data.choose)
    })],
    ...(view.state.hiddenSpaces.length ? [['Show all hidden spaces', () => showAllHidden(view)]] : []),
    ['Reset Watchdesk width to 300 px', () => run('layout.resize', { id: 'sidebar', px: 300 })],
    ['Reset Watchdesk pins and folds', () => Object.assign(view.state, { pins: {}, folds: {}, last: null })],
    ['Review idle agents…', () => openIdleReview(view)],
    ...(Object.values(view.state.records || {}).some(hasOlderUnread)
      ? [['Acknowledge older replies…', () => olderReplies(view)]] : []),
    ['Ideas · Launch prompt…', () => openIdeas(view, null, 'template')],
    ['Keyboard shortcuts', () => openDialog(view, 'shortcuts', {})],
    ['Hidden Spaces', () => view.change('Hidden Spaces')],
    ['Conversation history', () => openHistory(undefined, view)],
    ['Reveal active task', () => view.command('reveal')],
    ...(view.state.page === 'Spaces' && !view.query ? [['Fold or unfold all spaces', () => toggleTabFolds(view, visibleProjects(view))]] : []),
    ['Switch to Herdr (default)', () => run('layout.switch', { name: 'main' })],
  ]
}

// Shortcut hints shown beside row menu actions.
const actionKeys = {
  Rename: 'R', 'Rename pane': 'R', 'Move to…': 'M', 'Fold space': 'Z', 'Unfold space and tasks': 'Z',
  'New task': 'T', 'Split right': 'V', 'Close task': 'X', 'Close pane': 'X',
}
const everywhere = { Pin: 'P', Unpin: 'P', 'Show details': 'I' }

// The key that does this action from the current page, as keydown handles it.
export function actionKey(view, title) {
  if (title === 'Pin task' || title === 'Unpin task') return 'P'
  if (everywhere[title]) return everywhere[title]
  if (view.state.page === 'Spaces') return actionKeys[title]
  if (view.state.page === 'Hidden Spaces' && title === 'Rename') return 'R'
}

function visibleProjects(view) {
  return view.list.filter((r) => r.kind === 'node' && r.i?.kind === 'space' && !r.i.hidden).map((r) => r.i)
}

function movableRow(view, i) {
  return view.state.page === 'Spaces' && !i.hidden && (i.kind === 'tab' || (!i.kind && !!i.pane && !i.ended))
}

// Fully open: the space header and every tab branch it shows are unfolded.
// Decided from the rendered tree, so children it hides never count.
export function spaceExpanded(view, project) {
  const head = view.list.find((r) => r.kind === 'node' && r.i === project)
  if (!head || head.closed) return false
  const ids = new Set(project.children.map((t) => t.id))
  return !view.list.some((r) => r.kind === 'node' && r.i?.kind === 'tab' && ids.has(r.i.id) && r.branch && r.closed)
}

export const foldLabel = (view, project) => spaceExpanded(view, project) ? 'Fold space' : 'Unfold space and tasks'

// One space: fold it when fully open, else open it and all its tabs.
// Several (Shift+Z): fold them all when any is fully open, else open everything.
export function toggleTabFolds(view, projects) {
  if (view.query) return // Search shows everything open: folding would only change hidden rows.
  const fold = projects.length === 1 ? spaceExpanded(view, projects[0]) : projects.some((p) => spaceExpanded(view, p))
  for (const p of projects) view.state.folds[p.id] = fold
  for (const tab of projects.flatMap((p) => p.children)) view.state.folds[tab.id] = fold
}

function renameRow(view, row) {
  const i = row.i
  if (row.kind !== 'node' || row.result) return false
  if (view.state.page === 'Hidden Spaces') {
    if (i.kind !== 'space') return false
    run('space.rename', { id: i.id })
    return true
  }
  if (view.state.page !== 'Spaces' || i.hidden) return false
  if (i.kind) renameItem(view, i)
  else if (i.pane && !i.ended) run('pane.rename', { pane: i.pane })
  else return false
  return true
}

// The space header a row is displayed under (aliases and History headings included).
function containingProject(view, index) {
  for (let n = index; n >= 0; n--) {
    const r = view.list[n]
    if (r?.kind === 'node' && r.i?.kind === 'space' && !r.depth) return r.i.hidden ? null : r.i
  }
}

// Alt+Up / Alt+Down: one step within the pin group, never wrapping.
function reorderKey(view, row, step) {
  const i = row.task || row.i
  if (!reorderable(view) || row.kind !== 'node' || row.alias || i.hidden) return
  if (i.kind === 'space') {
    const list = orderedProjects(view)
    const next = neighbourProject(list, i, step)
    if (next && !departed(view, i) && !departed(view, next) && canReorderProjects(view.state, i, next)) reorderProjects(view.state, i, next, step > 0, list)
    view.target = i.id
  } else if (i.kind === 'tab') {
    const next = neighbourTab(containingProject(view, view.at), view.state, i, step)
    if (next && canReorderTabs(view.state, i, next)) reorderTab(view.state, i, next, step > 0)
    view.target = i.id
  }
}

// A single terminal can appear in two agent groups or under a second tab.
export function menuKey(row) {
  const i = row.i
  return JSON.stringify([row.id, i.hidden, row.group, !!row.alias, i.tab, i.pane, i.targetId, i.spaceIds, row.task?.id])
}

export function showMenu(view, row, index, keyboard = false) {
  hideTip(view)
  view.menu = row.id
  view.menuKey = menuKey(row)
  view.at = index
  view.choice = keyboard ? menuActions(view, row.i)[0][0] : null
  view.menuScroll.scroll_to_item(0)
  if (row.i.kind === 'space') view.target = row.id
  view.handle.focus()
}

export function selectAction(view, action) {
  view.menu = null
  view.choice = null
  action()
}

function menuKeydown(view, row, e) {
  const key = e.key
  if (key === 'enter' && e.is_held) return
  const choices = menuActions(view, row.i)
  // The menu prints these letters, so they work while it is open.
  const letter = plainKey(e) && !e.modifiers?.shift && !e.is_held &&
    choices.find(([title]) => actionKey(view, title) === key.toUpperCase())
  if (letter) return selectAction(view, letter[1])
  // Match by label so a newly arrived reply cannot shift Enter onto another action.
  const at = choices.findIndex(([name]) => name === view.choice)
  const n = choices.length
  if (key === 'enter' && at >= 0) selectAction(view, choices[at][1])
  else if (key === 'down' || key === 'up') {
    const next = key === 'down' ? (at + 1) % n : at <= 0 ? n - 1 : at - 1
    view.choice = choices[next][0]
    view.menuScroll.scroll_to_item(next + 1) // Child zero is the heading.
  }
}

function plainKey(e) {
  return !e.modifiers?.platform && !e.modifiers?.control && !e.modifiers?.alt
}

export function keydown(view, e, cx) {
  const k = e.key,
    row = view.list[view.at],
    i = row?.i
  if (view.drag && k === 'escape') {
    cancelDrag(view, cx)
    cx.stop_propagation()
    return
  }
  const info = row?.kind === 'node' && plainKey(e)
  // A repeat of I must not dismiss the details it just opened.
  if (k === 'i' && e.is_held && info && !view.searching && !view.menu) return cx.stop_propagation()
  if (!view.searching && !view.menu && tipKey(view, k, info && !e.is_held && menuKey(row))) {
    cx.stop_propagation()
    cx.notify()
    return
  }
  if (k === 'escape') {
    if (view.menu) view.menu = null
    else if (view.query || view.searching) view.clear()
    else run('pane.go', { direction: 'right' })
  } else if (view.menu) menuKeydown(view, row, e)
  else if (view.searching) return
  else if ((k === '[' || k === ']') && plainKey(e)) {
    const next = pages.indexOf(view.state.page) + (k === ']' ? 1 : -1)
    view.change(pages[(next + pages.length) % pages.length])
  } else if (k === 'h' && plainKey(e)) openHistory(undefined, view)
  else if (k === 'b' && plainKey(e)) {
    const space = i?.kind === 'space' ? i : i?.space || view.model.tabs.get(i?.tab)?.space
    if (!e.is_held) openIdeas(view, space, 'edit')
  } else if (k === 'n' && plainKey(e)) view.nextRequest()
  else if (k === '?' || k === '/' && e.modifiers?.shift) openDialog(view, 'shortcuts', {})
  else if (k === '/') view.input.focus()
  else if ((k === 'down' || k === 'up') && e.modifiers?.alt && !e.modifiers?.platform && !e.modifiers?.control) {
    if (row && !e.is_held) reorderKey(view, row, k === 'down' ? 1 : -1)
  }
  else if (k === 'down' || k === 'up') view.move(view.at + (k === 'down' ? 1 : -1))
  else if (k === 'z' && plainKey(e) && e.modifiers?.shift && view.state.page === 'Spaces') {
    if (!e.is_held) toggleTabFolds(view, visibleProjects(view))
  }
  else if (!row) return
  else if (k === 'f10' && e.modifiers.shift && row.kind === 'node') showMenu(view, row, view.at, true)
  else if (row.kind === 'detached' && ['k', 'x', 'p'].includes(k) && plainKey(e) && !e.modifiers?.shift) {
    if (!e.is_held) detachedKey(view, row.i, k)
  }
  else if (k === 'v' && info && !e.modifiers?.shift && view.state.page === 'Spaces' && (row.task || i.kind === 'tab')) {
    if (!e.is_held) splitFromRow(view, row, view.at)
  } else if (k === 'x' && info && !e.modifiers?.shift && (view.state.page === 'Spaces' || row.idleGuard || row.closable) && closeKind(i)) {
    if (!e.is_held) closeFromRow(view, row, view.at)
  } else if (k === 't' && info && !e.modifiers?.shift && i.kind === 'space' && !i.hidden) {
    if (!e.is_held) newTabFromRow(view, row, view.at)
  } else if (k === 'enter') {
    // A held Enter that just closed a menu or picker must not open the row.
    if (!e.is_held) view.activate(row, cx)
  }
  else if (k === 'p' && info && !e.modifiers?.shift && !i.hidden) {
    if (!e.is_held) view.pin(row.task || i)
  }
  else if (k === 'z' && plainKey(e) && view.state.page === 'Spaces') {
    const project = !e.is_held && containingProject(view, view.at)
    if (project) toggleTabFolds(view, [project])
  } else if (k === 'm' && info && !e.modifiers?.shift && movableRow(view, i)) {
    if (!e.is_held) openMovePicker(view, i)
  } else if (k === 'r' && plainKey(e) && !e.modifiers?.shift && ['Spaces', 'Hidden Spaces'].includes(view.state.page)) {
    if (!e.is_held) renameRow(view, row)
  } else if (['space', 'left', 'right'].includes(k)) branchKey(view, row, k)
  else return
  cx.stop_propagation()
  cx.notify()
}

function detachedKey(view, d, k) {
  if (k === 'k') reattach(d, view.state)
  else if (k === 'x') requestTerminate(view, d)
  else togglePin(d, view.state)
}

function branchKey(view, row, k) {
  if (row.branch || row.kind === 'head') {
    if (!view.query && (k === 'space' || row.closed === (k === 'right'))) return view.toggle(row)
    if (k === 'right') return view.move(view.at + 1)
  }
  if (k === 'left') {
    for (let n = view.at - 1; n >= 0; n--) {
      if (view.list[n].depth < row.depth) return view.move(n)
    }
  }
}

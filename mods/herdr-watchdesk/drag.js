import { notify } from 'herdr'
import { departed } from './actions.js'
import { memberIds } from './colors.js'
import { tabLabel } from './model.js'
import { visibleProjects } from './projects.js'
import { spawnTransfer } from './picker.js'
import {
  canReorderProjects, canReorderTabs, moveWarning, paneProblem, reorderProjects, reorderTab, snapshotPanes, tabProblem,
} from './transfer.js'

const THRESHOLD = 6

export function projectOf(v, spaceId) {
  return visibleProjects(v.model.roots, v.state, v.options).find((p) => memberIds(p).includes(spaceId))
}

// Space headers exactly as the tree shows them.
export function orderedProjects(v) {
  return v.list.filter((r) => r.kind === 'node' && r.i?.kind === 'space' && !r.i.hidden).map((r) => r.i)
}

// Reordering needs the whole, unfiltered tree.
export const reorderable = (v) => v.state.page === 'Spaces' && !v.query && !v.state.concentrate

export function draggable(v, r) {
  if (v.state.page !== 'Spaces' || v.query || r.kind !== 'node' || r.alias) return false
  const i = r.i
  if (i.hidden) return false
  return i.kind === 'space' || i.kind === 'tab' || (!!i.pane && !i.ended)
}

export function press(v, r, index, e) {
  v.dragEnded = 0 // A new press is a new click.
  if (!draggable(v, r)) return
  v.press = { index, row: r, x: e.position.x, y: e.position.y }
}

const inside = (b, p) => p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height

// The element's box in window coordinates, derived from the event itself.
function box(e) {
  const x = e.position.x - e.local_position.x, y = e.position.y - e.local_position.y
  return { x, y, width: e.bounds.width, height: e.bounds.height }
}

// Window moves on the tree: start a drag past the threshold, cancel when the button is gone.
export function trackDrag(v, e, cx) {
  if (!v.press && !v.drag) return
  if (e.pressed_button !== 'left') return cancelDrag(v, cx)
  if (!v.drag) {
    const p = v.press
    if (Math.hypot(e.position.x - p.x, e.position.y - p.y) < THRESHOLD) return
    v.drag = { source: p.row, index: p.index, expect: sourceSnapshot(v, p.row.task || p.row.i) }
    v.press = null
    v.menu = null
    v.handle.focus()
    cx.notify()
  }
  v.drag.tree = box(e)
  const over = inside(v.drag.tree, e.position)
  // Blank space, the header or the footer: nothing is armed.
  const stale = v.drop && (!over || !inside(v.drop.bounds, e.position))
  if (v.drag.inside !== over || stale) {
    v.drag.inside = over
    if (stale) v.drop = null
    cx.notify()
  }
}

// Each row reports when the pointer is over it during a drag.
export function hoverDrop(v, index, e, cx) {
  if (!v.drag?.inside) return
  const rect = box(e)
  if (!inside(rect, e.position)) return
  const after = e.position.y > rect.y + rect.height / 2
  const r = v.list[index]
  if (v.drop?.index === index && v.drop.after === after) return
  v.drop = { index, after, id: r?.id, kind: r?.i?.kind, bounds: rect }
  cx.notify()
}

export function cancelDrag(v, cx = undefined) {
  const active = !!v.drag
  v.press = null
  v.drag = null
  v.drop = null
  if (active) {
    v.dragEnded = Date.now()
    cx?.notify()
  }
  return active
}

// The row under the pointer at release, if it is still the one that was armed.
function armedRow(v, e) {
  const d = v.drop
  if (!d || !v.drag?.tree || !inside(v.drag.tree, e.position) || !inside(d.bounds, e.position)) return
  const r = v.list[d.index]
  if (r?.id === d.id && r.i?.kind === d.kind) return r
}

export function endDrag(v, e, cx) {
  const target = v.drag && armedRow(v, e)
  const source = v.drag?.source
  const plan = target && dropPlan(v, source, target, v.drop.after)
  cancelDrag(v, cx)
  if (!plan || departed(v, source.i) || departed(v, target.i)) return
  if (plan.run) plan.run(cx)
  else if (plan.label) notify({ title: 'Cannot drop here', body: plan.label, level: 'warning' })
}

export const recentlyDragged = (v) => !!v.drag || Date.now() - (v.dragEnded || 0) < 300

// What dropping `source` on `target` does: { label, warning?, kind, run? }.
// Only space headers and tab rows are targets. Without `run` the drop is refused.
export function dropPlan(v, source, target, after) {
  if (!target || target.kind !== 'node' || !target.i || target.i.hidden || target.alias) return null
  // A compact task is still a sibling for reordering and a drop target for splits.
  const s = source.task || source.i, t = target.task || target.i
  if (t.kind !== 'space' && t.kind !== 'tab') return null
  if (target === source || (t.id === s.id && t.kind === s.kind)) return null
  if (s.kind === 'space') return t.kind === 'space' ? spaceDrop(v, s, t, after) : null
  if (s.kind === 'tab') return tabDrop(v, s, t, after)
  return paneDrop(v, s, t)
}

function spaceDrop(v, s, t, after) {
  if (!reorderable(v)) return { label: 'Clear the filter to reorder spaces', kind: 'refused' }
  if (!canReorderProjects(v.state, s, t)) return { label: 'Spaces reorder within their pin group and machine', kind: 'refused' }
  return {
    label: 'Move ' + s.name + (after ? ' after ' : ' before ') + t.name, kind: after ? 'after' : 'before',
    run: () => {
      if (reorderProjects(v.state, s, t, after, orderedProjects(v))) v.target = s.id
    },
  }
}

function tabDrop(v, s, t, after) {
  const expect = v.drag?.expect ?? sourceSnapshot(v, s)
  const toSpace = (space) => {
    const why = tabProblem(s.id)
    if (why) return { label: why, kind: 'refused' }
    return {
      label: 'Move ' + tabLabel(s) + ' to a new task in ' + space.name, kind: 'into',
      warning: moveWarning('tab', s.id, false),
      run: (cx) => spawnTransfer(v, cx, { destSpace: space.id, wholeTab: s.id, focus: 'tab', expect }),
    }
  }
  if (t.kind === 'space') {
    const destId = t.targetId ?? t.id
    if (destId === s.space.id) return null
    const space = v.model.roots.find((r) => r.id === destId)
    return space?.machine ? { label: 'Only spaces on this computer', kind: 'refused' } : space && toSpace(space)
  }
  if (t.space.id === s.space.id) {
    if (!reorderable(v)) return { label: 'Clear the filter to reorder tasks', kind: 'refused' }
    if (!canReorderTabs(v.state, s, t)) return { label: 'Tasks reorder within their pin group', kind: 'refused' }
    return {
      label: 'Move ' + tabLabel(s) + (after ? ' after ' : ' before ') + tabLabel(t), kind: after ? 'after' : 'before',
      run: () => {
        if (reorderTab(v.state, s, t, after)) v.target = s.id
      },
    }
  }
  if (t.space.machine) return { label: 'Only spaces on this computer', kind: 'refused' }
  return toSpace(t.space)
}

// What was grabbed, as the tree showed it when the drag began.
function sourceSnapshot(v, i) {
  if (i.kind === 'tab') return snapshotPanes(v.model.tabs.get(i.id)?.members ?? [])
  if (!i.kind) return snapshotPanes([{ pane: i.pane, terminal: i.id, tab: i.tab }])
}

function paneDrop(v, s, t) {
  const expect = v.drag?.expect ?? sourceSnapshot(v, s)
  const why = paneProblem(s)
  const from = v.model.tabs.get(s.tab)
  if (!from) return null
  if (t.kind === 'space') {
    const destId = t.targetId ?? t.id
    if (destId === from.space.id) return null
    const space = v.model.roots.find((r) => r.id === destId)
    if (!space) return null
    if (why || space.machine) return { label: why || 'Only spaces on this computer', kind: 'refused' }
    return {
      label: 'Move ' + s.name + ' to a new task in ' + space.name, kind: 'into',
      warning: moveWarning('pane', s.tab, false),
      run: (cx) => spawnTransfer(v, cx, { addresses: [s.id], destSpace: space.id, expect }),
    }
  }
  if (t.space.id === from.space.id) return null
  if (why || t.space.machine) return { label: why || 'Only spaces on this computer', kind: 'refused' }
  return {
    label: 'Split ' + s.name + ' into ' + tabLabel(t) + ' · ' + t.space.name, kind: 'split',
    warning: moveWarning('pane', s.tab, true),
    run: (cx) => spawnTransfer(v, cx, { addresses: [s.id], destSpace: t.space.id, destTab: t.id, expect }),
  }
}

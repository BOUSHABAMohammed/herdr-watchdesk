import { missions, teamRows, compactMember } from './missions.js'
import { priority, snoozed, matchesFilter, projectKey } from './supervision.js'
import { commonWaitKind, groups, statusLabel, tabLabel, totals } from './model.js'
import { describe } from './presentation.js'
import { individualSpaces, isPinned, visibleProjects } from './projects.js'

export function reveal(model, state, options) {
  const active = [...model.tabs.values()].find((t) => t.active)
  if (!active || model.archived?.has(active.id) || state.hiddenSpaces?.includes(active.space.id)) return
  const item = [...model.items.values()].find((i) => i.tab === active.id && i.active)
  const project = visibleProjects(model.roots, state, options).find((s) => s.active)
  if (!project || state.concentrate && projectKey(project) !== state.concentrate) return
  const key = [project.id, active.id, item?.id].join('/')
  if (state.last === key) return
  state.last = key
  const seen = new Set()
  let p = model.items.get(item?.parent)
  while (p && p.tab === active.id && !seen.has(p.id)) {
    state.folds[p.id] = false
    seen.add(p.id)
    p = model.items.get(p.parent)
  }
  state.folds[active.id] = state.folds[project.id] = false
  return item?.id || active.id
}

// Hidden Spaces manages native spaces individually, even when the visible tree
// combines several of them into one project. Keep offline IDs in saved state.
function hiddenRows(roots, state, query) {
  if (!state.hiddenSpaces.length) return []
  const spaces = individualSpaces(roots, state.hiddenSpaces, true)
  const needle = query.toLowerCase()
  const out = []
  for (const space of spaces) {
    const tab = needle ? space.children.find(t => tabLabel(t)?.toLowerCase().includes(needle)) : space.children[0]
    if (needle && !tab && ![space.name, space.location?.path, space.machine].some(s => s?.toLowerCase().includes(needle))) continue
    out.push({ kind: 'node', id: space.id, i: space, depth: 0, previewTab: tab })
  }
  return out
}

// A live done turn is not an ended session. Keep real panes and actionable failures.
function hiddenSession(i, options) {
  return !options.show_ended && i.ended && !i.pane && !i.newReply && i.status !== 'failed'
}

export function visibleItem(i, options) {
  if (hiddenSession(i, options)) return false
  return i.kind || i.newReply || (i.ended && i.results.length) || i.status === 'blocked' || i.status === 'failed' ||
    (i.agent ? i.pane || options.helpers : options.shells)
}

// Pin the tab preview's native pane at render time, including on folded tabs.
// Watchdesk uses the focused pane within this tab, or its first pane when none is focused.
function splitSource(tab, model) {
  const p = tab.preview
  if (!p || p.tab !== tab.id) return
  const created = model.items.get(p.terminal)?.raw?.created_ms
  return { pane: p.pane, terminal: p.terminal, mod: p.mod, created }
}

export function rows(model, state, options, query, temporaryTab = undefined) {
  if (state.page === 'Hidden Spaces') return hiddenRows(model.roots, state, query)
  const out = []
  const pinned = (i) => Number(isPinned(i, state))
  const sorted = (list) => [...list].sort((a, b) => pinned(b) - pinned(a))
  const needle = query.toLowerCase()
  function match(i) {
    if (!needle) return true
    const { title, path, project } = describe(i, model)
    const fields = [i.name, i.title, i.terminalTitle, title, i.app, i.crumb, path, project, ...(i.aliases || [])]
    if (i.preview?.mod) fields.push(i.preview.mod, i.preview.name, i.preview.title)
    return matchesFilter(i, needle, [...fields, i.activity, i.modelName], state)
  }
  const teams = missions(model)
  if (state.page === 'Teams') return teamRows(model, state, options, teams, match, query)
  const visibleTabs = new Set()
  const visible = i => visibleItem(i, options)
  const folded = (id, initial = false) => !query && (state.folds[id] ?? initial)
  function history(items, parent, depth) {
    if (!options.show_ended || !options.history || !items.length) return
    const id = 'history:' + parent.id
    out.push({ kind: 'head', id, name: 'History', count: items.length, depth, closed: folded(id, true) })
    if (!folded(id, true)) for (const i of items) out.push({ kind: 'past', i, depth: depth + 1 })
  }
  // A removed split may leave a history record. Only ignore records the tree
  // itself would omit; a pending reply, failure or visible child keeps its row.
  const omittedHistory = child => child.history && !child.children.length && !(options.show_ended && options.history)
  // Follow the focused pane as folds truncate the list, without a second tree walk.
  let activeIndex = -1
  function visit(i, depth, owner, showAll, nearest = undefined, task = undefined) {
    // Presentation only. Keep native ownership, task ordering and pane identity intact.
    // Do not collapse based on filtered children or an incomplete native snapshot.
    if (state.page === 'Spaces' && i.kind === 'tab' && i.named === false && /^\d+$/.test(i.name) &&
        i.id !== temporaryTab && !i.incomplete && i.members?.length === 1) {
      const member = i.members[0], child = i.children.find(c => c.id === member.terminal)
      if (child?.pane && child.pane === member.pane && child.tab === i.id && !child.ended && visible(child) &&
          i.children.every(c => c === child || omittedHistory(c))) {
        return visit(child, depth, i, showAll || match(i), nearest, i)
      }
    }
    const start = out.length
    const shown = visible(i)
    const own = shown && (showAll || match(i))
    const alias = owner && !owner.kind && i.tab !== owner.tab
    /** @type {{kind:string,id:string,i:object,depth:number,alias:boolean,closed:boolean,source?:object,task?:object,branch?:boolean,counts?:object,compact?:boolean,containsActive?:boolean}} */
    const row = { kind: 'node', id: i.id, i, depth, alias, closed: folded(i.id, i.kind && !i.active) }
    if (task) row.task = task
    if (task || i.kind === 'tab') row.source = splitSource(task || i, model)
    // Hidden working helpers have no row of their own. Keep their signal on
    // the nearest visible parent, even through multiple hidden generations.
    if (!shown && nearest && i.agent && !i.ended && i.status === 'working' &&
        (!alias || !visibleTabs.has(i.tab)) && (showAll || match(i)) && options.counts !== false) {
      nearest.counts ??= { working: 0 }
      nearest.counts.working++
    }
    if (i.agent && !i.ended && !query) row.compact = compactMember(options, teams.get(i.tab))
    if (shown && i.active && !i.kind && !alias && model.tabs.get(i.tab)?.active) activeIndex = start
    if (shown) out.push(row)
    const next = depth + Number(!!shown)
    const before = out.length
    if (!alias) descendants(i, next, shown ? own : showAll, shown ? row : nearest)
    row.branch = out.length > before
    if (row.branch && row.closed && shown) {
      if (activeIndex >= before) {
        row.containsActive = true
        activeIndex = start
      }
      out.length = before
      row.counts = totals(i.children, i, visibleTabs)
    }
    if (!own && !row.branch && !row.counts) out.length = start
    if (i.kind === 'space' && !options.empty && !i.children.some((t) => t.children.length)) out.length = start
  }
  function descendants(i, depth, showAll, nearest) {
    const past = []
    for (const child of sorted(i.children)) {
      if (child.history && !child.children.length) {
        if (showAll || match(child)) past.push(child)
      } else visit(child, depth, i, showAll, nearest)
    }
    history(past, i, depth)
  }
  function group(status) {
    const id = 'group:' + status
    const direction = ['blocked', 'failed'].includes(status) ? 1 : -1
    const inbox = state.page === 'Inbox'
    const source = status === 'ended' ? [...model.items.values()].filter(i => i.agent) : model.agents
    const list = source.filter(i => {
      // A detached agent has one row, in Detached.
      if (status !== 'ended' && detachedIds.has(i.id)) return false
      if (status === 'ended') return i.ended && i.status !== 'failed' && match(i)
      if (!visible(i) || !match(i)) return false
      if (inbox && snoozed(state, i)) return false
      if (status === 'done') return i.newReply
      return i.status === status && (!i.ended || status === 'failed')
    })
    const age = (i) => (status === 'done' ? i.results[0]?.at ?? i.since : i.since)
    list.sort((a, b) => (inbox && priority(a) - priority(b)) || pinned(b) - pinned(a) || direction * (age(a) - age(b)))
    if (!list.length) return
    const count = list.length
    const closed = folded(id, !inbox && status === 'unknown')
    const waitKind = status === 'blocked' ? commonWaitKind(list) : undefined
    const name = status === 'ended' ? 'Ended' : statusLabel(status, waitKind)
    out.push({ kind: 'head', name, id, status, waitKind, count, closed, depth: 0 })
    if (!closed) for (const i of list) out.push({ kind: 'node', i, id: i.id, depth: 0, group: status })
  }
  const detachedIds = new Set((model.detached || []).map(d => d.id))
  // Live agents without a pane and without a live parent that owns them.
  function detached() {
    const list = (model.detached || []).filter(d => !needle || matchesFilter(d, needle,
      [d.name, d.title, d.app, d.cwd, d.project.name, d.machine, d.id], state))
    if (!list.length) return
    const id = 'group:detached'
    const closed = folded(id)
    const newReplies = list.filter(d => d.unread).length
    out.push({ kind: 'head', name: 'Detached', id, count: list.length, newReplies,
      unread: list.find(d => d.unread), closed, depth: 0 })
    // A filter can match a helper without its parent: show matches flat.
    if (!closed) for (const d of list) out.push({ kind: 'detached', i: d, id: d.id, depth: needle ? 0 : d.depth || 0, group: 'detached' })
  }
  if (state.page === 'Inbox') ['blocked', 'failed', 'done'].forEach(group)
  else if (state.page === 'Agents') {
    // Unread replies are internally idle. Give a Done search its own heading.
    if (needle.split(/\s+/).includes('is:done')) group('done')
    else groups.filter(k => k !== 'done').forEach(group)
    if (options.show_ended) group('ended')
    detached()
  }
  else {
    const spaces = visibleProjects(model.roots, state, options)
      .filter(space => !state.concentrate || projectKey(space) === state.concentrate)
    for (const space of spaces) for (const tab of space.children) visibleTabs.add(tab.id)
    for (const space of sorted(spaces)) {
      if (options.empty || space.children.length) visit(space, 0, null, false)
    }
  }
  return out
}

// Which vertical lines run through each row. guides[l] is true when a row below still
// belongs to the same parent at depth l, so the line continues past this row.
export function withGuides(list) {
  const open = []
  for (let n = list.length - 1; n >= 0; n--) {
    const row = list[n], depth = row.depth || 0
    row.guides = Array.from({ length: depth + 1 }, (_, l) => l > 0 && !!open[l])
    open.length = depth + 1
    open[depth] = true
  }
  return list
}

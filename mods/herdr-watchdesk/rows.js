import { missions, teamRows, compactMember } from './missions.js'
import { priority, pending, snoozed, matchesFilter, projectKey } from './supervision.js'
import { commonWaitKind, groups, statusLabel, totals } from './model.js'
import { describe } from './presentation.js'
import { isPinned, visibleProjects } from './projects.js'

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
  const hidden = new Set(state.hiddenSpaces)
  const spaces = roots.filter((s) => hidden.has(s.id))
  const names = new Map()
  for (const s of spaces) names.set(s.name, (names.get(s.name) || 0) + 1)
  const needle = query.toLowerCase()
  return spaces.flatMap((space, index) => {
    const tab = space.children.find((t) => t.name?.toLowerCase().includes(needle))
    const fields = [space.name, space.location?.path, space.machine]
    if (needle && !tab && !fields.some((s) => s?.toLowerCase().includes(needle))) return []
    const suffix = names.get(space.name) > 1 ? ' · Space ' + (index + 1) : ''
    const i = { ...space, hidden: true, suffix }
    return [{ kind: 'node', id: i.id, i, depth: 0, previewTab: tab }]
  })
}

// A live done turn is not an ended session. Keep real panes and actionable failures.
function hiddenSession(i, options) {
  return !options.show_ended && i.ended && !i.pane && !i.newReply && i.status !== 'failed'
}

export function visibleItem(i, options) {
  if (hiddenSession(i, options)) return options.review_rows !== false && i.results.length > 0
  return i.kind || i.newReply || i.results.length || i.status === 'blocked' || i.status === 'failed' ||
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

export function rows(model, state, options, query) {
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
    if (options.review_rows !== false && i.results) fields.push(...i.results.map((r) => r.title))
    return matchesFilter(i, needle, [...fields, i.activity, i.modelName], state)
  }
  const teams = missions(model)
  if (state.page === 'Teams') return teamRows(model, state, options, teams, match, query)
  const visible = i => visibleItem(i, options)
  const kind = i => hiddenSession(i, options) ? 'saved' : 'node'
  const folded = (id, initial = false) => !query && (state.folds[id] ?? initial)
  function results(i, depth) {
    if (options.review_rows === false || !i.results?.length || folded('reviews:' + i.id, true)) return
    for (const result of i.results) out.push({ kind: 'result', i, result, depth })
    out.push({ kind: 'all', i, depth })
  }
  function history(items, parent, depth) {
    if (!options.show_ended || !options.history || !items.length) return
    const id = 'history:' + parent.id
    out.push({ kind: 'head', id, name: 'History', count: items.length, depth, closed: folded(id, true) })
    if (!folded(id, true)) for (const i of items) out.push({ kind: 'past', i, depth: depth + 1 })
  }
  function saved(row, own, showAll) {
    if (own) {
      out.push(row)
      results(row.i, row.depth + 1)
    }
    // A hidden parent's fold must not conceal active children.
    if (!row.alias) descendants(row.i, row.depth, showAll)
  }
  function visit(i, depth, owner, showAll) {
    const start = out.length
    const shown = visible(i)
    const own = shown && (showAll || match(i))
    const alias = owner && !owner.kind && i.tab !== owner.tab
    /** @type {{kind:string,id:string,i:object,depth:number,alias:boolean,closed:boolean,source?:object,branch?:boolean,counts?:object,team?:object,compact?:boolean}} */
    const row = { kind: kind(i), id: i.id, i, depth, alias, closed: folded(i.id, i.kind && !i.active) }
    if (row.kind === 'saved') return saved(row, own, showAll)
    if (i.kind === 'tab') row.source = splitSource(i, model)
    if (i.kind === 'tab') row.team = teams.get(i.id)
    if (i.agent && !i.ended && !query) row.compact = compactMember(options, teams.get(i.tab))
    if (shown) out.push(row)
    const next = depth + Number(!!shown)
    if (own) results(i, next)
    const before = out.length
    if (!alias) descendants(i, next, own)
    row.branch = out.length > before
    if (row.branch && row.closed && shown) {
      out.length = before
      row.counts = totals(i.children)
    }
    if (row.branch && !row.closed && i.kind && options.density === 'watchdesk') row.counts = totals(i.children)
    if (!own && !row.branch) out.length = start
    if (i.kind === 'space' && !options.empty && !i.children.some((t) => t.children.length)) out.length = start
  }
  function descendants(i, depth, showAll) {
    const past = []
    for (const child of sorted(i.children)) {
      if (child.history && !child.children.length) {
        if (showAll || match(child)) past.push(child)
      } else visit(child, depth, i, showAll)
    }
    history(past, i, depth)
  }
  function group(status) {
    const id = 'group:' + status
    const direction = ['blocked', 'failed'].includes(status) ? 1 : -1
    const inbox = state.page === 'Inbox'
    const source = status === 'ended' ? [...model.items.values()].filter(i => i.agent) : model.agents
    const list = source.filter(i => {
      if (status === 'ended') return i.ended && i.status !== 'failed' && match(i)
      if (!visible(i) || !match(i)) return false
      if (!inbox) return i.status === status && (!i.ended || status === 'failed')
      if (snoozed(state, i)) return false
      if (status === 'done') return !['blocked', 'failed'].includes(i.status) && pending(i, options)
      return i.status === status
    })
    const age = (i) => (status === 'done' ? i.results[0]?.at ?? i.since : i.since)
    list.sort((a, b) => (inbox && priority(a) - priority(b)) || pinned(b) - pinned(a) || direction * (age(a) - age(b)))
    if (!list.length) return
    const count = status === 'done' && options.review_rows !== false ? list.reduce((n, i) => n + i.results.length, 0) : list.length
    const closed = folded(id, !inbox && status === 'unknown')
    const waitKind = status === 'blocked' ? commonWaitKind(list) : undefined
    const name = status === 'ended' ? 'Ended' : statusLabel(status, waitKind)
    const newReplies = status === 'done' ? list.filter(i => i.newReply).length : 0
    out.push({ kind: 'head', name, id, status, waitKind, count, newReplies, closed, depth: 0 })
    if (!closed)
      list.forEach((i) => {
        out.push({ kind: kind(i), i, id: i.id, depth: 0, group: status })
        results(i, 1)
      })
  }
  if (state.page === 'Inbox') ['blocked', 'failed', 'done'].forEach(group)
  else if (state.page === 'Agents') {
    groups.filter(k => k !== 'done').forEach(group)
    if (options.show_ended) group('ended')
  }
  else
    for (const space of sorted(visibleProjects(model.roots, state, options))) {
      if (state.concentrate && projectKey(space) !== state.concentrate) continue
      if (options.empty || space.children.length) visit(space, 0, null, false)
    }
  return out
}

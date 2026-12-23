import { checking, panes, setShared, shared, spaces, terminals } from 'herdr'
import { tabLabel } from './model.js'

// The dialog and sidebar are separate views. Store only an explicit visibility
// decision in Herdr's persistent shared state, never derive one from a snapshot.
function tabKey({ machine, space, id }) {
  return 'herdr-watchdesk.archivedTab.v1.' + JSON.stringify([machine, space, id])
}

function matches(anchor, current) {
  return anchor?.id && current.some(t => t.id === anchor.id && t.created === anchor.created)
}

function link(space, tab, anchors) {
  const ref = { machine: space.machine || 'Local', space: space.id, id: tab.id }
  const key = tabKey(ref)
  const mark = /** @type {{archive?: string, anchors?: any[]}} */ (shared(key))
  const hidden = typeof mark?.archive === 'string' && !!mark.archive && Array.isArray(mark.anchors) && mark.anchors.some(a => matches(a, anchors))
  return { ...ref, key, anchors, hidden, archive: hidden ? mark.archive : undefined, title: space.name + ' / ' + tabLabel(tab) }
}

export function tabLinks(data = { spaces: spaces(), panes: panes(), terminals: terminals() }) {
  const starts = new Map(data.terminals.filter(t => t.state !== 'finished').map(t => [t.address, t.created_ms]))
  const byTab = new Map()
  for (const p of data.panes) {
    if (!p.terminal || !starts.has(p.terminal)) continue
    if (!byTab.has(p.tab)) byTab.set(p.tab, [])
    byTab.get(p.tab).push({ id: p.terminal, created: starts.get(p.terminal) ?? null })
  }
  const links = new Map()
  for (const space of data.spaces) for (const tab of space.tabs) {
    const anchors = byTab.get(tab.id) || []
    anchors.sort((a, b) => a.id.localeCompare(b.id))
    links.set(tab.id, link(space, tab, anchors))
  }
  return links
}

export function linkedTab(entry, links) {
  const live = links.get(entry.id)
  if (!entry.archive || !live || live.key !== tabKey(entry) || !live.anchors.length) return
  if (Array.isArray(entry.anchors)) {
    if (entry.anchors.some(a => matches(a, live.anchors))) return live
    return
  }
  // Version 1 snapshots have no creation stamps. Require an actual attached
  // agent, with a terminal no newer than the snapshot, before offering opt-in.
  const saved = Date.parse(entry.saved)
  if (Number.isFinite(saved) && live.anchors.some(t =>
    Array.isArray(entry.agentIds) && entry.agentIds.includes(t.id) && (t.created === null || t.created <= saved))) return live
}

export function changeVisibility(entry, hide, expected) {
  if (checking()) return
  const live = linkedTab(entry, tabLinks())
  if (!live || JSON.stringify(live.anchors) !== JSON.stringify(expected))
    return 'The original task changed or is unavailable. Visibility was not changed.'
  if (live.hidden === hide) return
  try {
    setShared(live.key, hide ? { archive: entry.archive, anchors: live.anchors } : null)
  } catch {
    return 'Could not update task visibility. The snapshot is still available.'
  }
}

// Filter only the Spaces tree, including aliases that cross tab boundaries.
// The model remains complete for alerts, Agents, review state and history.
export function spaceTree(model, links) {
  const hidden = new Set([...links.values()].filter(t => t.hidden).map(t => t.id))
  if (!hidden.size) return model
  function filter(items) {
    return items.filter(i => !hidden.has(i.kind === 'tab' ? i.id : i.tab))
      .map(i => i.children.length ? { ...i, children: filter(i.children) } : i)
  }
  return { ...model, roots: filter(model.roots), archived: hidden }
}

// Compare absolute paths conservatively. Resolving ".." would require knowing
// about symlinks on the terminal's own machine. Roots stay: "/" and "C:/".
function folderPath(path) {
  if (typeof path !== 'string') return
  if (/^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\')) path = path.replace(/\\/g, '/')
  if (!path.startsWith('/') && !/^[a-z]:\//i.test(path)) return
  const parts = path.split('/')
  if (parts.includes('..')) return
  const key = parts.filter((part) => part !== '.').join('/').replace(/\/+$/, '')
  return !key ? '/' : /^[a-z]:$/i.test(key) ? key + '/' : key
}

// The folder a space's terminals share, else its own.
function sharedFolders(spaces, panes) {
  const byTab = new Map()
  const locations = new Map()
  for (const space of spaces) {
    const paths = new Set()
    locations.set(space.id, paths)
    for (const tab of space.tabs) byTab.set(tab.id, paths)
  }
  for (const pane of panes) {
    if (pane.terminal && pane.cwd) byTab.get(pane.tab)?.add(folderPath(pane.cwd))
  }
  return (space) => {
    const paths = locations.get(space.id)
    if (paths.size > 1) return
    return paths.size ? paths.values().next().value : folderPath(space.folder)
  }
}

// Grouping: a filesystem root says nothing about a project, so it never groups spaces.
export function spaceLocations(spaces, panes) {
  const shared = sharedFolders(spaces, panes)
  return (space) => {
    const path = shared(space)
    if (path && path !== '/' && !/^[a-z]:\/$/i.test(path))
      return { path, machine: space.machine ?? null, key: JSON.stringify([space.machine ?? null, path]) }
  }
}

/**
 * The folder shown for a destination space ID, and passed to new tabs there, from live data:
 * the folder its terminals share, else its own, else where the terminal it shows is. Null if unknown.
 */
export function shownFolder(spaces, panes) {
  const shared = sharedFolders(spaces, panes)
  return id => {
    const space = spaces.find(s => s.id === id)
    if (!space) return
    const tabs = new Set(space.tabs.map(t => t.id))
    const active = space.tabs.find(t => t.active)?.id
    const open = panes.filter(p => p.terminal && tabs.has(p.tab))
    const shown = [...open.filter(p => p.tab === active && p.focused), ...open]
    return shared(space) || folderPath(space.folder) || shown.map(p => folderPath(p.cwd)).find(Boolean) || null
  }
}

/** Every folder a space's terminals are in, to tell whether a Move destination changed. */
export function folderSet(spaces, panes, id) {
  const space = spaces.find(s => s.id === id)
  if (!space) return
  const tabs = new Set(space.tabs.map(t => t.id))
  const paths = panes.filter(p => tabs.has(p.tab) && p.terminal && p.cwd).map(p => folderPath(p.cwd))
  return JSON.stringify(paths.length ? [...new Set(paths)].sort() : [folderPath(space.folder)])
}

function projectTarget(spaces) {
  return spaces.find(s => s.active) || spaces[0]
}

// Recheck the native IDs and project at activation. Never redirect a stale
// click to a different member, even if the sidebar hasn't redrawn yet.
export function isCurrentProject(row, spaces, panes, state, options) {
  const locate = spaceLocations(spaces, panes)
  const key = row.location?.key
  if (!options?.group_spaces) {
    const current = spaces.find(s => s.id === row.id)
    return !!current && !row.spaceIds && !state.hiddenSpaces.includes(row.id) && locate(current)?.key === key
  }
  const members = spaces.filter(s => !state.hiddenSpaces.includes(s.id) &&
    (key ? locate(s)?.key === key : s.id === row.id && !locate(s)))
  const ids = row.spaceIds ?? [row.id]
  return members.length === ids.length && members.every((s, n) => s.id === ids[n]) &&
    projectTarget(members)?.id === (row.targetId ?? row.id)
}

function projectRow(spaces) {
  const first = spaces[0]
  if (spaces.length === 1) return first
  const target = projectTarget(spaces)
  // Keep the row stable across tab switches. Every tab still owns its real space.
  const children = spaces.flatMap((s) => s.children)
  const names = new Map()
  for (const tab of children) names.set(tab.name, (names.get(tab.name) || 0) + 1)
  return {
    ...target,
    id: first.id,
    targetId: target.id,
    spaceIds: spaces.map((s) => s.id),
    aliases: spaces.map((s) => s.name),
    children: children.map((tab) => names.get(tab.name) === 1 ? tab : {
      ...tab, suffix: ' · Space ' + (spaces.indexOf(tab.space) + 1),
    }),
  }
}

// Space IDs own tabs and actions. Folder inheritance must not merge new spaces.
// Disambiguate identical display names without renaming the native spaces.
export function individualSpaces(roots, hiddenIds, showHidden = false) {
  // Number against the same native order on both pages, before visibility or search.
  const hidden = hiddenIds?.length ? new Set(hiddenIds) : null
  const counts = new Map()
  for (const s of roots) counts.set(s.name, (counts.get(s.name) || 0) + 1)
  const result = []
  for (let index = 0; index < roots.length; index++) {
    const space = roots[index]
    if (!!hidden?.has(space.id) !== showHidden) continue
    const suffix = counts.get(space.name) > 1 ? ' · Space ' + (index + 1) : ''
    if (showHidden) result.push({ ...space, hidden: true, suffix })
    else result.push(suffix ? { ...space, suffix } : space)
  }
  return result
}

export function visibleProjects(roots, state, options) {
  if (!options?.group_spaces) return individualSpaces(roots, state.hiddenSpaces)
  const groups = new Map()
  for (const space of roots) {
    if (state.hiddenSpaces?.includes(space.id)) continue
    const key = space.location?.key ?? space
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(space)
  }
  return [...groups.values()].map(projectRow)
}

export function isPinned(item, state) {
  return item.spaceIds ? item.spaceIds.some((id) => state.pins[id]) : !!state.pins[item.id]
}

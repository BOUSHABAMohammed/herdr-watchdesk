// Compare absolute paths conservatively. Resolving ".." would require knowing
// about symlinks on the terminal's own machine.
function folderKey(path) {
  if (typeof path !== 'string') return
  if (/^[a-z]:[\\/]/i.test(path) || path.startsWith('\\\\')) path = path.replace(/\\/g, '/')
  if (!path.startsWith('/') && !/^[a-z]:\//i.test(path)) return
  const parts = path.split('/')
  if (parts.includes('..')) return
  const key = parts.filter((part) => part !== '.').join('/').replace(/\/+$/, '')
  if (key && !/^[a-z]:$/i.test(key)) return key
}

export function spaceLocations(spaces, panes) {
  const byTab = new Map()
  const locations = new Map()
  for (const space of spaces) {
    const paths = new Set()
    locations.set(space.id, paths)
    for (const tab of space.tabs) byTab.set(tab.id, paths)
  }
  for (const pane of panes) {
    if (pane.terminal && pane.cwd) byTab.get(pane.tab)?.add(folderKey(pane.cwd))
  }
  return (space) => {
    const paths = locations.get(space.id)
    if (paths.size > 1) return
    const path = paths.size ? paths.values().next().value : folderKey(space.folder)
    if (path) return { path, machine: space.machine ?? null, key: JSON.stringify([space.machine ?? null, path]) }
  }
}

function projectTarget(spaces) {
  return spaces.find(s => s.active) || spaces[0]
}

// Recheck the native IDs and project at activation. Never redirect a stale
// click to a different member, even if the sidebar hasn't redrawn yet.
export function isCurrentProject(row, spaces, panes, state) {
  const locate = spaceLocations(spaces, panes)
  const key = row.location?.key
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

export function visibleProjects(roots, state) {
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

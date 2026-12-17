import { tabLabel } from './model.js'
import { translate } from './strings.js'

// Count each agent in its owning tab, never a second time through a parent link.
export function missions(model) {
  const byTab = new Map()
  for (const i of model.agents) {
    if (i.ended && i.status !== 'failed') continue
    if (!byTab.has(i.tab)) byTab.set(i.tab, { members: [], counts: {} })
    const team = byTab.get(i.tab)
    team.members.push(i)
    const key = i.newReply ? 'done' : i.status
    team.counts[key] = (team.counts[key] || 0) + 1
  }
  return byTab
}

const labels = { blocked: 'waiting', failed: 'failed', working: 'working', done: 'new', idle: 'idle', unknown: 'unknown' }

export function summary(v, team) {
  return Object.entries(labels).filter(([k]) => team.counts[k])
    .map(([k, label]) => team.counts[k] + ' ' + translate(v, label)).join(' · ')
}

export function compactMember(options, team) {
  return options.team_density === 'compact' ||
    (options.team_density === 'auto' && team?.members.length >= 4 && options.density !== 'detailed')
}

export function teamRows(model, state, options, teams, match, query) {
  const rows = []
  for (const tab of model.tabs.values()) {
    const team = teams.get(tab.id)
    if (!team || model.archived?.has(tab.id) || state.hiddenSpaces.includes(tab.space.id)) continue
    const members = match(tab) ? team.members : team.members.filter(match)
    if (!members.length) continue
    const foldKey = 'team:' + tab.id
    const closed = !query && (state.folds[foldKey] ?? !tab.active)
    rows.push({ kind: 'node', id: tab.id, i: tab, team, branch: true, closed, foldKey, depth: 0,
      mission: tab.space.name + ' / ' + tabLabel(tab) })
    if (closed) continue
    for (const i of members) rows.push({ kind: 'node', i, id: i.id, depth: 1, compact: compactMember(options, team) })
  }
  return rows
}

import { machines, notify, panes, run, spaces, terminals } from 'herdr'
import { tabLinks } from './archivedTabs.js'
import { showTasks } from './reviewStack.js'
import { hideTip } from './tips.js'

// Side by side with a vertical divider, like the native Split right button.
export const splitDirection = 'right'

function sameTab(tab, data) {
  const owners = data.spaces.filter(s => s.tabs.some(t => t.id === tab.id))
  const space = owners[0]
  if (owners.length !== 1 || space.id !== tab.space.id || space.machine !== tab.space.machine) return false
  const tabs = space.tabs.filter(t => t.id === tab.id)
  const members = data.panes.filter(p => p.tab === tab.id)
  if (tabs.length !== 1 || (tabs[0].panes != null && tabs[0].panes !== members.length)) return false
  return machines().some(m => m.name === (space.machine ?? null) && m.layout === 'ready')
}

function samePane(source, tab, data) {
  const matches = data.panes.filter(p => p.pane === source.pane)
  const p = matches[0]
  if (matches.length !== 1 || p.tab !== tab.id || p.terminal !== source.terminal || p.mod !== source.mod) return false
  if (!p.terminal) return !!p.mod
  const live = data.terminals.filter(t => t.address === p.terminal)
  return live.length === 1 && live[0].state !== 'finished' && live[0].created_ms === source.created
}

function available(view, tab, source) {
  if (!tab.id || tab.incomplete || typeof source?.pane !== 'string' || !source.pane.trim()) return false
  if (view.state.hiddenSpaces.includes(tab.space.id)) return false
  const data = { spaces: spaces(), panes: panes(), terminals: terminals() }
  return sameTab(tab, data) && samePane(source, tab, data) && !tabLinks(data).get(tab.id)?.hidden
}

export function splitFromRow(view, row, index, direction = splitDirection) {
  const task = row.task || row.i
  if (view.state.page !== 'Spaces' || view.list[index] !== row || task?.kind !== 'tab') return
  hideTip(view)
  view.menu = view.choice = null
  view.at = index
  try {
    if (!available(view, task, row.source)) {
      notify({ title: 'Cannot add pane', body: 'The target changed or is unavailable. Check the task and try again.', level: 'warning' })
      return
    }
    // An omitted pane targets global focus. Never select a tab or retry implicitly.
    showTasks()
    run('pane.split', { direction, pane: row.source.pane })
    if (row.task) view.state.folds[task.id] = false
  } catch {
    notify({ title: 'Could not split pane', body: 'Check the task and its connection before trying again.', level: 'error' })
  }
}

import { hc, notify, panes, spaces, terminals } from 'herdr'

export function parentLocation(item, live, visible, projects) {
  const child = live.find(t => t.address === item.id)
  if (!child?.parent || child.parent !== item.parent || child.state !== 'live') return
  const seen = new Set([item.id])
  let id = child.parent
  while (id && !seen.has(id)) {
    seen.add(id)
    const parent = live.find(t => t.address === id)
    if (parent?.state !== 'live') return
    const pane = visible.find(p => p.terminal === id)
    if (pane) {
      if (pane.tab !== item.tab) return
      const space = projects.find(s => s.tabs.some(t => t.id === pane.tab))
      if (space && !space.machine && !item.id.includes('/')) return [space.id, pane.tab]
      return
    }
    id = parent.parent
  }
}

export async function keepHelper(item) {
  try {
    const visible = panes()
    if (visible.some(p => p.terminal === item.id)) return
    const target = parentLocation(item, terminals(), visible, spaces())
    if (!target) throw Error()
    const [space, tab] = target
    const result = await hc(['label', item.id, 'herdr.space=' + space, 'herdr.tab=' + tab])
    if (result.code !== 0) throw Error()
  } catch {
    notify({ title: 'Cannot keep helper', body: 'Check the parent discussion and its task.', level: 'warning' })
  }
}

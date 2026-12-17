import { spaceTree } from './archivedTabs.js'
import { projectKey } from './supervision.js'
import { shared } from 'herdr'
import { reveal } from './rows.js'

export function navigationTree(v, model, links) {
  const active = [...model.tabs.values()].find(t => t.active)
  if (v.explicitReveal) v.requestedTab = active?.id
  if (v.options.reveal) readClick(v)
  if (!v.explicitReveal && Date.now() - v.requestedAt > 3000) v.requestedTab = null
  if (v.temporaryTab !== active?.id) v.temporaryTab = null
  if (active && v.requestedTab === active.id && links.get(active.id)?.hidden) v.temporaryTab = active.id
  if (v.temporaryTab) links.delete(v.temporaryTab)
  return spaceTree(model, links)
}

function readClick(v) {
  const signal = /** @type {{nonce:string,at:number,id:string}} */ (shared('herdr-watchdesk.selectTab'))
  if (signal?.nonce && signal.nonce !== v.lastClick) {
    v.lastClick = signal.nonce
    if (Date.now() - signal.at < 3000) { v.requestedTab = signal.id; v.requestedAt = signal.at }
  }
}

export function followTab(v) {
  const tab = v.model.tabs.get(v.requestedTab)
  if (tab?.active) {
    v.requestedTab = null
    v.editor = v.teamPicker = v.menu = null
    v.tools = v.logOpen = false
    if (v.state.hiddenSpaces.includes(tab.space.id)) {
      v.state.page = 'Hidden Spaces'
      v.target = tab.space.id
      v.input.set_value('')
      v.query = ''
      return
    }
    v.state.page = 'Spaces'
    v.query = ''
    v.input.set_value('')
    v.menu = null
    v.state.last = null
    if (v.state.concentrate && v.state.concentrate !== projectKey(tab.space)) v.state.concentrate = null
  } else if (!tab) v.requestedTab = null
  if (!v.menu && v.state.page === 'Spaces' && !v.query)
    v.target = reveal(v.model, v.state, v.options) || v.target
}

function sameRow(a, b) {
  return a.kind === b.kind && a.id === b.id && a.i?.id === b.i?.id &&
    a.result?.key === b.result?.key && !!a.alias === !!b.alias
}

export function restoreSelection(v, selected) {
  if (!selected || v.target || v.resetSelection) return
  let index = v.list.findIndex(r => sameRow(r, selected))
  if (index < 0 && selected.i) {
    const ids = [selected.i.id, selected.i.parent, selected.i.tab, selected.i.space?.id].filter(Boolean)
    for (const id of ids) {
      index = v.list.findIndex(r => r.id === id && !r.alias)
      if (index >= 0) break
    }
  }
  if (index < 0 && selected.group) index = v.list.findIndex(r => r.id === 'group:' + selected.group)
  if (index >= 0 && index !== v.at) v.move(index)
}

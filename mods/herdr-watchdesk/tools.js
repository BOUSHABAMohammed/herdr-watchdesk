import { translate } from './strings.js'
import { div } from 'gpui-kit'
import { agents, notify, panes, terminals } from 'herdr'
import { departed, occupies, whileCurrent } from './actions.js'
import { lettersWork } from './ui.js'
import { h_flex, v_flex } from 'gpui-base'
import { roleKey, projectKey, snoozed, toggleSnooze } from './supervision.js'
import { openHistory } from './conversations.js'
import { openDialog, tones } from './dialog.js'
import { openIdeas } from './ideas.js'
import { NAME_LIMIT, openTeams, saveTeam } from './teams.js'

const line = () => h_flex().items_center().flex_none().gap(4)
function control(v, id, text, action, active = false) {
  text = translate(v, text)
  return line().id(id).px(6).h(26).rounded(5).cursor_pointer().role('button')
    .accessibility_label(text).tooltip(text).text_size(12)
    .text_color(active ? v.t.accent : v.t.foreground).hover(s => s.bg(v.t.hover))
    .child(div().truncate().child(text)).on_click((_, c) => {
      c.stop_propagation()
      action()
      c.notify()
    })
}

// The sidebar may not have redrawn: has it exited, become another program or left its tab?
function unchanged(i) {
  const all = terminals(), shown = panes()
  let t = all.find(x => x.address === i.id)
  const pane = shown.find(p => p.terminal === i.id)
  const program = t?.program ?? pane?.program ?? agents().find(a => a.address === i.id)?.program
  if (t?.state === 'finished' || program?.key !== i.program?.key) return false
  // A helper without a pane belongs to the tab of its closest ancestor that has one.
  for (const seen = new Set(); t && !seen.has(t.address); t = all.find(x => x.address === t.parent)) {
    seen.add(t.address)
    const owner = shown.find(p => p.terminal === t.address)
    if (owner) return owner.tab === i.tab
  }
  return true
}

function editRole(v, i) {
  const key = roleKey(i), old = v.state.roles?.[key], created = i.raw?.created_ms
  openDialog(v, 'role', { name: i.name, role: old?.name, tone: old?.tone }, ({ role, tone }) => {
    const usable = typeof role === 'string' && role.trim().length <= NAME_LIMIT && tones.some(([known]) => known === tone)
    const now = v.model.items.get(i.id)
    const same = now?.agent && !now.ended && now.program?.key === i.program?.key && roleKey(now) === key &&
      occupies(i, created) && unchanged(i)
    const problem = !usable ? 'The dialog sent an unusable role.' : !same && 'The agent is no longer in that pane.'
    if (problem) return notify({ title: 'Role not saved', body: problem, level: 'warning' })
    const roles = v.state.roles ??= {}
    if (role.trim()) roles[key] = { name: role.trim(), tone } // An empty role clears it.
    else delete roles[key]
  })
}

function projectActions(v, i) {
  const key = projectKey(i)
  const muted = v.state.muted || {}
  const active = v.state.concentrate === key
  return [
    [active ? 'Show all projects' : 'Focus on this project', () => { v.state.concentrate = active ? null : key }],
    [muted[key] ? 'Unmute notifications' : 'Mute notifications', () => {
      if (!departed(v, i)) v.state.muted = { ...muted, [key]: !muted[key] }
    }],
    ['Capture idea…', whileCurrent(v, i, () => openIdeas(v, i, 'edit'))],
    ['Start team…', whileCurrent(v, i, () => openTeams(v, i))],
  ]
}

export function extraActions(v, i) {
  if (i.kind === 'space') return projectActions(v, i)
  if (i.kind === 'tab') return [['Save as team…', () => saveTeam(v, i)]]
  if (i.ended || !i.agent) return []
  const result = [['Role or alias…', () => editRole(v, i)]]
  if (i.newReply || ['failed', 'blocked'].includes(i.status))
    result.push([snoozed(v.state, i) ? 'Resume now' : 'Snooze 10 min', () => toggleSnooze(v, i)])
  return result
}

function runFilter(v, query) {
  v.change('Agents')
  v.input.set_value(query)
  v.query = query
  v.tools = false
}

export function toolsPanel(v) {
  const quick = line().flex_wrap().mx(8).mb(5).p(4).rounded(6).bg(v.t.surface).id('filter-tools')
  for (const word of ['working', 'waiting', 'done', 'failed', 'idle', 'quiet', 'pinned'])
    quick.child(control(v, 'is-' + word, word, () => runFilter(v, 'is:' + word)))
  return quick
}

export function teamsBar(v) {
  return line().mx(6).mb(4).child(control(v, 'manage-teams', 'Start or edit teams…', () => openTeams(v)))
}

export function inboxBar(v) {
  const box = v_flex().flex_none().mx(6).mb(4)
  const bar = line().flex_wrap()
    .child(control(v, 'next-request', lettersWork(v) ? 'Next · N' : 'Next', () => v.nextRequest()))
    .child(control(v, 'history', 'History', () => openHistory(undefined, v)))
  if (v.options.journal !== false) {
    const unread = (v.state.journal || []).filter(e => e.at > (v.state.readAt || 0)).length
    bar.child(control(v, 'journal', translate(v, 'Activity') + (unread ? ' · ' + unread : ''), () => openActivity(v)))
  }
  if (v.model.agents.some(i => snoozed(v.state, i)))
    bar.child(control(v, 'resume-all', 'Resume snoozed', () => { v.state.snoozes = {} }))
  return box.child(bar)
}

function openActivity(v) {
  v.recap = recap(v)
  v.state.readAt = Date.now()
  const events = (v.state.journal || []).slice()
  const key = e => JSON.stringify([e.at, e.id, e.status])
  const shown = new Set(events.map(key))
  openDialog(v, 'activity', { recap: v.recap, events }, data => {
    // Keep what arrived after the dialog opened: it has not been seen.
    if (data.clear) v.state.journal = (v.state.journal || []).filter(e => !shown.has(key(e)))
  })
}

export function recap(v) {
  const teams = new Map()
  for (const e of v.state.journal || []) {
    if (e.at <= (v.state.readAt || 0)) continue
    if (!teams.has(e.tab)) teams.set(e.tab, { name: e.mission || e.context, latest: new Map() })
    const { latest } = teams.get(e.tab)
    if (!latest.has(e.id)) latest.set(e.id, e.name + ' · ' + translate(v, e.status))
  }
  return [...teams.values()].map(t => t.name + ' — ' + [...t.latest.values()].join(', '))
}

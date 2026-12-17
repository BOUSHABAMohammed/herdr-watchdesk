import { translate } from './strings.js'
import { div } from 'gpui-kit'
import { Input, InputState, h_flex, v_flex } from 'gpui-base'
import { roleKey, projectKey, snoozed, toggleSnooze } from './supervision.js'
import { openHistory } from './conversations.js'
import { openTeam, saveTeam } from './teams.js'

const line = () => h_flex().items_center().flex_none().gap(4)
const tones = ['default', 'accent', 'working', 'done', 'blocked']
function control(v, id, text, action, active = false) {
  if (!id.startsWith('apply-')) text = translate(v, text)
  return line().id(id).px(6).h(26).rounded(5).cursor_pointer().role('button')
    .accessibility_label(text).tooltip(text).text_size(12)
    .text_color(active ? v.t.accent : v.t.foreground).hover(s => s.bg(v.t.hover))
    .child(div().truncate().child(text)).on_click((_, c) => {
      c.stop_propagation()
      action()
      c.notify()
    })
}

function editRole(v, i) {
  const key = roleKey(i)
  const old = v.state.roles?.[key]
  const input = InputState.new({ placeholder: translate(v, 'Role or alias') })
  input.set_value(old?.name || '')
  v.editor = { key, input, tone: old?.tone || 'default', name: i.name }
  input.on('submit', (_, c) => { commitRole(v); c.notify() })
  input.focus()
}

function commitRole(v) {
  if (!v.editor) return
  const { input, tone, key } = v.editor
  const name = input.value().trim().slice(0, 60)
  const roles = v.state.roles ??= {}
  if (name) roles[key] = { name, tone }
  else delete roles[key]
  v.editor = null
  v.handle.focus()
}

export function rolePanel(v) {
  const e = v.editor
  const box = v_flex().flex_none().mx(8).p(6).rounded(6).bg(v.t.surface).gap(4)
    .child(div().text_size(12).truncate().child('Role · ' + e.name))
    .child(Input.new(e.input).h(28).w_full())
  const presets = line().flex_wrap()
  for (const role of ['Coordinator', 'Reviewer', 'Architect', 'Challenger'])
    presets.child(control(v, role, role, () => e.input.set_value(role)))
  const bar = line()
  for (const tone of tones)
    bar.child(control(v, 'tone-' + tone, e.tone === tone ? '◉' : '●', () => { e.tone = tone })
      .text_color(v.t[tone] || v.t.foreground).tooltip(tone).accessibility_label(tone))
  return box.child(presets).child(bar).child(line()
    .child(control(v, 'apply-role', 'Save', () => commitRole(v), true))
    .child(control(v, 'clear-role', 'Clear', () => { e.input.set_value(''); commitRole(v) }))
    .child(control(v, 'cancel-role', 'Cancel', () => { v.editor = null; v.handle.focus() })))
}

function projectActions(v, i) {
  const key = projectKey(i)
  const muted = v.state.muted || {}
  const active = v.state.concentrate === key
  return [
    [active ? 'Show all projects' : 'Focus on this project', () => { v.state.concentrate = active ? null : key }],
    [muted[key] ? 'Unmute notifications' : 'Mute notifications', () => { v.state.muted = { ...muted, [key]: !muted[key] } }],
    ['Start team…', () => openTeam(v, i)],
  ]
}

export function extraActions(v, i) {
  if (i.kind === 'space') return projectActions(v, i)
  if (i.kind === 'tab') return [['Save team template', () => saveTeam(v, i)]]
  if (i.ended || !i.agent) return []
  const result = [['Role or alias…', () => editRole(v, i)]]
  if (i.newReply || i.results.length || ['failed', 'blocked'].includes(i.status))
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
  const box = v_flex().flex_none().mx(8).mb(5).p(4).rounded(6).bg(v.t.surface)
  const saved = v.state.filters ??= []
  const quick = line().flex_wrap()
  for (const word of ['working', 'waiting', 'quiet', 'pinned'])
    quick.child(control(v, 'is-' + word, word, () => runFilter(v, 'is:' + word)))
  box.child(quick)
  if (v.query.trim() && !saved.includes(v.query) && saved.length < 8)
    box.child(control(v, 'save-filter', 'Save current filter', () => saved.push(v.query)))
  for (const q of saved) box.child(line().child(control(v, 'apply-' + q, q, () => runFilter(v, q)).flex_1().min_w(0))
    .child(control(v, 'forget-' + q, '×', () => saved.splice(saved.indexOf(q), 1)).tooltip('Forget filter')))
  return box.max_h(210).overflow_y_scrollbar().id('filter-tools')
}

export function inboxBar(v) {
  const box = v_flex().flex_none().mx(6).mb(4)
  const bar = line().flex_wrap()
    .child(control(v, 'next-request', 'Next · N', () => v.nextRequest()))
    .child(control(v, 'history', 'History', () => openHistory(undefined, v)))
  if (v.options.journal !== false) {
    const unread = (v.state.journal || []).filter(e => e.at > (v.state.readAt || 0)).length
    bar.child(control(v, 'journal', translate(v, 'Activity') + (unread ? ' · ' + unread : ''), () => {
      v.logOpen = !v.logOpen
      if (v.logOpen) {
        v.recap = recap(v)
        v.state.readAt = Date.now()
      }
    }, v.logOpen))
  }
  if (v.model.agents.some(i => snoozed(v.state, i)))
    bar.child(control(v, 'resume-all', 'Resume snoozed', () => { v.state.snoozes = {} }))
  box.child(bar)
  if (v.logOpen && v.options.journal !== false) box.child(journal(v))
  return box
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

function journal(v) {
  const events = v.state.journal || []
  const box = v_flex().id('events').max_h(180).overflow_y_scrollbar().p(5).gap(5).text_size(11)
  if (!events.length) return box.child(translate(v, 'No changes recorded yet'))
  box.child(div().text_color(v.t.accent).child(translate(v, v.recap?.length ? 'Since last visit' : 'No new changes')))
  for (const item of v.recap || []) box.child(div().flex_none().whitespace_normal().child(item))
  box.child(div().text_color(v.t.muted).child(translate(v, 'Activity')))
  for (const e of events)
    box.child(v_flex().flex_none().child(div().truncate().child(e.name + ' · ' + translate(v, e.status)))
      .child(div().text_color(v.t.muted).truncate().child(new Date(e.at).toLocaleTimeString() + ' · ' + e.context)))
  return box.child(control(v, 'clear-log', 'Clear activity', () => { v.state.journal = [] }))
}

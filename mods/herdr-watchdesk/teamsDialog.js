import { div } from 'gpui-kit'
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from 'gpui-base'
import { knownAgents } from 'herdr'
import { closeSelf, dialogButton, field, reply, shell } from './dialog.js'
import { MAX_ROLES, TEXT_LIMIT, commandFor, nonce, teamProblem } from './teams.js'
import { translate } from './strings.js'
import { startsIn } from './presentation.js'

// Configure and start teams. The sidebar validates and stores what this sends.
export function initTeams(view, cx) {
  view.teams = view.data.teams
  view.space = view.data.space
  // After a refused Start, a team that is gone is not replaced by another one.
  view.selected = view.data.retry ? view.teams.find(t => t.id === view.data.selected)?.id : view.teams[0]?.id
  view.task = TextareaState.new({ placeholder: translate(view, 'Optional task for the whole team'), rows: 2 })
  if (view.data.task) view.task.set_value(view.data.task)
  // Start depends on the task, so redraw as it changes.
  view.task.on('change', (_, c) => c.notify())
  view.programs = {}
  loadPrograms(view, cx)
  if (view.data.draft) edit(view, view.data.draft)
}

const target = view => view.data.spaces.find(s => s.id === view.space)
const machineOf = view => target(view)?.machine ?? null
// With destinations to pick from and none picked, no machine's programs apply, not even this one's.
const unchosen = view => !target(view) && view.data.spaces.length > 0
const programsOf = view => unchosen(view) ? undefined : view.programs[machineOf(view) ?? '']

// Installed programs differ per machine, so ask again when the target space changes.
function loadPrograms(view, cx) {
  if (unchosen(view)) return
  const machine = machineOf(view), key = machine ?? ''
  if (view.programs[key]?.list || view.programs[key]?.loading) return
  view.programs[key] = { loading: true }
  // Answers are kept by machine, so a late one never shows for the machine selected by then.
  cx.spawn(async c => {
    try {
      const list = (await knownAgents({ on: machine })).filter(p => p.run?.length)
      view.programs[key] = { list }
    } catch { view.programs[key] = { error: true } }
    c.notify()
  })
}

// Once a task is typed, nothing but the person's own pick may change the team or destination.
const hasTask = view => !!view.task.value().trim()

const programName = (view, key) => programsOf(view)?.list?.find(p => p.key === key)?.name || key

/** Why a team cannot start here, or nothing. */
export function startProblem(programs, team, task) {
  if (task?.length > TEXT_LIMIT) return 'Shorten the task to ' + TEXT_LIMIT + ' characters.'
  if (!programs || programs.loading) return 'Checking installed agents…'
  if (programs.error) return 'Could not check installed agents on this machine.'
  const installed = key => programs.list.some(p => p.key === key && p.installed)
  const missing = [...new Set(team.roles.filter(r => !installed(r.key)).map(r => r.key))]
  if (missing.length) return 'Not installed on this machine: ' + missing.join(', ')
  const mute = team.roles.filter(r => !commandFor(programs.list, r, task)).map(r => r.name)
  if (mute.length) return 'Only Claude Code and Codex accept a task or instructions. Check: ' + mute.join(', ')
}

function edit(view, team) {
  const name = InputState.new({ placeholder: translate(view, 'Team name') })
  name.set_value(team.name || '')
  view.draft = { id: team.id, name, members: team.roles.map(r => member(view, r)) }
  view.error = view.deleting = null
  const space = view.space
  view.back = () => {
    // The editor's chips only choose whose programs to list: keep the destination a task was written for.
    if (hasTask(view)) view.space = space
    view.draft = view.back = view.error = null
    view.handle.focus()
  }
  name.focus()
}

function member(view, role) {
  const name = InputState.new({ placeholder: translate(view, 'Role, for example Reviewer') })
  name.set_value(role.name || '')
  const instructions = TextareaState.new({ placeholder: translate(view, 'Optional instructions'), rows: 2 })
  instructions.set_value(role.instructions || '')
  return { id: nonce(), key: role.key, tone: role.tone, name, instructions }
}

function save(view) {
  const d = view.draft
  const name = d.name.value().trim()
  const team = { id: d.id || nonce() + nonce(), name, roles: d.members.map(m => ({
    key: m.key, name: m.name.value().trim() || programName(view, m.key), tone: m.tone,
    instructions: m.instructions.value().trim(),
  })) }
  const problem = teamProblem(team)
  if (problem) return view.error = problem
  const at = view.teams.findIndex(x => x.id === team.id)
  if (at < 0) view.teams = [team, ...view.teams]
  else view.teams = view.teams.map((x, n) => n === at ? team : x)
  if (!hasTask(view)) view.selected = team.id
  reply(view, { save: team })
  view.back()
}

export function teamsView(view, _, cx) {
  return view.draft ? editor(view) : overview(view, cx)
}

const note = (view, text, tint = view.t.muted) => div().flex_none().whitespace_normal().text_size(12).text_color(tint).child(text)

function chip(view, id, text, selected, action, enabled = true) {
  const t = view.t
  return div().id(id).role('button').accessibility_label(text).aria_selected(selected).flex_none().px(9).py(4).rounded(6)
    .border_1().border_color(selected ? t.accent : t.border).text_size(12)
    .text_color(selected ? t.accent : enabled ? t.foreground : t.dim).bg(selected ? t.selected : t.surface)
    .cursor_pointer().hover(s => s.bg(t.hover)).child(text)
    .on_click((_, c) => { c.stop_propagation(); action(c); c.notify() })
}

function overview(view, cx) {
  const body = v_flex().id('teams').flex_1().min_h(0).gap(9).overflow_y_scrollbar()
  if (!view.teams.length) body.child(note(view, 'A team is a set of agents that start together in one new task. Create one, then start it in any space.'))
  for (const team of view.teams) body.child(card(view, team))
  body.child(note(view, translate(view, 'Start in'), view.t.foreground)).child(spaceChips(view))
  const space = target(view)
  if (space?.folder) body.child(note(view, startsIn(view, space.folder)))
  // A retried task stays visible even when no team is left to take it.
  if (view.teams.length || hasTask(view))
    body.child(field(view, Textarea.new(view.task), 'team-task').h(56).py(5))
  const team = view.teams.find(x => x.id === view.selected)
  const problem = !team ? view.teams.length && translate(view, 'Choose a team to start.')
    : view.data.busy ? 'A team is already starting.' : !space ? translate(view, 'Choose a space to start in.')
      : startProblem(programsOf(view), team, view.task.value().trim())
  const buttons = [
    dialogButton(view, 'new-team', translate(view, 'New team'), () => edit(view, { roles: [{}] }), view.teams.length ? 'plain' : 'primary'),
    dialogButton(view, 'cancel', translate(view, 'Close'), () => closeSelf(view)),
  ]
  // The selected card shows the name. A long one here would push the other buttons out.
  if (team) buttons.push(dialogButton(view, 'start-team', translate(view, 'Start team'), () => start(view, team), 'primary', !problem)
    .accessibility_label(translate(view, 'Start') + ' ' + team.name))
  return shell(view, translate(view, 'Teams'), body, buttons, undefined, [problem, view.t.ansi3])
}

function spaceChips(view) {
  const chips = h_flex().flex_none().flex_wrap().gap(6)
  for (const s of view.data.spaces)
    chips.child(chip(view, 'space-' + s.id, s.label, s.id === view.space, c => {
      view.space = s.id
      loadPrograms(view, c)
    }).max_w_full().min_w(0).whitespace_normal()) // Wrap: what tells two spaces apart is at the end.
  return chips
}

function start(view, team) {
  if (view.finished || view.data.busy || !target(view)) return
  // Typing in the task does not redraw the button, so check the final text here.
  const task = view.task.value().trim()
  if (startProblem(programsOf(view), team, task)) return
  closeSelf(view)
  reply(view, { start: team.id, team, space: view.space, task })
}

function card(view, team) {
  const t = view.t, selected = team.id === view.selected
  const box = v_flex().id('team-' + team.id).role('button').accessibility_label(team.name).aria_selected(selected)
    .flex_none().p(10).gap(6).rounded(8).border_1().border_color(selected ? t.accent : t.border).bg(t.surface).cursor_pointer()
    .on_click((_, c) => { view.selected = team.id; view.deleting = null; c.notify() })
  const top = h_flex().items_center().gap(6)
    .child(div().flex_1().min_w(0).whitespace_normal().font_semibold().child(team.name))
  if (selected) {
    const sure = view.deleting === team.id
    top.child(dialogButton(view, 'edit-team', translate(view, 'Edit'), () => edit(view, team)))
      .child(dialogButton(view, 'delete-team', translate(view, sure ? 'Delete for good' : 'Delete'), () => {
        if (!sure) return view.deleting = team.id
        view.teams = view.teams.filter(x => x.id !== team.id)
        view.selected = hasTask(view) ? undefined : view.teams[0]?.id
        reply(view, { delete: team.id })
      }, 'danger'))
  }
  box.child(top)
  if (!selected) return box.child(note(view, team.roles.map(r => r.name).join(' · ')))
  for (const r of team.roles)
    box.child(v_flex().flex_none()
      .child(div().whitespace_normal().child(r.name + ' · ' + programName(view, r.key)))
      .child(div().whitespace_normal().text_size(12).text_color(t.muted).child(r.instructions || translate(view, 'No instructions'))))
  return box
}

function editor(view) {
  const d = view.draft, t = view.t
  const body = v_flex().id('team-editor').flex_1().min_h(0).gap(10).overflow_y_scrollbar()
    .child(field(view, Input.new(d.name), 'team-name').h(34))
  // Programs differ per machine. Switching keeps what was typed.
  if (!target(view) || new Set(view.data.spaces.map(s => s.machine ?? null)).size > 1) body.child(spaceChips(view))
  if (unchosen(view)) body.child(note(view, translate(view, 'Choose a space to see its agent programs.'), t.ansi3))
  const programs = programsOf(view)
  if (programs?.error)
    body.child(note(view, 'Could not check installed agents on this machine.', t.ansi3))
      .child(h_flex().flex_none().child(dialogButton(view, 'retry-programs', translate(view, 'Try again'),
        c => loadPrograms(view, c))))
  else if (programs?.list && !programs.list.some(p => p.installed))
    body.child(note(view, translate(view, 'No agent programs found on') + ' ' +
      (machineOf(view) || translate(view, 'this computer')) + '.', t.ansi3))
  d.members.forEach((m, n) => body.child(memberCard(view, m, n)))
  if (d.members.length < MAX_ROLES)
    body.child(h_flex().flex_none().child(dialogButton(view, 'add-member', translate(view, '+ Add agent'),
      () => { d.members.push(member(view, { key: d.members.at(-1)?.key })) })))
  body.child(note(view, 'Saved on this computer in plain text. Keep secrets out.'))
  return shell(view, translate(view, d.id ? 'Edit team' : 'New team'), body, [
    dialogButton(view, 'cancel-edit', translate(view, 'Cancel'), () => view.back()),
    dialogButton(view, 'save-team', translate(view, 'Save team'), () => save(view), 'primary'),
  ], undefined, [view.error, t.ansi1])
}

function memberCard(view, m, n) {
  const t = view.t, d = view.draft, programs = programsOf(view)
  const box = v_flex().flex_none().p(10).gap(8).rounded(8).bg(t.surface).border_1().border_color(t.border)
    .child(h_flex().items_center().gap(8)
      .child(div().flex_none().text_color(t.muted).child(String(n + 1)))
      .child(div().flex_1().min_w(0).child(field(view, Input.new(m.name), 'member-name-' + n).h(32)))
      .child(dialogButton(view, 'remove-member-' + n, translate(view, 'Remove'), () => { d.members = d.members.filter(x => x !== m) })))
  const chips = h_flex().flex_wrap().gap(6)
  const list = (programs?.list || []).filter(p => p.installed || p.key === m.key)
  // Keep a saved program visible even when this machine does not have it.
  if (m.key && !list.some(p => p.key === m.key)) list.unshift({ key: m.key, name: m.key })
  for (const p of list)
    chips.child(chip(view, 'program-' + n + '-' + p.key, p.name || p.key, p.key === m.key, () => { m.key = p.key })
      .max_w(200).truncate())
  box.child(chips)
  if (!unchosen(view) && (!programs || programs.loading)) box.child(note(view, 'Checking installed agents…'))
  return box.child(field(view, Textarea.new(m.instructions), 'member-instructions-' + n).h(56).py(5))
}

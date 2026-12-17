import { knownAgents, notify, run } from 'herdr'
import { div } from 'gpui-kit'
import { translate } from './strings.js'
import { v_flex, Input, InputState } from 'gpui-base'
import { tabLabel } from './model.js'
import { roleKey } from './supervision.js'

export function saveTeam(v, tab) {
  const members = tab.members.map(p => v.model.items.get(p.terminal)).filter(i => i?.agent && !i.ended)
  if (!members.length || members.some(i => !i.program?.key))
    return notify({ title: 'Team needs named agent programs in live panes' })
  const roles = members.map(i => ({ key: i.program.key, name: i.role || i.customName || i.app, tone: i.tone }))
  const teams = v.state.teams ??= []
  const name = tabLabel(tab)
  teams.unshift({ name, roles })
  notify({ title: 'Team saved · ' + name, body: 'Use Start team… → Edit instructions to add role prompts.' })
}

export function openTeam(v, space) {
  if (v.launch) return notify({ title: 'A team is already starting' })
  v.teamPicker = { space: space.targetId || space.id, machine: space.machine, name: space.name, task: field(v, 'Optional task') }
}

function cancel(v, body = 'Check installed programs and the target tab. Existing panes were left open.') {
  const job = v.launch
  v.launch = null
  v.teamPicker = null
  if (job?.tab) body += ' Started panes stay in the tab named “' + job.tempName + '”.'
  notify({ title: 'Team launch stopped', body })
}

function launch(v, team, cx) {
  const target = v.teamPicker
  if (!target || v.launch) return
  v.teamPicker = null
  const job = v.launch = { space: target.space, machine: target.machine, team, index: 0, taskText: target.task.value().trim() }
  cx.spawn(async c => {
    try {
      const programs = await knownAgents({ on: job.machine })
      if (v.launch !== job) return
      job.commands = team.roles.map(r => commandFor(programs, r, job.taskText))
      if (!job.commands.every(Boolean))
        return cancel(v, 'Check installed programs. Tasks and instructions require direct Codex or Claude Code launchers.')
      job.start = true
    } catch { if (v.launch === job) cancel(v) }
    finally { c.notify() }
  })
}

const STEP_MS = 15000

function nonce() {
  return Math.floor(Math.random() * 0x100000).toString(16).padStart(5, '0')
}

const base = (arg) => String(arg).split(/[\\/]/).pop().replace(/\.exe$/i, '')

function endsWith(argv, command) {
  if (!argv?.length || !command?.length || argv.length < command.length) return false
  const tail = argv.slice(argv.length - command.length)
  return base(tail[0]) === base(command[0]) && command.slice(1).every((a, i) => tail[i + 1] === a)
}

// Herdr's launch wrapper keeps the command at the end of argv for the terminal's life.
// The foreground program can appear late or rewrite its visible arguments (process.title),
// so either one ending with the command is enough. Tab ID and the single new pane bind ownership.
export function matchesCommand(raw, command) {
  return endsWith(raw?.argv, command) || endsWith(raw?.foreground?.argv, command)
}

function wait(job, cx) {
  cx.timer.after(STEP_MS + 100, c => c.notify())
  job.deadline = Date.now() + STEP_MS
}

// Bind the launch to one tab ID found by a unique temporary name. Never route by name or count.
function step(v, job, cx) {
  const space = v.model.roots.find(s => s.id === job.space && s.machine === job.machine)
  if (!space || Date.now() > job.deadline) return cancel(v)
  if (!job.tab) {
    const candidates = space.children.filter(t => !job.before.has(t.id) && t.name === job.tempName)
    if (candidates.length > 1) return cancel(v)
    if (!candidates.length) return
    job.tab = candidates[0].id
  }
  const tab = v.model.tabs.get(job.tab)
  if (!tab) return cancel(v)
  const added = tab.members.filter(p => !job.seen.has(p.pane))
  if (!added.length) return
  if (added.length !== 1 || tab.members.length !== job.index + 1) return cancel(v)
  const item = v.model.items.get(added[0].terminal)
  if (!item || item.tab !== job.tab || !matchesCommand(item.raw, job.commands[job.index])) return
  const role = job.team.roles[job.index]
  const roles = v.state.roles ??= {}
  roles[roleKey(item)] = { name: role.name, tone: role.tone }
  job.seen.add(item.pane)
  if (++job.index === job.commands.length) {
    v.launch = null
    run('tab.rename', { id: job.tab, name: job.team.name })
    cx.notify()
    return
  }
  wait(job, cx)
  run('pane.split', { pane: item.pane, direction: job.index % 2 ? 'right' : 'down', argv: job.commands[job.index] })
}

export function advanceTeam(v, cx) {
  const job = v.launch
  if (!job?.start) return
  try {
    if (!job.before) {
      if (!v.model.roots.some(s => s.id === job.space && s.machine === job.machine)) return cancel(v)
      job.before = new Set(v.model.tabs.keys())
      job.seen = new Set()
      job.tempName = job.team.name + ' · starting ' + nonce()
      wait(job, cx)
      run('tab.new', { space: job.space, name: job.tempName, argv: job.commands[0] })
    } else step(v, job, cx)
  } catch { cancel(v) }
}

export function commandFor(programs, role, task) {
  const argv = programs.find(p => p.key === role.key && p.installed && p.run?.length)?.run
  if (!argv || (!role.instructions && !task)) return argv
  // Only append a positional prompt to a recognized interactive CLI. No shell interpolation.
  const binary = argv[0].split(/[\\/]/).pop().replace(/\.exe$/i, '')
  const nativeCodex = binary === 'codex' && argv.length === 2 && argv[1] === '--no-daemon'
  if (!nativeCodex && (!['claude', 'codex'].includes(binary) || argv.length !== 1)) return
  const prompt = ['Role: ' + role.name, role.instructions, task && 'Task: ' + task].filter(Boolean).join('\n')
  return [...argv, prompt]
}

function field(v, placeholder, text = '') {
  const input = InputState.new({ placeholder: translate(v, placeholder) })
  input.set_value(text)
  return input
}

function edit(v, team) {
  const fields = team.roles.map(r => field(v, 'Optional instructions', r.instructions))
  v.teamPicker.edit = { team, fields }
  fields[0].focus()
}

function editor(v, box, add, picker) {
  const { team, fields } = picker.edit
  for (const [n, role] of team.roles.entries()) {
    box.child(div().flex_none().truncate().child(role.name + ' · ' + role.key))
      .child(Input.new(fields[n]).flex_none().h(30).w_full())
  }
  add('save-instructions', translate(v, 'Save instructions'), () => {
    team.roles.forEach((r, n) => { r.instructions = fields[n].value().trim() })
    picker.edit = null
    v.handle.focus()
  })
  add('cancel-instructions', translate(v, 'Cancel'), () => { picker.edit = null; v.handle.focus() })
  return box
}

function template(v, box, team, index, add) {
  for (const r of team.roles) {
    const label = r.name + ' (' + r.key + ')' + (r.instructions ? ' — ' + r.instructions : '')
    box.child(div().flex_none().whitespace_normal().text_size(12).child(label))
  }
  add('edit-' + index, translate(v, 'Edit instructions'), () => edit(v, team))
  const suffix = ' ' + (index + 1) + ' · ' + team.name
  add('Start' + suffix, translate(v, 'Start') + suffix, cx => launch(v, team, cx))
  add('forget-' + index, translate(v, 'Forget') + suffix, () => v.state.teams.splice(index, 1))
}

export function teamPicker(v) {
  const box = v_flex().id('teams').max_h(315).overflow_y_scrollbar().mx(8).p(6).gap(6).bg(v.t.surface)
  const teams = v.state.teams || [], picker = v.teamPicker
  box.child(translate(v, 'Start in') + ' ' + picker.name)
  const add = (id, text, fn) => box.child(div().id(id).flex_none().role('button').accessibility_label(text)
    .cursor_pointer().p(4).text_color(v.t.accent).child(text)
    .on_click((_, cx) => { cx.stop_propagation(); fn(cx); cx.notify() }))
  if (picker.edit) return editor(v, box, add, picker)
  if (!teams.length) box.child('Right-click a tab to save its team first.')
  else box.child(Input.new(picker.task).flex_none().h(30).w_full())
  for (const [index, team] of teams.entries()) template(v, box, team, index, add)
  add('Cancel', translate(v, 'Cancel'), () => { v.teamPicker = null; v.handle.focus() })
  return box
}

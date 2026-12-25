import { showTasks } from './reviewStack.js'
import { knownAgents, notify, panes, run, spaces } from 'herdr'
import { openDialog } from './dialog.js'
import { tabLabel } from './model.js'
import { spaceLabels } from './presentation.js'
import { shownFolder } from './projects.js'
import { programRole, roleKey } from './supervision.js'

export const MAX_ROLES = 8 // What the editor adds up to. A saved or imported team may hold more.
const ROLE_CAP = 50
export const NAME_LIMIT = 60
export const TEXT_LIMIT = 20000 // Instructions and tasks. Longer text is refused, never cut.

export function nonce() {
  return Math.floor(Math.random() * 0x100000).toString(16).padStart(5, '0')
}

// Herdr's runtime has no structuredClone.
const copy = value => JSON.parse(JSON.stringify(value))
const text = value => typeof value === 'string' ? value.trim() : ''

/** Why a team cannot be saved, or nothing. The dialog and the sidebar share it. */
export function teamProblem(raw) {
  const name = text(raw?.name)
  if (!name) return 'Give the team a name.'
  if (name.length > NAME_LIMIT) return 'Shorten the team name to ' + NAME_LIMIT + ' characters.'
  if (!Array.isArray(raw.roles) || !raw.roles.length) return 'Add at least one agent.'
  if (raw.roles.length > ROLE_CAP) return 'A team holds up to ' + ROLE_CAP + ' agents.'
  if (!raw.roles.every(r => text(r?.key))) return 'Choose a program for each agent.'
  if (raw.roles.some(r => text(r.name).length > NAME_LIMIT)) return 'Shorten role names to ' + NAME_LIMIT + ' characters.'
  if (raw.roles.some(r => text(r.instructions).length > TEXT_LIMIT))
    return 'Shorten instructions to ' + TEXT_LIMIT + ' characters.'
}

/** A team as stored, or nothing when a dialog sent something unusable. */
export function cleanTeam(raw) {
  const id = text(raw?.id).slice(0, 40)
  if (!id || teamProblem(raw)) return
  const roles = raw.roles.map(r => {
    const instructions = text(r.instructions)
    return { key: text(r.key), name: text(r.name) || text(r.key), tone: text(r.tone).slice(0, 20) || 'default',
      ...(instructions ? { instructions } : {}) }
  })
  return { id, name: text(raw.name), roles }
}

// Whether two copies of a team would launch the same thing.
const config = team => JSON.stringify([team.id, text(team.name), team.roles.map(r =>
  [text(r.key), text(r.name) || text(r.key), text(r.tone).slice(0, 20) || 'default', text(r.instructions)])])
const sameTeam = (a, b) => !!a?.roles && !!b?.roles && config(a) === config(b)

// Turn the agents of a tab into an unsaved team, ready to edit.
export function saveTeam(v, tab) {
  const members = tab.members.map(p => v.model.items.get(p.terminal)).filter(i => i && !i.ended && (i.agent || programRole(v.state, i)))
  if (!members.length || members.some(i => !i.program?.key))
    return notify({ title: 'Team needs named agent programs in live panes' })
  const roles = members.map(i => ({ key: i.program.key, name: i.role || i.customName || i.app, tone: i.tone }))
  openTeams(v, tab.space, { name: tabLabel(tab), roles })
}

/** @param {any} v @param {any} [space] where to start, else the active space @param {object} [draft]
 * @param {{retry?: boolean, selected?: string, task?: string, folder?: string}} [retry] what a refused Start had chosen */
export function openTeams(v, space, draft, retry = {}) {
  const teams = v.state.teams ??= []
  for (const team of teams) team.id ||= nonce() + nonce() // Saved before teams had an ID.
  const id = space && (space.targetId || space.id)
  const roots = v.model.roots.filter(s => s.id === id || !v.state.hiddenSpaces.includes(s.id))
  const folder = shownFolder(spaces(), panes())
  const shown = new Map(roots.map(s => [s.id, folder(s.id)]))
  const labels = spaceLabels(roots.map(s => ({ ...s, path: shown.get(s.id) })))
  const choices = roots.map((s, n) => ({ id: s.id, machine: s.machine, label: labels[n], folder: shown.get(s.id) }))
  // A retry never picks another destination or folder than the refused one: the task was written for it.
  const { folder: before, ...chosen } = retry
  const start = !retry.retry ? id || roots.find(s => s.active)?.id || roots[0]?.id
    : shown.get(id) === before ? id : undefined
  openDialog(v, 'teams', { teams: copy(teams), spaces: choices, space: start, draft, busy: !!v.launch, ...chosen },
    (data, cx) => teamReply(v, data, shown, cx))
}

// A Start is refused after its dialog closed: bring it back, so the task is not lost.
// The team is selected only if it is still the one that was started.
function reopen(v, space, team, task, folder) {
  const selected = v.state.teams?.find(x => sameTeam(x, team))?.id
  const live = spaces().some(s => s.id === space) ? v.model.roots.find(s => s.id === space) : undefined
  openTeams(v, live, undefined, { retry: true, selected, task, folder })
}

function teamReply(v, data, shown, cx) {
  const teams = v.state.teams ??= []
  if (data.save) {
    const team = cleanTeam(data.save)
    if (!team) return notify({ title: 'Team not saved', body: teamProblem(data.save), level: 'warning' })
    const at = teams.findIndex(x => x.id === team.id)
    if (at < 0) teams.unshift(team)
    else teams[at] = team
  } else if (data.delete) v.state.teams = teams.filter(x => x.id !== data.delete)
  else if (data.start) {
    const team = teams.find(x => x.id === data.start)
    const space = v.model.roots.find(s => s.id === data.space)
    const task = text(data.task)
    const refused = !team || !space || !shown.has(space.id) ? 'The team or space is gone.'
      // The dialog's copy can be older than the stored team: start only what it showed.
      : !sameTeam(team, data.team) ? 'The team changed. Check it and start again.'
      : task.length > TEXT_LIMIT && 'Shorten the task to ' + TEXT_LIMIT + ' characters.'
    if (v.launch) notify({ title: 'A team is already starting' })
    else if (refused) notify({ title: 'Team not started', body: refused, level: 'warning' })
    else return launch(v, copy(team), space, task, shown.get(space.id), cx)
    reopen(v, data.space, data.team, task, shown.get(data.space))
  }
}

/** `defer` moves the reopening out of the current call, for a cancel during render. */
function cancel(v, body = 'Check installed programs and the target task. Existing panes were left open.',
  defer = fn => fn()) {
  const job = v.launch
  v.launch = null
  if (job?.idea) return notify({ title: 'Launch unconfirmed · Idea kept', body: 'Check the project before starting it again.' })
  if (job?.tab) body += ' Started panes stay in the task named “' + job.tempName + '”.'
  notify({ title: 'Team launch stopped', body })
  // Only while no tab was asked for: after that, a second Start could run the task twice.
  if (job && !job.sent) defer(() => reopen(v, job.space, job.team, job.taskText, job.folder))
}

function launch(v, team, space, taskText, folder, cx) {
  const job = v.launch = { space: space.id, machine: space.machine, team, index: 0, taskText, folder }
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
  if (job.idea) {
    if (item.ended) return cancel(v)
    if (!item.agent) return
    v.launch = null
    job.complete()
    run('tab.rename', { id: job.tab, name: 'Idea' })
    return
  }
  const role = job.team.roles[job.index]
  const roles = v.state.roles ??= {}
  // The program key lets the role show while this agent is still starting.
  roles[roleKey(item)] = { name: role.name, tone: role.tone, key: role.key }
  job.seen.add(item.pane)
  if (++job.index === job.commands.length) {
    v.launch = null
    run('tab.rename', { id: job.tab, name: job.team.name }) // The rename redraws. Render may not notify.
    return
  }
  wait(job, cx)
  run('pane.split', { pane: item.pane, direction: job.index % 2 ? 'right' : 'down', argv: job.commands[job.index] })
}

export function advanceTeam(v, cx) {
  const job = v.launch
  if (!job?.start) return
  const stop = () => cancel(v, undefined, fn => cx.timer.after(0, fn))
  try {
    if (!job.before) {
      if (!v.model.roots.some(s => s.id === job.space && s.machine === job.machine)) return stop()
      job.before = new Set(v.model.tabs.keys())
      job.seen = new Set()
      job.tempName = (job.idea ? 'Idea' : job.team.name) + ' · starting ' + nonce()
      wait(job, cx)
      // The folder shown when picked, whatever the space's terminals did since. Splits inherit it.
      const folder = job.folder ? { folder: job.folder } : {}
      showTasks()
      run('tab.new', { space: job.space, ...folder, name: job.tempName, argv: job.commands[0] })
      job.sent = true
    } else step(v, job, cx)
  } catch { stop() }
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

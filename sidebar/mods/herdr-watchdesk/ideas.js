import { checking, exec, knownAgents, notify, panes, spaces } from 'herdr'
import { openDialog } from './dialog.js'
import { spaceLabels } from './presentation.js'
import { shownFolder } from './projects.js'
import { fits } from './storage.js'
import { nonce, TEXT_LIMIT } from './teams.js'

const PREFIX = 'herdr-watchdesk.ideas.'
const TEMPLATE = PREFIX + 'template'
const ENABLED = PREFIX + 'enabled'
export const TOKEN = '{{idea}}'
const warn = body => notify({ title: 'Watchdesk · Ideas', body, level: 'warning' })
const identity = (machine, path) => JSON.stringify([machine ?? null, path])
const read = key => JSON.parse(localStorage.getItem(PREFIX + key) ?? '[]')
const revision = () => Date.now().toString(36) + nonce() + nonce()

export function ideaProblem(title, description) {
  if (!title.trim() || title.length > 200) return 'Enter a title of 1–200 characters.'
  if (description.length > 4000) return 'Shorten the description to 4,000 characters.'
}

export function templateProblem(value) {
  if (value.length > 4000 || value.split(TOKEN).length !== 2)
    return 'Use {{idea}} exactly once in a template of up to 4,000 characters.'
}

export function resolvePrompt(template, idea) {
  return template.replace(TOKEN, () => [idea.title, idea.description].filter(Boolean).join('\n\n'))
}

// Only direct interactive launchers whose initial-message syntax we know. Never a shell.
export function ideaCommand(program, prompt) {
  const args = program?.run
  if (!program?.installed || !args?.length || !prompt?.trim() || prompt.length > TEXT_LIMIT || prompt.includes('\0')) return
  const name = args[0].split(/[\\/]/).pop().replace(/\.exe$/i, '')
  if (!['pi', 'claude', 'codex'].includes(name)) return
  // Pi treats leading @ as a file attachment even after the end of options.
  if (name === 'pi' && prompt.startsWith('@')) return
  if (args.length !== 1 && !(name === 'codex' && args.length === 2 && args[1] === '--no-daemon')) return
  // Some CLI parsers still dispatch a bare operand such as 'update' as a
  // subcommand after --. A final line break disambiguates it from a command.
  if (name !== 'pi' && /^[a-z][a-z0-9_-]*$/i.test(prompt)) prompt += '\n'
  return [...args, '--', prompt]
}

// The common Git directory is shared by linked worktrees but not independent clones.
// A timeout, permission error or disconnected machine is not a non-Git project.
export async function repository(space) {
  const options = { cwd: space.folder, on: space.machine, timeout: 5000 }
  // Windows doesn't ship env. Only the fixed probe is script text; cwd is a host option.
  const windows = /^(?:[a-z]:\/|\/\/)/i.test(space.folder)
  const result = windows
    ? await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      "$env:LC_ALL='C'; git.exe rev-parse --path-format=absolute --git-common-dir; exit $LASTEXITCODE"], options)
    : await exec('env', ['LC_ALL=C', 'git', 'rev-parse', '--path-format=absolute', '--git-common-dir'], options)
  const path = result.stdout.replace(/\r?\n$/, '')
  if (result.code === 0) {
    // Older Git echoes unknown flags on stdout with exit code zero. Never share that key.
    if (!/^(?:\/|[A-Za-z]:\/)/.test(path) || /[\r\n]/.test(path)) throw Error('Expected an absolute Git directory. Check Git 2.31 or newer.')
    return identity(space.machine, path)
  }
  // Use the prospective common directory, so a later git init keeps this folder's ideas.
  if (result.code === 128 && /^fatal: not a git repository \(/i.test(result.stderr)) {
    let folder = space.folder
    if (!windows) {
      const physical = await exec('pwd', ['-P'], options)
      folder = physical.stdout.replace(/\n$/, '')
      if (physical.code !== 0 || !folder.startsWith('/') || /[\r\n]/.test(folder)) throw Error('Cannot resolve the project folder.')
    }
    return identity(space.machine, folder.replace(/\/$/, '') + '/.git')
  }
  throw Error('Could not identify the repository.')
}

// A task explicitly selected in Agents may belong to a hidden space.
function destinations(v, keep = undefined) {
  const all = spaces(), folder = shownFolder(all, panes())
  const visible = all.filter(s => s.id === keep || !v.state.hiddenSpaces.includes(s.id))
    .map(s => ({ id: s.id, name: s.name, machine: s.machine, active: s.active, path: folder(s.id) }))
    .filter(s => s.path)
  const labels = spaceLabels(visible)
  return visible.map((s, i) => ({ ...s, label: labels[i], folder: s.path, ref: identity(s.machine, s.path) }))
}

// Never run Git on the render path or for users who have never captured an idea.
// Cache only routing and counts; retry failures and forget closed destinations.
export function refreshIdeas(v, cx) {
  if (checking()) return
  if (v.ideasEnabled == null) {
    try { v.ideasEnabled = !!localStorage.getItem(ENABLED) } catch { return }
  }
  if (!v.ideasEnabled) return
  const cache = v.ideaCache ??= new Map()
  const live = new Set()
  // The filtered tree is rebuilt for archived tabs even when all destinations are unchanged.
  const roots = v.modelCache?.model.roots ?? v.model.roots
  if (v.ideaRoots !== roots || v.ideaHidden !== v.state.hiddenSpaces.join('\n')) {
    v.ideaRoots = roots
    v.ideaHidden = v.state.hiddenSpaces.join('\n')
    v.ideaTargets = destinations(v)
  }
  for (const { ref, machine, folder } of v.ideaTargets) {
    live.add(ref)
    const old = cache.get(ref)
    if (old?.pending || old?.until > Date.now()) continue
    const entry = { ...old, pending: true }
    cache.set(ref, entry)
    cx.spawn(async c => {
      try {
        const key = await repository({ machine, folder })
        if (cache.get(ref) !== entry) return
        cache.set(ref, { key, count: read(key).length, until: Date.now() + 300000 })
      } catch {
        // A disconnected remote isn't an empty list. Writes recheck the identity.
        if (cache.get(ref) === entry) cache.set(ref, { ...entry, pending: false, until: Date.now() + 30000 })
      }
      c.notify()
    })
  }
  for (const ref of cache.keys()) if (!live.has(ref)) cache.delete(ref)
}

export function ideaCount(v, row) {
  const ref = v.ideaTargets?.find(s => s.id === (row.targetId || row.id))?.ref
  return v.ideaCache?.get(ref)?.count || 0
}

function store(v, key, list) {
  const raw = JSON.stringify(list)
  if (!fits(raw)) throw Error('This project has reached its Ideas storage limit.')
  if (!v.ideasEnabled) localStorage.setItem(ENABLED, '1')
  if (list.length) localStorage.setItem(PREFIX + key, raw)
  else localStorage.removeItem(PREFIX + key)
  v.ideasEnabled = true
  for (const entry of v.ideaCache?.values() || []) if (entry.key === key) entry.count = list.length
}

export function openIdeas(v, row, mode = 'list') {
  if (mode === 'edit' && v.failedIdeas?.length) {
    const failed = v.failedIdeas[0]
    restoreDraft(v, failed)
    v.failedIdeas.shift()
    return
  }
  const id = row?.targetId || row?.id
  const choices = destinations(v, id)
  const target = choices.find(s => id ? s.id === id : s.active)
  if (mode !== 'template' && !choices.length) return warn('Open a visible project with a folder first.')
  if (id && !target) return warn('Project unavailable. Check its folder.')
  const key = v.ideaCache?.get(target?.ref)?.key
  if (mode === 'list' && !key) return warn('Project changed. Reopen Ideas.')
  try {
    const template = localStorage.getItem(TEMPLATE) ?? TOKEN
    const data = { mode, choices, space: target?.id, template, list: mode === 'list' ? read(key) : [] }
    show(v, data, key)
  } catch { warn('Could not read Ideas. No changes made.') }
}

function show(v, data, key) {
  openDialog(v, 'ideas', data, (reply, cx) => handle(v, reply, data, key, cx))
}

// Rebuild choices at recovery time. Never retarget a launch or overwrite a newer revision.
function restoreDraft(v, { space, key, original, draft, error, stale, changedRepo }) {
  const choices = destinations(v, space.id)
  const moved = changedRepo || !choices.some(s => s.id === space.id && s.ref === space.ref)
  const launch = !!draft.start
  const detached = moved || stale
  if (detached && launch) {
    // Keep the original destination visible for copying, but don't offer an unsafe retry.
    show(v, { mode: 'launch', choices: [space], space: space.id, list: [original], draft,
      copyOnly: true, error: 'Project or idea changed. Copy the prompt and reopen Ideas.' }, key)
    return
  }
  if (detached) {
    draft = { title: draft.title, description: draft.description }
    error = (original ? 'Save as a new idea. ' : '') + (moved ? 'Project changed. Choose a project.' : error)
  }
  show(v, { mode: launch ? 'launch' : 'edit', choices, space: moved ? undefined : space.id,
    list: draft.rev ? [original] : [], draft, error }, key)
}

function handle(v, reply, data, key, cx) {
  // Ideas dialogs submit only once. Release the list and invalidate duplicate replies.
  const dialog = v.dialog = { nonce: revision(), onReply() {} }
  if (reply.template != null) {
    try {
      if (templateProblem(reply.template)) return warn('Invalid template.')
      localStorage.setItem(TEMPLATE, reply.template)
    } catch { warn('Template not saved.') }
    return
  }
  const space = data.choices.find(s => s.id === reply.space)
  const original = data.list.find(i => i.rev === reply.rev)
  if (!space || (reply.rev && (!original || space.id !== data.space))) return warn('Project or idea changed.')
  // Only reopen before a tab has been requested, and never over a newer dialog.
  const retry = (error, changes = {}) => {
    if (reply.delete) return warn(error)
    const failed = { space, key, original, draft: reply, error, ...changes }
    if (v.dialog === dialog) return restoreDraft(v, failed)
    // Never replace a newer dialog. Failed drafts live in memory only, until next capture.
    v.failedIdeas ??= []
    v.failedIdeas.push(failed)
    warn(error + ' Open Capture idea to recover your draft.')
  }
  if (reply.start && v.launch) return retry('Another task is starting. Idea kept.')
  const job = reply.start ? { idea: true, index: 0, space: space.id, machine: space.machine, folder: space.folder } : null
  if (job) v.launch = job
  cx.spawn(async c => {
    try {
      const command = job && ideaCommand((await knownAgents({ on: space.machine })).find(p => p.key === reply.start), reply.prompt)
      if (job && (!command || !original)) throw Error('Agent unavailable.')
      const current = await repository(space)
      if (reply.rev && current !== key) {
        v.ideaCache?.delete(space.ref)
        if (job && v.launch === job) v.launch = null
        return retry('Repository changed. Reopen Ideas.', { changedRepo: true })
      }
      if (!destinations(v, space.id).some(s => s.id === space.id && s.ref === space.ref)) throw Error('Project changed.')
      const list = read(current)
      const at = list.findIndex(i => i.rev === reply.rev)
      if (original && at < 0) {
        if (job && v.launch === job) v.launch = null
        return retry('Idea changed.', { stale: true })
      }
      if (job) {
        job.commands = [command]
        job.complete = () => removeLaunched(v, current, original.rev)
        job.start = true
      } else if (reply.delete && original) {
        list.splice(at, 1)
        store(v, current, list)
      } else {
        const { title, description } = reply
        if (ideaProblem(title, description)) throw Error('Invalid idea.')
        const next = { title, description, rev: revision() }
        if (original) list[at] = next
        else list.unshift(next)
        store(v, current, list)
        v.ideaCache?.set(space.ref, { key: current, count: list.length, until: Date.now() + 300000 })
      }
    } catch (error) {
      if (job && v.launch === job) v.launch = null
      retry((job ? 'Not launched. ' : 'Not saved. ') + error.message)
    } finally { c.notify() }
  })
}

// Re-read at handoff: an edit replaces the revision, so an older launch cannot delete it.
function removeLaunched(v, key, rev) {
  try {
    const list = read(key)
    if (list.some(i => i.rev === rev)) store(v, key, list.filter(i => i.rev !== rev))
  } catch { warn('Task started, but the idea could not be removed.') }
}

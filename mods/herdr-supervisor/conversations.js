import { python } from './python.js'
import { agents, appHome, checking, layoutOptions, openOverlay, panes, spaces, terminals, terminalRows, writeTextFile } from 'herdr'
import { unlink } from 'fs/promises'
import { InputState, ScrollHandle } from 'gpui-base'
import { changeVisibility, tabLinks } from './archivedTabs.js'
import { snapshot, tabLabel } from './model.js'

// The sidebar passes itself so the dialog reads its current state.
export function openHistory(tab = undefined, sidebar = undefined) {
  sidebar?.flush?.()
  openOverlay({ mod: 'herdr-supervisor', kind: 'dialog', width: 0.81, height: 0.82, props: { history: { tab } } })
}

// Never pass raw command lines, environment, resume tokens or tool output to the reader.
function sessionId(provider, args) {
  if (!Array.isArray(args)) return
  const flag = provider === 'codex' ? 'resume' : '--resume'
  const at = args.indexOf(flag)
  const value = at > 0 ? args[at + 1] : args.find(a => a.startsWith(flag + '='))?.slice(flag.length + 1)
  if (/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(value)) return value
}

function excerpt(id) {
  const total = terminalRows(id, 0, 1)?.total
  if (!total) return
  const sample = terminalRows(id, Math.max(0, total - 128), Math.min(total, 128))
  if (sample?.total !== total) return
  return sample.rows.map(row => {
    const text = row.cells.map(cell => cell.text || ' ').join('')
    return row.wrapped ? text : text.trimEnd() + '\n'
  }).join('').trimEnd() || undefined
}

function agentInfo(i, tab, includeOutput) {
  const t = i.raw || {}, last = i.results[0]
  const previous = last?.codexCwd && (!i.raw || (t.program?.shell && !t.report?.app))
  const cwd = previous ? last.codexCwd : i.cwd || last?.codexCwd
  const app = previous ? 'codex' : t.report?.app || i.program?.key || i.app || 'unknown'
  const provider = String(app).toLowerCase().replace(/[- ]code$/, '').replace(/^github[- ]/, '')
  const remote = !!tab.space.machine || i.id.includes('/')
  return {
    id: i.id, parent: i.parent, name: i.name, provider, cwd, remote, ended: !!i.ended,
    title: previous ? last.title : i.terminalTitle || i.title || last?.title || '',
    completed: previous ? last.at : undefined,
    pid: t.foreground?.pid, session: previous ? undefined : sessionId(provider, t.foreground?.argv || t.argv),
    excerpt: includeOutput && !i.ended && !remote ? excerpt(i.id) : undefined,
  }
}

export function historyTabs(model, selected, includeOutput) {
  const tabs = new Map()
  for (const tab of model.tabs.values()) {
    const s = tab.space
    tabs.set(tab.id, {
      id: tab.id, name: tabLabel(tab), space: s.id, project: s.name, machine: s.machine || 'Local',
      path: s.location?.path || tab.preview?.cwd, agents: [],
    })
  }
  for (const i of model.items.values()) {
    const tab = tabs.get(i.tab)
    if (!i.agent || !tab) continue
    const include = includeOutput && (!selected || i.tab === selected)
    tab.agents.push(agentInfo(i, model.tabs.get(i.tab), include))
  }
  flagConflicts(tabs)
  return [...tabs.values()].filter(t => selected ? t.id === selected : t.agents.length)
}

function flagConflicts(tabs) {
  const seen = new Map()
  for (const tab of tabs.values()) {
    for (const a of tab.agents) {
      if (a.provider !== 'codex' || a.remote) continue
      const key = JSON.stringify([a.cwd, a.title.replace(/ \| [^|]*$/, '')])
      const other = seen.get(key)
      if (other) {
        if (!other.session) other.conflict = true
        if (!a.session) a.conflict = true
      }
      seen.set(key, a)
    }
  }
}

function currentTabs(v, request) {
  if (request.scope === 'Archived') return []
  // A separate model reads ended entries too. It never persists or acknowledges them.
  const data = { spaces: spaces(), panes: panes(), agents: agents(), terminals: terminals(), ready: false }
  const tabs = historyTabs(snapshot(data, v.load()), request.tab, v.includeOutput)
  if (request.op === 'preview' || request.op === 'save') {
    const links = tabLinks(data)
    for (const tab of tabs) tab.anchors = links.get(tab.id)?.anchors
  }
  return tabs
}

async function invoke(token = undefined) {
  const args = ['-I', '-B', appHome() + '/mods/herdr-supervisor/archive.py', appHome()]
  if (token) args.push(token)
  const result = await python(args, 30000)
  if (result.code !== 0) throw Error()
  return JSON.parse(result.stdout)
}

async function fetchHistory(request) {
  const { token, error } = await invoke()
  if (error) return { error }
  if (!/^[a-f0-9-]{36}$/.test(token)) throw Error()
  const path = appHome() + '/data/herdr-supervisor-history/' + token + '.request'
  await writeTextFile(path, JSON.stringify(request), null)
  try {
    return await invoke(token)
  } finally {
    // Normally consumed at startup by the helper. Also clean up after a launch failure.
    await unlink(path).catch(() => {})
  }
}

function send(v, cx, request, done) {
  if (v.busy || checking()) return
  if (request.scope !== 'Archived' && layoutOptions().conversations !== true) {
    v.error = 'Enable Local conversations in Settings → Look to access active sessions.'
    return
  }
  v.busy = true
  v.error = null
  cx.notify()
  cx.spawn(async c => {
    try {
      const tabs = currentTabs(v, request)
      const data = await fetchHistory({ ...request, tabs })
      if (data.error) {
        v.error = data.error
        return
      }
      if (request.op === 'save' && !verified(request, tabs[0], data)) {
        v.error = 'Could not verify the snapshot. Tab visibility was not changed.'
        return
      }
      if (request.op === 'save') v.error = changeVisibility(data.entries[0], true, tabs[0].anchors)
      done(data)
    } catch {
      v.error = 'History unavailable. Check local Python and storage, then refresh.'
    } finally {
      v.busy = false
      c.notify()
    }
  })
}

function verified(request, tab, data) {
  if (!tab || !data.saved || !request.digest || request.digest !== data.digest) return false
  return Array.isArray(data.entries) && data.entries.some(e => e.count > 0) &&
    data.entries.every(e => e.archive === data.saved && e.id === request.tab &&
      e.space === tab.space && e.machine === tab.machine)
}

export function refresh(v, cx, offset = 0, save = false) {
  const request = v.tab ? { op: save ? 'save' : 'preview', tab: v.tab, digest: v.list?.digest }
    : { op: 'search', scope: v.scope, archive: v.archive, query: v.input.value().trim(), offset }
  v.page = null
  v.list = null
  v.at = 0
  v.offset = offset
  v.query = request.query || ''
  send(v, cx, request, data => {
    v.list = data
    if (data.saved) v.saved = data.saved
    v.historyScroll?.scroll_to_item(0)
  })
}

export function readConversation(v, cx, entry, start = undefined) {
  if (!entry.count) return
  const { agent, archive } = entry
  send(v, cx, {
    op: 'read', tab: entry.id, space: entry.space, archive, scope: archive ? 'Archived' : 'Active',
    agent: agent.id, session: agent.session, source: agent.source, query: v.query, start,
  }, data => {
    v.page = data
    v.handle.focus()
  })
}

export function loadHistory(v, { tab }, cx, load) {
  v.load = load
  v.handle = cx.focus_handle()
  v.handle.focus()
  v.tab = tab
  v.archivesOnly = layoutOptions().conversations !== true
  v.scope = v.archivesOnly ? 'Archived' : 'All'
  v.historyScroll = ScrollHandle.new()
  v.input = InputState.new({ placeholder: 'Search messages, projects, tabs or agents' })
  v.input.on('submit', (_, c) => { if (!v.busy) { v.handle.focus(); refresh(v, c) } })
  v.input.on('focus', () => { v.editing = true })
  v.input.on('blur', () => { v.editing = false })
  refresh(v, cx)
}

export function deleteArchive(v, cx, entry) {
  if (!entry.archive || v.confirmDelete !== entry.archive) return
  v.confirmDelete = null
  const request = { op: 'delete', scope: 'Archived', archive: entry.archive, saved: entry.saved,
    tab: entry.id, space: entry.space }
  send(v, cx, request, data => {
    if (data.deleted !== entry.archive) {
      v.error = 'Could not verify deletion. Refresh the archive list.'
      return
    }
    v.list = v.page = v.saved = v.tab = v.archive = null
    v.scope = 'Archived'
    v.error = 'Snapshot deleted. Refresh to see remaining archives.'
  })
}

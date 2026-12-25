import { counted, translate } from './strings.js'
import { endedReply } from './history.js'
import { statusLabel, tabLabel } from './model.js'

// First occurrence order and SameValueZero, as with a Set.
function unique(...parts) {
  const out = []
  for (const part of parts) if (part && !out.includes(part)) out.push(part)
  return out
}
const join = (...parts) => unique(...parts).join(' · ')

// short() is pure and sees the same titles and paths on every render. Keep a bounded memo.
const shortened = new Map()

// Keep the distinguishing end of paths. Details retain the original values.
export function short(value, limit) {
  const raw = String(value || '')
  const key = limit + '\u0000' + raw
  let text = shortened.get(key)
  if (text === undefined) {
    if (shortened.size >= 500) shortened.clear()
    text = shorten(raw, limit)
    shortened.set(key, text)
  }
  return text
}

function shorten(raw, limit) {
  const text = raw.trim().replace(/\s+/g, ' ')
  // A string never has more characters than UTF-16 units.
  if (text.length <= limit) return text
  // Without surrogates each unit is one character, so slicing the string matches Array.from.
  const chars = /[\ud800-\udfff]/.test(text) ? Array.from(text) : text
  if (chars.length <= limit) return text
  const part = (start, end) => typeof chars === 'string' ? chars.slice(start, end) : chars.slice(start, end).join('')
  if (/^(?:[~/\\]|[a-z]:[\\/])/i.test(text)) return '…' + part(1 - limit)
  return part(0, limit - 7) + '…' + part(-6)
}

// Shorten a folder so that it still reads differently from the others: show where it first differs.
function apart(path, others) {
  const text = short(path, 28)
  if (!others.some(other => other !== path && short(other, 28) === text)) return text
  let at = 0
  for (const other of others) {
    if (other === path) continue
    let n = 0
    while (n < path.length && path[n] === other[n]) n++
    at = Math.max(at, n)
  }
  const from = Math.max(0, at - 12, path.lastIndexOf('/', at - 1))
  return '…' + path.slice(from, from + 26) + (from + 26 < path.length ? '…' : '')
}

/**
 * Destination labels. Same-named spaces get their folder, then the end of their ID.
 * @param {{id: string, name: string, machine?: string, path?: string}[]} list
 */
export function spaceLabels(list) {
  const labels = list.map(s => s.name + (s.machine ? ' · ' + s.machine : ''))
  const repeated = all => all.map(label => all.indexOf(label) !== all.lastIndexOf(label))
  const twins = repeated(labels)
  const names = labels.slice()
  list.forEach((s, n) => {
    if (!twins[n] || !s.path) return
    const others = list.filter((other, m) => names[m] === names[n] && other.path).map(other => other.path)
    labels[n] += ' · ' + apart(s.path, others)
  })
  repeated(labels).forEach((again, n) => { if (again) labels[n] += ' · ' + list[n].id.slice(-4) })
  return labels
}

// The whole path: callers wrap it, so two long paths never read alike.
export const startsIn = (v, folder) => translate(v, 'Starts in') + ' ' + folder

// A live done report can become idle independently of the saved review queue.
function activity(i, showCompletion = true) {
  if (!i.agent) return ''
  if (i.status === 'failed') return 'Failed'
  if (i.ended) return endedReply(i) ? 'Ended · Check last reply' : 'Ended · No linked output'
  if (i.liveStatus === 'done') return showCompletion ? 'Turn complete' : ''
  return statusLabel(i.status, i.waitKind)
}

function tabInfo(i, model) {
  const pane = i.preview
  const item = model.items.get(pane?.terminal)
  const app = pane?.mod ? 'Panel' : item?.app || (item?.agent ? 'Agent' : pane?.terminal && 'Terminal')
  const preview = item?.customName || pane?.name || item?.title || pane?.title || item?.cwd || pane?.mod
  return {
    title: tabLabel(i), kind: 'Task', preview, app,
    path: pane?.cwd, titles: [item?.title, pane?.title],
  }
}

function info(i, model) {
  if (i.kind === 'tab') return tabInfo(i, model)
  if (i.kind === 'space') return { title: i.name, kind: 'Space', path: i.location?.path, preview: undefined, app: undefined }
  const title = i.role || i.customName || i.title || i.name
  const type = i.ended ? 'Session' : i.pane ? 'Pane' : 'Sub-agent'
  const preview = i.title && i.title !== title ? i.title : i.cwd
  const app = i.app || (i.agent ? 'Agent' : 'Terminal')
  return {
    title, kind: type, app, preview,
    path: i.cwd, titles: [i.title, i.terminalTitle],
  }
}

// Deduplicate the original fields before composing labels. A breadcrumb or
// prejoined project string would reintroduce the same space, tab and folder.
function information(data, space, item, v) {
  const location = space?.location
  const path = data.path || location?.path
  const titles = unique(data.title, data.activity, item.modelName, data.preview, ...(data.titles || []))
  const names = titles.filter((s) => s !== path)
  const context = [data.kind, data.app, translate(v, activity(item)), location?.machine]
  const meta = join(...context.filter((s) => !titles.includes(s))) + (item.suffix || '')
  const separatePath = path && !names.some((s) => s.endsWith(' ' + path))
  const lines = unique(...names, space?.name, separatePath && path, meta)
  const brief = names.slice(0, 2).map((s) => {
    if (!path || !s.endsWith(' ' + path)) return s
    return s.slice(0, -path.length).replace(/[ ·—|]+$/, '')
  })
  const summary = unique(...[...brief, path, meta].map((s) => short(s, 56)))
  return { summary, lines, hint: lines.join(' · ') }
}

// Supervise() refreshes these on every render. Everything else is fixed for one model.
const liveFields = (i) => [i.role, i.activity, i.modelName].join('\u0000')

/** @param {any} [v] whose language the status words are in */
export function describe(i, model, v = {}) {
  const key = liveFields(i) + '\u0000' + v.options?.language
  const cached = model.labels?.get(i)
  if (cached?.key === key) return cached.value
  const value = label(i, model, v)
  model.labels?.set(i, { key, value })
  return value
}

function label(i, model, v) {
  const space = i.kind === 'space' ? i : i.space || model.tabs.get(i.tab)?.space
  const data = info(i, model)
  // Pi reports the task alone but may append the working folder to the title.
  data.activity = i.activity
  if (i.activity && data.title.startsWith('π - ')) {
    const task = 'π - ' + i.activity
    const folder = i.cwd?.split(/[\\/]/).filter(Boolean).pop()
    if (data.title === task || (folder && data.title === task + ' - ' + folder)) data.activity = ''
  }
  const project = join(space?.name, space?.location?.machine, space?.location?.path)
  const uniqueTitle = i.role || i.agent && i.title && !i.customName
  const title = data.title + (uniqueTitle ? '' : i.suffix || '')
  const type = join(data.kind, data.app)
  return { ...data, title, type, project, ...information(data, space, i, v) }
}

function relation(model, r) {
  if (r.alias) return ' ↗ ' + tabLabel(model.tabs.get(r.i.tab))
  const parent = model.items.get(r.i.parent)
  return !r.group && parent && parent.tab !== r.i.tab ? ' ← ' + parent.name : ''
}

function details(v, r, data, age, limit) {
  const i = r.i, detailed = v.options.density === 'detailed'
  if (i.hidden) {
    const n = i.children.length
    const tabs = counted(v, n, 'task', 'tasks')
    const preview = r.previewTab && (v.query || r.previewTab.named) ? tabLabel(r.previewTab) : ''
    return [join(i.machine, short(data.path, limit)), join(tabs, short(preview, limit))]
  }
  if (i.kind === 'space')
    return detailed || v.query ? [join(i.location?.machine, short(data.path, limit))] : []
  const preview = short(data.preview, Math.max(12, limit - (data.app?.length || 0) - 2))
  if (i.kind === 'tab' && tabLabel(i) === i.name && !detailed && !v.query) return []
  if (!i.agent) return [join(data.app, preview)]
  const lines = [join(translate(v, activity(i)), detailed && age, i.app)]
  if ((i.customName && data.preview === i.title) || (v.query && !r.group)) lines.push(short(data.preview, limit))
  if (r.group) lines.push(i.crumb)
  return lines
}

export function rowText(v, r, age) {
  const data = describe(r.i, v.model, v)
  const result = baseText(v, r, data, age)
  if (r.task) {
    // An ordinary shell has no conversation yet. Never save its title as the task name.
    const i = r.i, title = i.title?.trim()
    const meaningful = i.agent && title && title !== i.id && title !== i.app && title !== i.cwd
    if (!i.customName && !i.role && !meaningful) result.title = tabLabel(r.task)
    result.info = { ...data, hint: join(tabLabel(r.task), data.hint) }
  }
  if (!r.i.agent) return result
  const { activity } = data
  const { modelName, quiet } = r.i
  if (activity && activity !== data.title && !result.details.includes(activity) && v.options.density !== 'compact')
    result.details.splice(1, 0, activity)
  if (r.i.postponed) result.details.push('Snoozed')
  if (modelName && v.options.density === 'detailed') result.details.push(modelName)
  if (quiet) result.details.push('No reported change · ' + v.options.quiet_minutes + 'm+')
  if (r.group && v.options.density !== 'detailed') result.elapsed = age
  if (r.i.status === 'blocked' && v.options.density !== 'detailed' && (v.narrow || r.i.newReply))
    result.details[0] = join(result.details[0], age)
  return result
}

export function watchdeskTree(v) {
  return v.state.page === 'Spaces' && v.options.density === 'watchdesk' && !v.query
}

function baseText(v, r, data, age) {
  if (watchdeskTree(v)) {
    if (r.i.kind === 'tab') {
      const preview = r.branch && !r.closed ? '' : join(data.app, data.preview)
      return { title: data.title, details: preview ? [preview] : [], info: data, elapsed: undefined }
    }
    if (!r.i.kind && !r.i.ended) return treeItem(v, r, data, age)
  }
  const limit = v.wide ? 48 : v.narrow ? 18 : 30
  const lines = details(v, r, data, age, limit).filter(Boolean)
  // Let the row truncate a Pi title at the edge rather than cutting the task in half.
  const keepTask = r.i.activity && !data.activity
  let title = (keepTask ? data.title : short(data.title, limit)) + relation(v.model, r)
  if (r.i.kind === 'tab' && !v.narrow && v.options.density !== 'detailed' && !v.query)
    title = join(title, lines.shift())
  return { title, details: lines, info: data, elapsed: undefined }
}

function treeItem(v, r, data, age) {
  const i = r.i
  const helper = i.parent && !i.pane
  const terminal = i.customName || i.app || i.name
  const name = i.role ? i.role : helper ? i.name : i.agent ? data.title : terminal + (i.suffix || '')
  // Keep completion in the title card and accessible hint, not a second line
  // that reappears after reading. Aliases have no Done badge of their own.
  const label = i.agent && (i.status !== 'idle' || i.liveStatus === 'done') ? activity(i, !!r.alias) : ''
  const status = label && translate(v, label)
  const elapsed = i.agent && (!helper || i.status === 'blocked') ? age : ''
  return { title: name + relation(v.model, r), details: status ? [status] : [], info: data, elapsed }
}

import { attention, statusLabel, tabLabel } from './model.js'

const clean = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 240) : ''
const eventKey = i => [i.status, i.waitKind, i.newReply, i.raw?.turn, i.since, i.raw?.created_ms].join(':')
const identity = i => [i.id, i.tab, i.raw?.created_ms].join(':')
export const spaceOf = (v, i) => v.model.tabs.get(i.tab)?.space
export const roleKey = i => JSON.stringify([i.tab, i.pane || i.id, i.pane ? '' : i.raw?.created_ms])
// The role a team gave this pane, known before its program reports. Only for that program:
// a shell left by an exited agent keeps none.
export const programRole = (state, i) => {
  const saved = !i.kind && state.roles?.[roleKey(i)]
  return saved && saved.key && saved.key === i.program?.key ? saved : undefined
}
export const projectKey = i => i?.location?.key || i?.id
export const snoozed = (state, i, now = Date.now()) => {
  const s = state.snoozes?.[i.id]
  return s?.until > now && s.key === eventKey(i) && s.since === i.since
}

export const priority = i => i.status === 'failed' ? 2 : i.waitKind === 'question' ? 0 : 1

export function requests(v) {
  return v.model.agents.filter(i => attention(i.status) && !snoozed(v.state, i))
    .sort((a,b) => priority(a) - priority(b) || a.since - b.since || a.id.localeCompare(b.id))
}

function annotate(v, i, now) {
  const t = i.raw
  const report = t?.report
  const current = report && report.state === t.status && (t.status === i.status || t.status === 'error' && i.status === 'failed')
  i.activity = current && !i.ended ? clean(report.msg) || clean(report.task) : ''
  i.modelName = clean(report?.model)
  i.postponed = snoozed(v.state, i, now)
  // The model can be reused between renders, so a removed role must clear its fields.
  const role = v.state.roles?.[roleKey(i)]
  i.role = role?.name
  i.tone = role?.tone
  i.aliases = role ? [i.name, role.name] : undefined
  const minutes = Number(v.options.quiet_minutes)
  const stamp = [i.activity, i.terminalTitle, i.since, t?.turn, t?.status_ms].join('|')
  const old = v.activity.get(identity(i))
  const since = old?.stamp === stamp ? old.since : now
  i.quiet = minutes > 0 && i.status === 'working' && now - since >= minutes * 60000
  return { stamp, since }
}

function log(v, i, now) {
  const journal = v.state.journal ??= []
  const status = i.ended && i.status !== 'failed' ? 'Ended' : i.newReply ? 'Done' : statusLabel(i.status, i.waitKind)
  const tab = v.model.tabs.get(i.tab)
  const mission = tab ? tab.space.name + ' / ' + tabLabel(tab) : i.crumb
  journal.unshift({ mission, at: now, id: i.id, tab: i.tab, name: i.role || i.name, context: i.crumb, status })
  if (journal.length > 100) journal.length = 100
}

export function supervise(v, now = Date.now()) {
  const next = new Map(), activity = new Map(), changed = []
  if (v.options.journal === false) delete v.state.journal
  v.activity ??= new Map()
  // A signed-out or starting agent has no status yet.
  for (const i of v.model.items.values()) {
    if (i.agent || i.kind) continue
    const role = programRole(v.state, i)
    i.role = role?.name
    i.tone = role?.tone
  }
  for (const i of v.model.agents) {
    const id = identity(i)
    activity.set(id, annotate(v, i, now))
    const key = eventKey(i) + ':' + !!i.ended + ':' + i.postponed
    next.set(id, key)
    if (!v.events || v.events.get(id) === key) continue
    if (v.options.journal !== false && !i.postponed) log(v, i, now)
    const muted = v.state.muted?.[projectKey(spaceOf(v, i))]
    if (attention(i.status) && !muted && !snoozed(v.state, i, now)) changed.push(i)
  }
  v.activity = activity
  v.events = next
  v.inboxCount = v.model.agents.filter(i => !snoozed(v.state, i, now) && (attention(i.status) || i.newReply)).length
  return changed
}

export function alertText(i) {
  const age = Math.floor((Date.now() - i.since) / 60000)
  return [i.crumb, i.role || i.name, statusLabel(i.status, i.waitKind), age > 0 ? age + 'm' : 'now'].filter(Boolean).join(' · ')
}

export function selectedProject(v) {
  return v.state.concentrate && v.model.roots.find(s =>
    projectKey(s) === v.state.concentrate && !v.state.hiddenSpaces.includes(s.id))
}

export function matchesFilter(i, query, fields, state) {
  return query.toLowerCase().trim().split(/\s+/).every(word => {
    if (word === 'is:pinned') return !!state.pins[i.id] || i.nativePin === true
    if (word === 'is:quiet') return i.quiet
    if (word === 'is:waiting') return i.status === 'blocked'
    // Detached agents can carry an old unread reply while actively working.
    if (word === 'is:done') return i.status === 'idle' && (i.newReply || i.unread)
    if (word === 'is:idle') return i.status === 'idle' && !i.ended && !i.newReply && !i.unread
    if (word.startsWith('is:')) return i.status === word.slice(3)
    if (word.startsWith('role:')) return i.role?.toLowerCase().includes(word.slice(5))
    return fields.some(field => typeof field === 'string' && field.toLowerCase().includes(word))
  })
}

export function toggleSnooze(v, i, now = Date.now()) {
  const items = v.state.snoozes ??= {}
  if (snoozed(v.state, i, now)) delete items[i.id]
  else items[i.id] = { key: eventKey(i), since: i.since, until: now + 600000 }
}

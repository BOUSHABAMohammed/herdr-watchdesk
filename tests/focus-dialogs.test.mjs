import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { calls, mountDialog, pane, reset, settle, timer, View } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { withGuides } = await import('../mods/herdr-watchdesk/rows.js')
const { inboxAction } = await import('../mods/herdr-watchdesk/ui.js')
const { cleanTeam, MAX_ROLES, TEXT_LIMIT } = await import('../mods/herdr-watchdesk/teams.js')
const { startProblem } = await import('../mods/herdr-watchdesk/teamsDialog.js')
const { spaceLabels } = await import('../mods/herdr-watchdesk/presentation.js')
const { openSettings } = await import('../mods/herdr-watchdesk/actions.js')
const { shownFolder } = await import('../mods/herdr-watchdesk/projects.js')
const { menuKey } = await import('../mods/herdr-watchdesk/actions.js')

let v, focused, pending
const cx = { timer, notify() {}, stop_propagation() {}, spawn(fn) { pending = fn(cx) },
  focus_handle: () => ({ focus() {}, is_focused: () => focused }) }
const agent = (address, status, kind) => ({ address, status, turn: 1, status_ms: 100, title: 'Task ' + address,
  program: { agent: true, key: 'codex', name: 'Codex' }, report: { state: status, kind } })
const render = () => v.render(cx)
const all = el => typeof el === 'string' ? [] : [el, ...el.childNodes.flatMap(all)]
const get = id => all(render()).find(el => el.elementId === id)
const key = (key, extra = {}) => render().keydown({ key, modifiers: {}, ...extra }, cx)
const row = id => { render(); return get('row' + v.list.findIndex(r => r.id === id)) }
const select = id => { render(); v.at = v.list.findIndex(r => r.id === id) }
const dialog = () => mountDialog(Focus, v, cx)

beforeEach(() => {
  focused = true
  reset({
    options: { empty: true, shells: true, helpers: true, counts: true, guides: true, row_actions: 'hover' },
    machines: [{ name: null, layout: 'ready' }],
    spaces: [
      { id: 's', name: 'Store', active: true, tabs: [{ id: 't', name: '1', active: true }, { id: 'u', name: '2' }] },
      { id: 'far', name: 'Remote', machine: 'box', tabs: [] },
    ],
    panes: [{ tab: 't', pane: 'p', terminal: 'a', focused: true }, { tab: 'u', pane: 'q', terminal: 'b' }],
    terminals: [agent('a', 'working'), agent('b', 'done')],
  })
  pane.available = [
    { key: 'claude', name: 'Claude Code', installed: true, run: ['claude'] },
    { key: 'codex', name: 'Codex', installed: true, run: ['codex', '--no-daemon'] },
    { key: 'pi', name: 'Pi', installed: true, run: ['pi'] },
    { key: 'gone', name: 'Gone', installed: false, run: ['gone'] },
  ]
  v = new Focus()
  v.init({}, cx)
  render()
})

test('tree lines continue through nested rows to the last sibling and stop at the next space', () => {
  const list = withGuides([0, 1, 2, 2, 1, 2, 0, 1].map(depth => ({ depth })))
  assert.deepEqual(list.map(r => r.guides.slice(1)), [
    [], [true], [true, true], [true, false], [false], [false, false], [], [false],
  ])
  focused = false // The keyboard outline is another plain element.
  v.state.folds = { s: false, t: false, u: false }
  // Spacer, elbow, then one full-height line where the trunk goes on.
  const lines = id => row(id).childNodes.filter(el => el.childNodes?.length === 0 && typeof el.elementId !== 'string').length
  const [first, last] = [lines('t'), lines('u')]
  assert.equal(first, last + 1, 'only the first tab carries the line on')
  pane.options.guides = false
  assert.equal(lines('t'), lines('u'))
})

test('hovering adds buttons before the badge, never after it or in place of it', () => {
  v.state.folds.s = true
  const ids = () => row('s').childNodes.map(el => el.elementId).filter(id => typeof id === 'string')
  focused = false
  const before = ids()
  row('s').hoverChange(true, cx)
  const after = ids()
  assert.equal(before.at(-1), 'new-reply-s')
  assert.equal(after.at(-1), 'new-reply-s')
  assert.deepEqual(after.filter(id => !before.includes(id)), ['new-tab-s', 'close-space-s', 'project-menu-s'])
})

test('hover keeps the Ideas button anchored beside the unread badge', () => {
  focused = false
  v.state.folds.s = true
  v.ideaTargets = [{ id: 's', ref: 'repo' }]
  v.ideaCache = new Map([['repo', { count: 2 }]])
  const ids = () => row('s').childNodes.map(el => el.elementId).filter(id => typeof id === 'string')
  const before = ids()
  assert.deepEqual(before.slice(-2), ['ideas-s', 'new-reply-s'])
  row('s').hoverChange(true, cx)
  const after = ids()
  assert.deepEqual(after.slice(after.indexOf('ideas-s')), before.slice(-2))
  assert.ok(after.includes('new-tab-s') && after.includes('close-space-s'))
  row('s').hoverChange(false, cx)
  assert.deepEqual(ids(), before)
})

test('a badge opens the unread agent once and does not activate the row', () => {
  v.state.folds.s = true
  get('new-reply-s').click({ click_count: 1 }, cx)
  get('new-reply-s').click({ click_count: 2 }, cx)
  assert.deepEqual(calls, [['pane.focus', { pane: 'q' }]])
})

test('Inbox offers a reply only for a question and nothing for finished work', () => {
  const act = (status, waitKind, extra) => inboxAction({ agent: true, status, waitKind, ...extra })
  assert.equal(act('blocked', 'question'), 'Quick reply')
  assert.equal(act('blocked', 'permission'), 'Review')
  assert.equal(act('blocked'), 'Inspect')
  assert.equal(act('failed'), 'Inspect')
  assert.equal(act('idle', undefined, { newReply: true }), undefined)
  assert.equal(act('blocked', 'question', { ended: true }), undefined)
  v.change('Inbox')
  assert.ok(row('b'))
  assert.equal(get('reply-b'), undefined)
})

test('letters printed in an open row menu run that action once', () => {
  select('u')
  row('u').rightDown({}, cx)
  key('p', { is_held: true })
  assert.equal(v.menu, 'u')
  key('p', { modifiers: { platform: true } })
  assert.equal(v.menu, 'u')
  key('p')
  assert.equal(v.state.pins.u, true)
  assert.equal(v.menu, null)
  row('u').rightDown({}, cx)
  key('r')
  assert.deepEqual(calls, [['tab.rename', { id: 'u' }]])
})

test('P ignores held and modified presses', () => {
  select('u')
  key('p', { is_held: true })
  key('p', { modifiers: { platform: true } })
  key('p', { modifiers: { shift: true } })
  assert.equal(v.state.pins.u, undefined)
  key('p')
  assert.equal(v.state.pins.u, true)
})

test('shortcut hints appear only while the sidebar has the keyboard', () => {
  pane.options.row_actions = 'always'
  select('s')
  assert.match(get('new-tab-s').hint, / · T$/)
  focused = false
  assert.doesNotMatch(get('new-tab-s').hint, / · T$/)
  assert.doesNotMatch(get('close-tab-u').hint, / · X$/)
})

test('? lists shortcuts and / still searches', () => {
  key('/', { modifiers: { shift: true } })
  assert.equal(dialog().spec.props.dialog.kind, 'shortcuts')
  calls.length = 0
  key('/')
  assert.deepEqual(calls, [])
})

test('a team is created, edited and deleted from one centered dialog', async () => {
  v.change('Teams')
  get('manage-teams').click({}, cx)
  const d = dialog()
  assert.equal(d.spec.kind, 'dialog')
  await pending
  d.click('new-team')
  d.click('save-team')
  assert.match(d.copy.error, /name/)
  d.copy.draft.name.set_value('Crew. "A" & é')
  d.click('save-team')
  assert.match(d.copy.error, /program/)
  assert.equal(d.get('program-0-gone'), undefined)
  d.click('program-0-claude')
  d.click('add-member')
  d.click('program-1-codex')
  d.copy.draft.members[1].name.set_value('Reviewer')
  d.copy.draft.members[1].instructions.set_value('Check a.b\nThen stop.')
  d.click('save-team')
  const [team] = v.state.teams
  assert.equal(team.name, 'Crew. "A" & é')
  assert.deepEqual(team.roles, [
    { key: 'claude', name: 'Claude Code', tone: 'default' },
    { key: 'codex', name: 'Reviewer', tone: 'default', instructions: 'Check a.b\nThen stop.' },
  ])
  d.click('edit-team')
  d.click('remove-member-0')
  d.key('escape')
  assert.equal(v.state.teams[0].roles.length, 2, 'Escape leaves the editor without saving')
  assert.ok(d.get('teams'))
  d.click('edit-team')
  d.click('remove-member-0')
  d.click('save-team')
  assert.equal(v.state.teams.length, 1)
  assert.deepEqual(v.state.teams[0].roles.map(r => r.name), ['Reviewer'])
  d.click('delete-team')
  assert.equal(v.state.teams.length, 1, 'the first click only asks')
  d.click('delete-team')
  assert.deepEqual(v.state.teams, [])
})

test('Start is blocked with a reason until the team can run on the chosen machine', async () => {
  const programs = { list: pane.available }
  const team = (...roles) => ({ roles })
  assert.equal(startProblem(programs, team({ key: 'claude', name: 'A' }), 'task'), undefined)
  assert.match(startProblem(programs, team({ key: 'gone', name: 'A' })), /Not installed.*gone/)
  assert.match(startProblem(programs, team({ key: 'pi', name: 'Pal' }), 'task'), /Pal/)
  assert.equal(startProblem(programs, team({ key: 'pi', name: 'Pal' }), ''), undefined)
  assert.match(startProblem({ loading: true }, team()), /Checking/)
  assert.match(startProblem({ error: true }, team()), /Could not/)
  v.state.teams = [{ name: 'Old', roles: [{ key: 'gone', name: 'A' }] }]
  get('row0').rightDown({}, cx)
  get('action-Start team…').click({}, cx)
  const d = dialog()
  await pending
  d.click('start-team')
  assert.ok(!v.launch)
  assert.ok(v.state.teams[0].id, 'teams saved by older versions get an ID')
  d.click('space-far')
  await pending
  assert.deepEqual(calls.filter(([name]) => name === 'knownAgents').at(-1)[1], { on: 'box' })
})

test('unusable or outdated dialog replies change nothing', () => {
  const role = { key: 'codex', name: 'A' }
  assert.equal(cleanTeam({ id: 'x', name: ' ', roles: [role] }), undefined)
  assert.equal(cleanTeam({ id: 'x', name: 'T', roles: [] }), undefined)
  assert.equal(cleanTeam({ id: 'x', name: 'T', roles: [{ name: 'A' }] }), undefined)
  // MAX_ROLES only limits the editor's Add button. Larger saved or imported teams stay usable.
  assert.equal(cleanTeam({ id: 'x', name: 'T', roles: Array(MAX_ROLES + 1).fill(role) }).roles.length, MAX_ROLES + 1)
  assert.equal(cleanTeam({ id: 'x', name: 'T', roles: Array(51).fill(role) }), undefined)
  get('manage-teams') // Spaces page: no bar
  v.change('Teams')
  get('manage-teams').click({}, cx)
  const old = v.dialog.nonce
  get('manage-teams').click({}, cx)
  const send = data => v.command('dialog:' + encodeURIComponent(JSON.stringify(data)), cx)
  send({ nonce: old, save: { id: 'x', name: 'T', roles: [role] } })
  v.command('dialog:%', cx)
  v.command('dialog:null', cx)
  assert.deepEqual(v.state.teams, [])
  send({ nonce: v.dialog.nonce, save: { id: 'x', name: 'T', roles: [role] } })
  assert.equal(v.state.teams.length, 1)
  send({ nonce: v.dialog.nonce, start: 'x', space: 'missing' })
  assert.ok(!v.launch)
  assert.equal(named('notify').at(-1)[1].title, 'Team not started')
})

test('a role shows before the agent reports any status', () => {
  pane.terminals[1] = { address: 'b', program: { key: 'claude', name: 'Claude Code', agent: false } }
  v.state.roles = { '["u","q",""]': { name: 'Lead', tone: 'accent', key: 'claude' } }
  delete v.state.records.b // No finished turn, so this is not yet an agent row.
  v.state.folds.u = false
  const text = el => typeof el === 'string' ? el : el.childNodes.map(text).join(' ')
  assert.match(text(row('b')), /Lead/)
})

test('folds of closed tabs are dropped only once every machine has loaded', () => {
  v.state.folds = { t: true, old: true, 'team:old': true, 'team:t': true, 'group:done': true }
  pane.machines[0].layout = 'loading'
  pane.terminals[0].title = 'changed'
  render()
  assert.ok('old' in v.state.folds)
  pane.machines[0].layout = 'ready'
  render()
  assert.deepEqual(Object.keys(v.state.folds).sort(), ['group:done', 't', 'team:t'])
  settle(cx)
})

// Like the dialog, a Start carries the team it showed: the current one unless given.
const send = (data, nonce = v.dialog?.nonce) =>
  v.command('dialog:' + encodeURIComponent(JSON.stringify({
    team: data.start && v.state.teams.find(t => t.id === data.start), ...data, nonce })), cx)
const named = name => calls.filter(([n]) => n === name)
const toasts = () => named('notify').map(c => c[1].title)
const teamsDialog = async () => {
  v.change('Teams')
  get('manage-teams').click({}, cx)
  const d = dialog()
  await pending
  return d
}
const long = 'x'.repeat(TEXT_LIMIT)

test('long instructions and tasks are refused visibly, never cut', async () => {
  const d = await teamsDialog()
  d.click('new-team')
  d.copy.draft.name.set_value('n'.repeat(61))
  d.click('program-0-claude')
  d.click('save-team')
  assert.match(d.copy.error, /team name/)
  d.copy.draft.name.set_value('Crew')
  d.copy.draft.members[0].name.set_value('r'.repeat(61))
  d.click('save-team')
  assert.match(d.copy.error, /role names/)
  d.copy.draft.members[0].name.set_value('Lead')
  d.copy.draft.members[0].instructions.set_value(long + 'y')
  d.click('save-team')
  assert.match(d.copy.error, /instructions/)
  assert.deepEqual(v.state.teams, [])
  d.copy.draft.members[0].instructions.set_value(long)
  d.click('save-team')
  assert.equal(v.state.teams[0].roles[0].instructions, long)

  send({ save: { ...v.state.teams[0], roles: [{ key: 'claude', instructions: long + 'y' }] } })
  assert.equal(v.state.teams[0].roles[0].instructions, long)
  d.copy.task.set_value(long + 'y')
  assert.match(startProblem({ list: pane.available }, v.state.teams[0], long + 'y'), /task/)
  d.click('start-team')
  assert.ok(!v.launch)
  send({ start: v.state.teams[0].id, space: 's', task: long + 'y' })
  assert.ok(!v.launch)
  assert.deepEqual(toasts(), ['Team not saved', 'Team not started'])
})

test('an older team over the limits stays intact and starts without an edit', async () => {
  const instructions = long + ' END'
  v.state.teams = [{ id: 'old', name: 'n'.repeat(80), roles: Array(9).fill({ key: 'claude', name: 'A', instructions }) }]
  const d = await teamsDialog()
  d.click('start-team')
  await pending
  assert.equal(v.launch.commands.length, 9)
  assert.ok(v.launch.commands[8].at(-1).endsWith(' END'))
  assert.equal(v.state.teams[0].roles[0].instructions, instructions)
})

test('a team of more than eight agents can be edited, saved and started', async () => {
  v.state.teams = [{ id: 'big', name: 'Big', roles: Array(MAX_ROLES + 1).fill({ key: 'claude', name: 'A' }) }]
  const d = await teamsDialog()
  d.click('edit-team')
  assert.equal(d.get('add-member'), undefined)
  d.copy.draft.name.set_value('Bigger')
  d.click('save-team')
  assert.equal(v.state.teams[0].name, 'Bigger')
  assert.equal(v.state.teams[0].roles.length, 9)
  d.click('start-team')
  await pending
  assert.equal(v.launch.commands.length, 9)
})

test('Save as team imports every agent of the tab', async () => {
  for (let n = 0; n < 9; n++) {
    pane.panes.push({ tab: 't', pane: 'p' + n, terminal: 'x' + n })
    pane.terminals.push(agent('x' + n, 'working'))
  }
  get('row' + (render(), v.list.findIndex(r => r.id === 't'))).rightDown({}, cx)
  get('action-Save as team…').click({}, cx)
  const d = dialog()
  await pending
  assert.equal(d.copy.draft.members.length, 10)
  d.click('save-team')
  assert.equal(v.state.teams[0].roles.length, 10)
})

test('a Start, a picked row or a role is never run twice', async () => {
  v.state.teams = [{ id: 'x', name: 'T', roles: [{ key: 'claude', name: 'A' }] }]
  await teamsDialog()
  const nonce = v.dialog.nonce
  send({ delete: 'none' })
  send({ delete: 'none' })
  assert.ok(v.dialog, 'saves and deletes keep the dialog')
  send({ start: 'x', space: 's', task: '' }, nonce)
  await pending
  v.launch = null // The first launch is over.
  send({ start: 'x', space: 's', task: '' }, nonce)
  assert.equal(v.launch, null)
  assert.deepEqual(toasts(), [])
})

test('Start enables again once the task is cleared', async () => {
  v.state.teams = [{ id: 'x', name: 'T', roles: [{ key: 'pi', name: 'Pal' }] }]
  const d = await teamsDialog()
  let redraws = 0
  const change = value => {
    d.copy.task.set_value(value)
    d.copy.task.fire('change', { notify: () => redraws++ })
  }
  change('do it')
  d.click('start-team')
  assert.ok(!d.copy.finished)
  change('')
  assert.equal(redraws, 2)
  d.click('start-team')
  assert.ok(d.copy.finished)
})

function roleDialog() {
  v.state.folds.u = false
  row('b').rightDown({}, cx)
  get('action-Role or alias…').click({}, cx)
  return dialog()
}

test('a role reply is validated before anything is written', () => {
  const key = '["u","q",""]'
  v.state.roles = { [key]: { name: 'Lead', tone: 'accent' } }
  for (const reply of [{}, { role: 5, tone: 'default' }, { role: 'r'.repeat(61), tone: 'default' }, { role: 'A', tone: 'pink' }]) {
    roleDialog()
    calls.length = 0
    send(reply)
    assert.deepEqual(v.state.roles[key], { name: 'Lead', tone: 'accent' }, JSON.stringify(reply))
    if ('role' in reply) assert.deepEqual(toasts(), ['Role not saved'])
  }
  const d = roleDialog()
  d.copy.input.set_value('r'.repeat(61))
  d.click('apply-role')
  assert.match(d.copy.error, /60/)
  assert.ok(!d.copy.finished)
  d.click('clear-role')
  assert.equal(v.state.roles[key], undefined)
})

test('a role is not given to a terminal that replaced the agent', () => {
  for (const replace of [
    () => { pane.panes[1] = { tab: 'u', pane: 'q', terminal: 'z' } },
    () => { pane.terminals[1] = { ...pane.terminals[1], created_ms: 999 } },
  ]) {
    const d = roleDialog()
    d.copy.input.set_value('Lead')
    replace()
    calls.length = 0
    d.click('apply-role')
    assert.deepEqual(v.state.roles ?? {}, {})
    assert.deepEqual(toasts(), ['Role not saved'])
    pane.panes[1] = { tab: 'u', pane: 'q', terminal: 'b' }
    render()
  }
})

test('a badge ignores a pane that changed occupants since it was drawn', () => {
  v.state.folds.s = true
  for (const replace of [
    () => { pane.panes[1] = { tab: 'u', pane: 'q', terminal: 'z' } },
    () => { pane.panes[1] = { tab: 'u', pane: 'q', terminal: 'b' }; pane.terminals[1] = { ...pane.terminals[1], created_ms: 999 } },
  ]) {
    const badge = get('new-reply-s')
    replace()
    badge.click({ click_count: 1 }, cx)
    assert.deepEqual(calls, [])
    pane.panes[1] = { tab: 'u', pane: 'q', terminal: 'b' }
    pane.terminals[1] = agent('b', 'done')
    render()
  }
})

test('Clear activity keeps events that arrived after the dialog opened', () => {
  v.change('Inbox')
  v.state.journal = [{ at: 1, id: 'a', tab: 't', name: 'Old', context: 'Store', status: 'Done' }]
  get('journal').click({}, cx)
  const d = dialog()
  const late = { at: Date.now() + 1, id: 'late', tab: 't', name: 'Late', context: 'Store', status: 'Needs input' }
  v.state.journal.unshift(late)
  d.click('clear-log')
  assert.deepEqual(v.state.journal, [late])
})

test('destinations with the same name are told apart by folder, then ID', async () => {
  pane.spaces = [
    { id: 'aaaa1111', name: 'App', folder: '/work/one', active: true, tabs: [] },
    { id: 'bbbb2222', name: 'App', folder: '/work/two', tabs: [] },
    { id: 'cccc3333', name: 'App', folder: '/work/two', tabs: [] },
    { id: 'dddd4444', name: 'Solo', folder: '/work/two', tabs: [] },
  ]
  pane.panes = []
  render()
  v.state.teams = [{ id: 'x', name: 'T', roles: [{ key: 'claude', name: 'A' }] }]
  const d = await teamsDialog()
  assert.deepEqual(d.spec.props.dialog.spaces.map(s => s.label),
    ['App · /work/one', 'App · /work/two · 2222', 'App · /work/two · 3333', 'Solo'])
  assert.equal(d.get('space-aaaa1111').accessible, 'App · /work/one')
})

test('Next advertises N only while the sidebar has the keyboard', () => {
  v.change('Inbox')
  assert.equal(get('next-request').accessible, 'Next · N')
  focused = false
  assert.equal(get('next-request').accessible, 'Next')
  v.options.language = 'fr'
  assert.equal(get('next-request').accessible, 'Suivant')
  focused = true
  assert.equal(get('next-request').accessible, 'Suivant · N')
})

// Local, live terminals and two more spaces to move into or color.
function movable() {
  pane.spaces = [
    { id: 's', name: 'Store', folder: '/store', active: true, tabs: [{ id: 't', name: '1', active: true, panes: 1 }, { id: 'u', name: '2', panes: 1 }] },
    { id: 'one', name: 'One', folder: '/app', tabs: [] },
    { id: 'two', name: 'Two', folder: '/app', tabs: [] },
  ]
  pane.terminals = pane.terminals.map(t => ({ ...t, state: 'live', created_ms: 5 }))
  render()
}
const picker = (id, key) => {
  select(id)
  render().keydown({ key, modifiers: {} }, cx)
}

test('Move to: keyboard pick moves the chosen tab once, and Escape moves nothing', async () => {
  movable()
  picker('u', 'm')
  dialog().key('escape')
  assert.equal(named('terminal.park').length, 0)
  picker('u', 'm')
  const d = dialog(), nonce = v.dialog.nonce
  assert.deepEqual(d.spec.props.dialog.choices.map(c => c.id), ['new-one', 'new-two'])
  let dest
  pane.hc = ([verb, , , label]) => {
    if (verb === 'label') dest = label.split('=')[1]
    if (verb === 'keep') pane.panes.push({ tab: dest, pane: 'moved', terminal: 'b' })
    return { code: 0, stdout: JSON.stringify({ keep: true }) }
  }
  const run = pane.onRun
  pane.onRun = (name, args) => {
    run?.(name, args)
    if (name === 'terminal.park') pane.panes = pane.panes.filter(p => p.terminal !== args.terminal)
  }
  d.key('down')
  d.key('enter')
  await pending
  assert.deepEqual(named('terminal.park'), [['terminal.park', { terminal: 'b' }]])
  assert.equal(named('hc')[0][1].at(-2), 'herdr.space=two')
  send({ choose: 'new-one' }, nonce)
  assert.equal(named('terminal.park').length, 1)
})

test('Move to refuses a source that changed while the dialog was open', async () => {
  movable()
  picker('u', 'm')
  const d = dialog()
  pane.terminals[1] = { ...pane.terminals[1], created_ms: 6 }
  calls.length = 0
  d.click('pick-new-one')
  await pending
  assert.equal(named('terminal.park').length, 0)
  assert.equal(named('notify')[0][1].body, 'The source changed. Choose again.')
})

test('Color applies to every space of a group, once, and can be cancelled', () => {
  pane.options.auto_project_colors = false
  pane.options.group_spaces = true
  movable()
  const open = () => {
    get('row' + (render(), v.list.findIndex(r => r.id === 'one'))).rightDown({}, cx)
    get('action-Color…').click({}, cx)
    return dialog()
  }
  open().key('escape')
  assert.deepEqual(v.state.colors ?? {}, {})
  const d = open(), nonce = v.dialog.nonce
  d.key('down')
  d.key('enter')
  const [, first] = d.spec.props.dialog.choices
  assert.deepEqual(v.state.colors, { one: first.token, two: first.token })
  send({ choose: 'color-default' }, nonce)
  assert.deepEqual(v.state.colors, { one: first.token, two: first.token })
})

const words = el => typeof el === 'string' ? el : el.childNodes.map(words).join(' ')

test('only the program a team started keeps its role while it has no status', () => {
  const key = '["u","q",""]'
  const bare = program => {
    pane.terminals[1] = { address: 'b', program }
    delete v.state.records.b
    render()
    v.state.folds.u = false
    return words(row('b'))
  }
  v.state.roles = { [key]: { name: 'Reviewer', tone: 'accent', key: 'claude' } }
  assert.match(bare({ key: 'claude', name: 'Claude Code' }), /Reviewer/)
  assert.doesNotMatch(bare({ key: 'zsh', name: 'zsh', shell: true }), /Reviewer/)
  v.state.roles = { [key]: { name: 'Reviewer', tone: 'accent' } } // Saved by hand.
  assert.doesNotMatch(bare({ key: 'claude', name: 'Claude Code' }), /Reviewer/)
  pane.terminals[1] = agent('b', 'done')
  assert.match(words(row('b')), /Reviewer/)
})

test('a role is refused once the agent has exited to its shell', () => {
  pane.terminals[1] = agent('b', 'working')
  delete v.state.records.b // It exits before finishing a turn.
  render()
  const d = roleDialog()
  d.copy.input.set_value('Lead')
  pane.terminals[1] = { address: 'b', program: { key: 'zsh', name: 'zsh', shell: true } }
  render()
  calls.length = 0
  d.click('apply-role')
  assert.deepEqual(v.state.roles ?? {}, {})
  assert.deepEqual(toasts(), ['Role not saved'])
})

test('shortcut letters are advertised only while they would work', () => {
  pane.options.row_actions = 'always'
  select('s')
  assert.match(get('new-tab-s').hint, / · T$/)
  assert.match(get('new-tab-s').accessible, / · T$/)
  select('u')
  assert.match(get('close-tab-u').accessible, / · X$/)
  assert.match(get('row' + v.at).accessible, /X to close/)
  for (const block of [() => row('u').rightDown({}, cx), () => { v.searching = true }, () => { focused = false }]) {
    v.menu = null
    v.searching = false
    focused = true
    block()
    assert.doesNotMatch(get('close-tab-u').hint, / · X$/)
    assert.doesNotMatch(get('close-tab-u').accessible, / · X$/)
    assert.doesNotMatch(get('row' + v.at).accessible, /X to close|V to split/)
  }
  focused = true
  v.searching = false
  v.change('Inbox')
  assert.equal(get('next-request').accessible, 'Next · N')
  v.searching = true
  assert.equal(get('next-request').accessible, 'Next')
  v.searching = false
  v.state.folds.u = false
  row('b').rightDown({}, cx)
  assert.equal(get('next-request').accessible, 'Next')
})

test('refusals sit right above the buttons, outside the scroll area', async () => {
  const above = d => d.get('watchdesk-dialog').childNodes.at(-2)
  v.state.teams = [{ id: 'x', name: 'T', roles: [{ key: 'gone', name: 'A' }] }]
  const d = await teamsDialog()
  assert.equal(above(d).elementId, 'dialog-alert')
  assert.match(words(above(d)), /Not installed/)
  assert.doesNotMatch(words(d.get('teams')), /Not installed/)
  d.click('new-team')
  d.click('save-team')
  assert.match(words(above(d)), /Give the team a name/)
  assert.doesNotMatch(words(d.get('team-editor')), /Give the team a name/)
  v.change('Spaces')
  render()
  const role = roleDialog()
  role.copy.input.set_value('r'.repeat(61))
  role.click('apply-role')
  assert.match(words(above(role)), /60/)
})

test('the host refuses a notify during render, even when the mod catches it', () => {
  class Bad extends View {
    render(context) {
      try { context.notify() } catch {}
      return 'tree'
    }
  }
  assert.throws(() => new Bad().render(cx), /during render/)
})

const lastDialog = () => named('overlay').at(-1)[1].props.dialog
const oneTeam = () => { v.state.teams = [{ id: 'x', name: 'T', roles: [{ key: 'claude', name: 'A' }] },
  { id: 'y', name: 'Two', roles: [{ key: 'claude', name: 'A' }] }] }

test('Start is disabled while a team is starting', async () => {
  oneTeam()
  v.launch = { space: 's' }
  const d = await teamsDialog()
  assert.equal(d.spec.props.dialog.busy, true)
  assert.match(words(d.get('dialog-alert')), /already starting/)
  d.click('start-team')
  assert.ok(!d.copy.finished)
  assert.ok(d.get('edit-team'), 'teams stay editable')
})

test('a refused Start brings Teams back with the task, team and space', async () => {
  oneTeam()
  await teamsDialog()
  for (const [reply, block] of [
    [{ start: 'y', space: 's' }, () => { v.launch = { space: 's' } }],
    [{ start: 'y', space: 'gone' }, () => { v.launch = null }],
    [{ start: 'y', space: 's' }, () => { pane.available = [] }],
  ]) {
    block()
    calls.length = 0
    send({ ...reply, task: 'Ship it' })
    await pending
    assert.equal(named('notify').length, 1)
    const again = lastDialog()
    assert.equal(again.task, 'Ship it')
    assert.equal(again.selected, 'y')
    assert.equal(again.space, reply.space === 'gone' ? undefined : 's', 'a gone space is not replaced')
  }
  const d = dialog()
  await pending
  assert.equal(d.copy.task.value(), 'Ship it')
  assert.equal(d.copy.selected, 'y')
})

test('a space lost before the first tab reopens after render. A later failure does not', async () => {
  oneTeam()
  await teamsDialog()
  send({ start: 'x', space: 's', task: 'Ship it' })
  await pending
  pane.spaces = pane.spaces.slice(1)
  calls.length = 0
  render()
  assert.equal(named('overlay').length, 0, 'render opens nothing')
  settle(cx)
  assert.equal(lastDialog().task, 'Ship it')

  pane.spaces.unshift({ id: 's', name: 'Store', tabs: [{ id: 't', name: '1' }] })
  render()
  get('manage-teams').click({}, cx) // Lists the restored space.
  send({ start: 'x', space: 's', task: 'Ship it' })
  await pending
  calls.length = 0
  render()
  assert.equal(named('tab.new').length, 1)
  pane.spaces = pane.spaces.slice(1)
  render()
  settle(cx)
  assert.equal(named('notify')[0][1].title, 'Team launch stopped')
  assert.equal(named('overlay').length, 0)
})

test('menu actions of a grouped space ignore a member that left since it was drawn', () => {
  pane.options.group_spaces = true
  for (const [title, press] of [['New task', true], ['New task'], ['New discussion…'], ['Start team…']]) {
    movable()
    pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', cwd: '/app' }]
    pane.spaces = [
      { id: 'one', name: 'One', tabs: [{ id: 't', name: '1' }] },
      { id: 'two', name: 'Two', folder: '/app', active: true, tabs: [] },
    ]
    get('row' + (render(), v.list.findIndex(r => r.id === 'one'))).rightDown({}, cx)
    const tree = render()
    const button = all(tree).find(el => el.elementId === 'action-' + title)
    assert.ok(button, title)
    pane.spaces[1].folder = '/moved'
    calls.length = 0
    if (press) tree.keydown({ key: 't', modifiers: {} }, cx)
    else button.click({ click_count: 1 }, cx)
    assert.deepEqual(calls.filter(([name]) => name === 'tab.new' || name === 'overlay'), [], title)
    v.menu = null
  }
})

test('a role is refused once the agent ended or another program took its terminal', () => {
  for (const change of [{ state: 'finished', exit_code: 0 }, { program: { agent: true, key: 'claude', name: 'Claude Code' } }]) {
    pane.terminals[1] = agent('b', 'working')
    delete v.state.records.b
    render()
    const d = roleDialog()
    d.copy.input.set_value('Lead')
    pane.terminals[1] = { ...pane.terminals[1], ...change }
    render()
    calls.length = 0
    d.click('apply-role')
    assert.deepEqual(v.state.roles ?? {}, {}, JSON.stringify(change))
    assert.deepEqual(toasts(), ['Role not saved'])
  }
})

test('holding I keeps the details it opened', () => {
  select('u')
  key('i')
  const tip = v.tip
  assert.ok(tip.expanded)
  key('i', { is_held: true })
  assert.equal(v.tip, tip)
  key('i')
  assert.equal(v.tip, null)
})

// Two stores, told apart by the folder their terminal is in.
function stores() {
  pane.spaces = [
    { id: 'aaaa1111', name: 'Store', active: true, tabs: [{ id: 't', name: '1', active: true }] },
    { id: 'bbbb2222', name: 'Store', folder: '/two', tabs: [] },
  ]
  pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', cwd: '/store' }]
  render()
}

const startIn = async (space = 'aaaa1111') => {
  calls.length = 0
  send({ start: 'x', space, task: 'Ship it', folder: '/forged' })
  await pending
  render()
  return named('tab.new').map(c => c[1])
}

test('a team starts in the folder that was shown, whatever its terminals do', async () => {
  pane.spaces = [{ id: 'aaaa1111', name: 'Store', folder: '/store', active: true,
    tabs: [{ id: 't', name: '1', active: true }, { id: 'u', name: '2' }] }]
  pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', cwd: '/store/web', focused: true },
    { tab: 'u', pane: 'q', terminal: 'b', cwd: '/store/web' }]
  render()
  oneTeam()
  const d = await teamsDialog()
  assert.equal(d.spec.props.dialog.spaces[0].folder, '/store/web')
  assert.match(words(d.get('teams')), /Starts in \/store\/web/)
  pane.panes[0].cwd = '/other' // Now mixed.
  render()
  const [args, ...more] = await startIn()
  assert.equal(more.length, 0)
  assert.match(args.name, /^T · starting [0-9a-f]{5}$/)
  assert.deepEqual({ ...args, name: undefined, argv: args.argv[0] },
    { space: 'aaaa1111', folder: '/store/web', name: undefined, argv: 'claude' })
})

test('a mixed space without its own folder shows and passes where its shown terminal is', async () => {
  pane.spaces = [{ id: 'aaaa1111', name: 'Store', folder: '', active: true,
    tabs: [{ id: 't', name: '1' }, { id: 'u', name: '2', active: true }] }]
  pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', cwd: '/projectA', focused: true },
    { tab: 'u', pane: 'q', terminal: 'b', cwd: '/projectB', focused: true }]
  render()
  oneTeam()
  v.options.language = pane.options.language = 'fr'
  const d = await teamsDialog()
  assert.match(words(d.get('teams')), /Démarre dans \/projectB/)
  const [args] = await startIn()
  assert.deepEqual({ ...args, name: undefined, argv: args.argv[0] },
    { space: 'aaaa1111', folder: '/projectB', name: undefined, argv: 'claude' })
})

test('only an absolute folder is shown or passed, and nothing when none is known', async () => {
  const space = { id: 'aaaa1111', name: 'Store', folder: 'relative', active: true, tabs: [{ id: 't', name: '1', active: true }] }
  const at = (folder, ...cwds) => shownFolder([{ ...space, folder }],
    cwds.map((cwd, n) => ({ tab: 't', pane: 'p' + n, terminal: 'x' + n, cwd })))('aaaa1111')
  assert.equal(at('~/app'), null)
  assert.equal(at('/a/../b', 'rel', '~'), null)
  assert.equal(at('', 'rel', '/real'), '/real')
  assert.equal(at('', '/'), '/')
  assert.equal(at('/own/', '/x', '/y'), '/own')
  pane.spaces = [space]
  pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', cwd: 'rel' }]
  render()
  oneTeam()
  const d = await teamsDialog()
  assert.doesNotMatch(words(d.get('teams')), /Starts in|~/)
  const [args] = await startIn()
  assert.ok(!('folder' in args))
})

test('destination labels keep what tells two folders apart', () => {
  const labels = (...paths) => spaceLabels(paths.map((path, n) => ({ id: 'id-000' + n, name: 'app', path })))
  assert.deepEqual(labels('/clientA/app', '/clientB/app'), ['app · /clientA/app', 'app · /clientB/app'])
  const tail = '/a/very/long/shared/tail/of/folders/app'
  const [one, two] = labels('/home/clientA' + tail, '/home/clientB' + tail)
  assert.match(one, /clientA/)
  assert.match(two, /clientB/)
  assert.ok(one.length < 40 && two.length < 40)
  assert.deepEqual(labels('/same', '/same'), ['app · /same · 0000', 'app · /same · 0001'])
})

test('Move tells same-named destinations apart and refuses one that changed folder', async () => {
  movable()
  pane.spaces[1] = { id: 'one', name: 'app', folder: '/clientA/app', tabs: [] }
  pane.spaces[2] = { id: 'two', name: 'app', folder: '/clientB/app', tabs: [] }
  render()
  picker('u', 'm')
  const d = dialog()
  assert.deepEqual(d.spec.props.dialog.choices.map(c => c.label),
    ['New task in app · /clientA/app', 'New task in app · /clientB/app'])
  pane.spaces[1].folder = '/elsewhere'
  calls.length = 0
  d.click('pick-new-one')
  await pending
  assert.equal(named('terminal.park').length, 0)
  assert.match(named('notify')[0][1].body, /destination folder changed/)
})

test('Move to treats a mixed destination consistently', async () => {
  for (const change of [false, true]) {
    movable()
    pane.spaces[1] = { id: 'one', name: 'app', folder: '/store', tabs: [{ id: 'm', name: '1' }] }
    pane.panes = [...pane.panes.slice(0, 2), { tab: 'm', pane: 'm1', terminal: 'c', cwd: '/store' },
      { tab: 'm', pane: 'm2', terminal: 'd', cwd: change ? '/store' : '/other' }]
    render()
    picker('u', 'm')
    const d = dialog()
    if (change) pane.panes[3] = { ...pane.panes[3], cwd: '/other' } // Same fallback folder, now mixed.
    calls.length = 0
    d.click('pick-new-one')
    await pending
    assert.equal(named('notify').some(c => /destination folder/.test(c[1].body)), change)
    v.moving = false
  }
})

test('a drop on a heading only cancels the drag', () => {
  render()
  const source = v.list.find(r => r.id === 'u')
  const tree = render()
  const at = v.list.findIndex(r => r.kind === 'head')
  const bounds = { x: 0, y: 0, width: 10, height: 10 }
  v.list[at >= 0 ? at : v.list.length] = { kind: 'head', id: 'history', depth: 0 }
  const index = at >= 0 ? at : v.list.length - 1
  v.drag = { source, tree: bounds }
  v.drop = { index, id: 'history', kind: undefined, after: false, bounds }
  calls.length = 0
  all(tree).find(el => el.elementId === 'focus-list').windowUp({ position: { x: 1, y: 1 } }, cx)
  assert.equal(v.drag, null)
  assert.deepEqual(calls, [])
})

test('no dialog choice advertises a shortcut', () => {
  render()
  v.state.hiddenSpaces = ['far']
  openSettings(v)
  const { choices } = lastDialog()
  assert.ok(choices.some(c => c.label === 'Fold or unfold all spaces'))
  for (const c of choices) assert.doesNotMatch(c.label, / · (⇧?[A-Z]|⌥.*)$/)
})

test('New discussion keeps naming the space and folder it will start in', async () => {
  const { loadAgents, agentPicker } = await import('../mods/herdr-watchdesk/discussion.js')
  stores()
  const view = {}
  loadAgents(view, 'aaaa1111', cx)
  await pending
  pane.panes[0].cwd = '/other'
  pane.spaces[0].name = 'Other'
  const tree = agentPicker(view, { discussionSpace: 'aaaa1111', language: 'fr' })
  assert.match(words(tree), /New discussion · Store.*Démarre dans \/store/)
  all(tree).find(el => el.elementId === 'start-codex').click({}, cx)
  assert.deepEqual(named('tab.new'), [['tab.new', { space: 'aaaa1111', folder: '/store', argv: ['codex', '--no-daemon'] }]])
})

test('dialog choices wrap, so twins stay apart at the end of a long label', () => {
  movable()
  const name = 'a very long tab name that would never fit on one line of this dialog'
  pane.spaces[1].tabs = [{ id: 'm', name, named: true }, { id: 'n', name, named: true }]
  pane.panes = [...pane.panes.slice(0, 2), { tab: 'm', pane: 'm1', terminal: 'c' }, { tab: 'n', pane: 'n1', terminal: 'd' }]
  render()
  v.state.folds.u = false
  render()
  v.at = v.list.findIndex(r => r.id === 'b')
  render().keydown({ key: 'm', modifiers: {} }, cx)
  const d = dialog()
  const labels = d.spec.props.dialog.choices.map(c => c.label).filter(label => label.startsWith('Split into'))
  assert.equal(new Set(labels).size, 2)
  for (const label of labels) {
    const line = all(d.render()).find(el => el.childNodes[0] === label)
    assert.equal(line.wrapped, true)
    assert.notEqual(line.truncated, true)
  }
})

test('a role is checked against live data before the sidebar redraws', () => {
  for (const change of [
    () => { pane.terminals[1] = { ...pane.terminals[1], state: 'finished' } },
    () => { pane.terminals[1] = { ...pane.terminals[1], program: { agent: true, key: 'claude', name: 'Claude Code' } } },
  ]) {
    pane.terminals[1] = agent('b', 'working')
    render()
    const d = roleDialog()
    d.copy.input.set_value('Lead')
    change()
    calls.length = 0
    d.click('apply-role')
    assert.deepEqual(v.state.roles ?? {}, {})
    assert.deepEqual(toasts(), ['Role not saved'])
  }
})

test('a helper that moved to another tab does not save under its old one', () => {
  for (const redraw of [false, true]) {
    pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', focused: true }, { tab: 'u', pane: 'q', terminal: 'b' }]
    pane.terminals = [agent('a', 'working'), agent('b', 'done'), { ...agent('h', 'working'), parent: 'a' }]
    render()
    v.state.folds = { s: false, t: false, u: false }
    row('h').rightDown({}, cx)
    get('action-Role or alias…').click({}, cx)
    const d = dialog()
    d.copy.input.set_value('Lead')
    pane.panes = [{ tab: 'u', pane: 'p', terminal: 'a' }, pane.panes[1]]
    if (redraw) render()
    calls.length = 0
    d.click('apply-role')
    assert.deepEqual(v.state.roles ?? {}, {})
    assert.deepEqual(toasts(), ['Role not saved'])
    v.menu = null
  }
})

// Two spaces grouped on /app (the second is active) and another project after them.
function grouped() {
  pane.options.group_spaces = true
  pane.options.row_actions = 'always'
  pane.spaces = [
    { id: 'one', name: 'One', tabs: [{ id: 't', name: '1' }] },
    { id: 'two', name: 'Two', folder: '/app', active: true, tabs: [] },
    { id: 'far', name: 'Other', folder: '/x', tabs: [] },
  ]
  pane.panes = [{ tab: 't', pane: 'p', terminal: 'a', cwd: '/app' }]
  v.state = { ...v.state, pins: {}, colors: {}, muted: {}, hiddenSpaces: [], folds: {} }
  v.menu = v.launch = v.drag = null
  render()
}
const at = id => { render(); return v.list.findIndex(r => r.id === id) }
// Each entry draws what the person sees, and returns what they press afterwards.
const menu = title => () => {
  get('row' + at('one')).rightDown({}, cx)
  const item = get('action-' + title)
  return () => item.click({ click_count: 1 }, cx)
}
const letter = (k, modifiers = {}) => () => {
  v.at = at('one')
  const tree = render()
  return () => tree.keydown({ key: k, modifiers }, cx)
}
const onRow = id => () => {
  const el = get(id)
  return () => el.click({ click_count: 1 }, cx)
}
const color = () => {
  menu('Color…')()()
  const d = dialog()
  return () => d.click('pick-' + d.spec.props.dialog.choices[1].id)
}
const drag = () => {
  render()
  const from = at('one'), to = at('far'), source = v.list[from]
  const tree = render()
  return () => {
    const bounds = { x: 0, y: 0, width: 10, height: 10 }
    v.drag = { source, tree: bounds }
    v.drop = { index: to, after: true, id: 'far', kind: 'space', bounds }
    all(tree).find(el => el.elementId === 'focus-list').windowUp({ position: { x: 1, y: 1 } }, cx)
  }
}
const groupActions = {
  'New discussion…': menu('New discussion…'), 'New task': menu('New task'), Pin: menu('Pin'), Rename: menu('Rename'),
  'Close space…': menu('Close space…'), 'Hide from Spaces': menu('Hide from Spaces'),
  'Mute notifications': menu('Mute notifications'), 'Start team…': menu('Start team…'), 'Color…': color,
  'T key': letter('t'), 'R key': letter('r'), 'P key': letter('p'), 'Alt Down': letter('down', { alt: true }),
  '+ button': onRow('new-tab-one'), drag, // A group row has no × button.
}

test('no action of a grouped space runs once a member left since it was drawn', () => {
  const effect = () => JSON.stringify([v.state.pins, v.state.colors, v.state.muted, v.state.hiddenSpaces,
    calls.filter(([name]) => !['notify', 'close'].includes(name) && !name.startsWith('herdr-watchdesk.'))])
  for (const [title, draw] of Object.entries(groupActions)) {
    for (const stale of [false, true]) {
      grouped()
      const press = draw()
      if (stale) pane.spaces[1].folder = '/moved'
      calls.length = 0
      const before = effect()
      press()
      if (stale) assert.equal(effect(), before, title + ' on a departed member')
      else assert.notEqual(effect(), before, title + ' works while current')
    }
  }
})

test('a retry never moves the task to another space', async () => {
  oneTeam()
  v.options.language = pane.options.language = 'fr'
  await teamsDialog()
  pane.spaces = pane.spaces.slice(1) // The chosen space, s, is gone.
  render()
  send({ start: 'y', space: 's', task: 'Bill them' })
  assert.equal(lastDialog().space, undefined)
  assert.equal(lastDialog().task, 'Bill them')
  const d = dialog()
  await pending
  assert.match(words(d.get('dialog-alert')), /Choisissez le projet/)
  d.click('start-team')
  assert.ok(!d.copy.finished && !v.launch)
  d.click('space-far')
  await pending
  assert.equal(d.get('dialog-alert'), undefined)
  d.click('start-team')
  await pending
  assert.equal(v.launch.space, 'far')
})

test('a retry never moves the task to another team', async () => {
  oneTeam()
  await teamsDialog()
  v.state.teams = v.state.teams.filter(t => t.id !== 'y')
  send({ start: 'y', space: 's', task: 'Bill them' })
  const d = dialog()
  await pending
  assert.equal(d.copy.selected, undefined)
  assert.equal(d.get('start-team'), undefined)
  assert.match(words(d.get('dialog-alert')), /Choose a team/)
  assert.equal(d.copy.task.value(), 'Bill them')
  d.click('team-x')
  assert.ok(d.get('start-team'))
  d.click('delete-team')
  d.click('delete-team')
  assert.equal(d.copy.selected, undefined)
  assert.ok(d.get('team-task'), 'the task stays visible with no team left')
})

test('the first team can use programs from another machine without losing what was typed', async () => {
  pane.available = []
  const d = await teamsDialog()
  assert.ok(d.get('space-far'), 'the destinations show before any team exists')
  d.click('new-team')
  d.copy.draft.name.set_value('Crew')
  assert.match(words(d.get('team-editor')), /No agent programs found on this computer\./)
  pane.available = [{ key: 'codex', name: 'Codex', installed: true, run: ['codex'] }]
  d.click('space-far')
  await pending
  assert.doesNotMatch(words(d.get('team-editor')), /No agent programs/)
  assert.equal(d.copy.draft.name.value(), 'Crew')
  d.click('program-0-codex')
  d.click('save-team')
  assert.equal(v.state.teams[0].name, 'Crew')
})

test('one machine without programs says so and offers no destinations in the editor', async () => {
  pane.available = []
  pane.spaces = pane.spaces.slice(0, 1)
  render()
  const d = await teamsDialog()
  d.click('new-team')
  assert.match(words(d.get('team-editor')), /No agent programs found on this computer\./)
  assert.equal(d.get('space-s'), undefined)
})

test('a retry never moves the task to another folder, and the folder is shown whole', async () => {
  const tail = '/a/long/shared/tail/of/folders/that/goes/on/and/on/app'
  stores()
  pane.panes[0].cwd = '/clientA' + tail
  render()
  oneTeam()
  const d = await teamsDialog()
  assert.match(words(d.get('teams')), new RegExp('Starts in /clientA' + tail))
  pane.panes[0].cwd = '/clientB' + tail
  render()
  pane.available = [] // The program check refuses the launch.
  send({ start: 'x', space: 'aaaa1111', task: 'Bill them' })
  await pending
  assert.equal(lastDialog().space, undefined)
  assert.equal(lastDialog().task, 'Bill them')
  assert.equal(lastDialog().folder, undefined)
  const again = dialog()
  await pending
  assert.match(words(again.get('dialog-alert')), /Choose a space to start in/)
})

test('deleting a team never gives its typed task to another one', async () => {
  v.state.teams = ['x', 'y'].map(id => ({ id, name: 'Twin', roles: [{ key: 'claude', name: 'A' }] }))
  const d = await teamsDialog()
  d.copy.task.set_value('Bill them')
  d.click('delete-team')
  d.click('delete-team')
  assert.equal(d.copy.selected, undefined)
  assert.equal(d.get('start-team'), undefined)
  assert.ok(d.get('team-task'))
  d.click('new-team')
  d.copy.draft.name.set_value('New')
  d.click('program-0-claude')
  d.click('save-team')
  assert.equal(d.copy.selected, undefined, 'saving another team does not take the task either')
  assert.equal(d.get('delete-team'), undefined)
})

test('choosing programs in the editor does not move a typed task', async () => {
  oneTeam()
  for (const [task, space] of [['', 'far'], ['Bill them', 's']]) {
    const d = await teamsDialog()
    d.copy.task.set_value(task)
    d.click('new-team')
    d.click('space-far')
    await pending
    d.click('cancel-edit')
    assert.equal(d.copy.space, space, task)
  }
})

test('a failed program lookup can be retried in the editor, and a late answer stays with its machine', async () => {
  const d = await teamsDialog()
  d.click('new-team')
  d.copy.draft.name.set_value('Crew')
  assert.ok(d.get('space-far'), 'destinations show even when programs were found')
  const programs = pane.available
  pane.available = { filter() { throw Error('offline') } }
  d.click('space-far')
  await pending
  assert.match(words(d.get('team-editor')), /Could not check/)
  assert.ok(d.get('space-s'), 'the way back stays')
  pane.available = programs
  d.click('retry-programs')
  await pending
  assert.equal(d.get('retry-programs'), undefined)
  assert.ok(d.get('program-0-codex'))
  assert.equal(d.copy.draft.name.value(), 'Crew')

  const late = dialog()
  await pending
  late.click('new-team')
  pane.available = { filter() { throw Error('offline') } }
  late.click('space-far')
  const answer = pending
  late.click('space-s') // Back before the other machine answers.
  await answer
  assert.doesNotMatch(words(late.get('team-editor')), /Could not check/)
  assert.ok(late.get('program-0-codex'))
})

test('a retry with only remote spaces lets the editor pick one, never assuming this computer', async () => {
  v.state.hiddenSpaces = ['s']
  render()
  oneTeam()
  await teamsDialog()
  send({ start: 'x', space: 'gone', task: 'Bill them' })
  await pending
  assert.equal(lastDialog().space, undefined)
  const d = dialog()
  calls.length = 0
  await pending
  d.click('new-team')
  assert.match(words(d.get('team-editor')), /Choose a space to see its agent programs/)
  assert.doesNotMatch(words(d.get('team-editor')), /No agent programs|Checking/)
  assert.equal(d.get('program-0-claude'), undefined)
  assert.equal(named('knownAgents').length, 0)
  d.click('space-far')
  await pending
  assert.ok(d.get('program-0-claude'))
  d.click('cancel-edit')
  assert.equal(d.copy.space, undefined, 'the task still asks for its own destination')
  assert.equal(d.copy.task.value(), 'Bill them')
})

test('a filesystem root is a real destination for Teams and New discussion, and still groups nothing', async () => {
  const { loadAgents, agentPicker } = await import('../mods/herdr-watchdesk/discussion.js')
  const { spaceLocations } = await import('../mods/herdr-watchdesk/projects.js')
  for (const root of ['/', 'C:/']) {
    pane.spaces = ['aaaa1111', 'bbbb2222'].map((id, n) => ({ id, name: 'Store', folder: '/launch', active: !n,
      tabs: [{ id: 't' + n, name: '1', active: true }] }))
    pane.panes = [0, 1].map(n => ({ tab: 't' + n, pane: 'p' + n, terminal: 'ab'[n], cwd: root }))
    render()
    const locate = spaceLocations(pane.spaces, pane.panes)
    assert.deepEqual(pane.spaces.map(locate), [undefined, undefined], root)
    pane.options.group_spaces = true
    v.change('Spaces')
    render()
    assert.equal(v.model.roots.length, 2)
    assert.equal(v.list.filter(r => r.id === 'aaaa1111' || r.id === 'bbbb2222').length, 2, root + ' rows stay apart')
    oneTeam()
    const d = await teamsDialog()
    assert.ok(words(d.get('teams')).includes('Starts in ' + root), root)
    assert.equal((await startIn())[0].folder, root)
    v.launch = null

    const view = {}
    loadAgents(view, 'aaaa1111', cx)
    await pending
    calls.length = 0
    all(agentPicker(view, { discussionSpace: 'aaaa1111' })).find(el => el.elementId === 'start-codex').click({}, cx)
    assert.equal(named('tab.new')[0][1].folder, root)
  }
})

test('Move refuses a destination that went from one filesystem root to another', async () => {
  for (const [from, to] of [['C:/', 'D:/'], ['/', 'C:/'], ['/', '/']]) {
    movable()
    pane.spaces[1] = { id: 'one', name: 'app', folder: '/launch', tabs: [{ id: 'm', name: '1' }] }
    pane.panes = [...pane.panes.slice(0, 2), { tab: 'm', pane: 'm1', terminal: 'c', cwd: from }]
    render()
    picker('u', 'm')
    const d = dialog()
    pane.panes[2] = { ...pane.panes[2], cwd: to }
    calls.length = 0
    d.click('pick-new-one')
    await pending
    assert.equal(named('notify').some(c => /destination folder/.test(c[1].body)), from !== to, from + to)
    v.moving = false
  }
})

test('nothing that tells two choices apart is cut off', async () => {
  const { loadAgents, agentPicker } = await import('../mods/herdr-watchdesk/discussion.js')
  const name = 'A very long space name that goes on and on and could never fit on one line of a chip'
  pane.spaces = ['aaaa1111', 'bbbb2222'].map((id, n) => ({ id, name, folder: '/same', active: !n, tabs: [] }))
  render()
  v.state.teams = [{ id: 'x', name: 'T', roles: [{ key: 'claude', name: 'A', instructions: 'Review' }] }]
  const d = await teamsDialog()
  const whole = (tree, text) => {
    const el = all(tree).find(el => el.childNodes.includes(text))
    assert.ok(el, text)
    assert.ok(el.wrapped === true && el.truncated !== true, text)
  }
  for (const id of ['aaaa1111', 'bbbb2222']) {
    const chip = d.get('space-' + id)
    assert.ok(chip.wrapped === true && chip.truncated !== true)
  }
  for (const text of ['T', 'A · Claude Code', 'Review']) whole(d.get('team-x'), text)
  whole(d.get('watchdesk-dialog'), 'Teams')
  d.click('new-team')
  assert.equal(d.get('program-0-claude').truncated, true, 'program chips stay as they were')
  const view = {}
  loadAgents(view, 'aaaa1111', cx)
  await pending
  whole(agentPicker(view, { discussionSpace: 'aaaa1111' }), 'New discussion · ' + name)
})

test('the start button stays short, and its label names the team', async () => {
  for (const [language, text, label] of [['en', 'Start team', 'Start '], ['fr', 'Démarrer l’équipe', 'Démarrer ']]) {
    v.options.language = pane.options.language = language
    const name = 'n'.repeat(60)
    v.state.teams = [{ id: 'x', name, roles: [{ key: 'claude', name: 'A' }] }]
    v.change('Spaces')
    render()
    const button = (await teamsDialog()).get('start-team')
    assert.equal(words(button), text)
    assert.equal(button.accessible, label + name)
  }
})

test('sidebar keys are named only where they work: terminal, search, row menu, sidebar', async () => {
  const { historyDialog } = await import('../mods/herdr-watchdesk/library.js')
  const { reviewDialog } = await import('../mods/herdr-watchdesk/reader.js')
  globalThis.window = { viewport_size: () => ({ width: 1200, height: 800 }) }
  const texts = tree => all(tree).flatMap(el => [el.hint, el.accessible, ...el.childNodes].filter(t => typeof t === 'string'))
  const names = /\[ \/ \]|Esc|PgUp|I details|Next · N| · [TXVK]\b|[TXV] (for|to) |Enter peek|^[RMZTXPI]$/
  const found = () => texts(render()).filter(t => names.test(t))
  const overlays = () => {
    const handle = { is_focused: () => focused }
    const input = { value: () => '' }
    return [
      ...texts(historyDialog({ handle, input, editing: false, tab: 't', saved: true, scope: 'All' }, 'o')),
      ...texts(reviewDialog({ handle }, { review: { title: 'Reply' }, overlay: 'o' })),
    ].filter(t => names.test(t))
  }
  const states = {
    terminal() { focused = false },
    search() { focused = false; v.input.fire('focus', cx) },
    menu() { focused = true; row('u').rightDown({}, cx) },
    sidebar() { focused = true },
  }
  const seen = {}
  for (const [name, enter] of Object.entries(states)) {
    v.menu = null
    v.input.fire('blur', cx)
    v.query = 'Task'
    focused = true
    select('u')
    enter()
    const list = found()
    seen[name] = { list, overlays: overlays() }
    v.menu = null
    v.tip = { id: menuKey(v.list[v.at]), expanded: true, visible: true, at: 0, last: 0 }
    seen[name].footer = texts(render()).find(t => /PgUp \/ PgDn|Click outside to close/.test(t))
    v.tip = null
    v.drag = { source: v.list[v.at], tree: { x: 0, y: 0, width: 10, height: 10 } }
    v.drop = null
    seen[name].drag = texts(render()).find(t => t.startsWith('Drop on a space or task'))
    v.drag = null
  }
  const has = (name, pattern) => seen[name].list.some(t => pattern.test(t))
  assert.deepEqual(seen.terminal.list, [])
  assert.deepEqual(seen.terminal.overlays, [])
  assert.equal(seen.terminal.footer, 'Click outside to close')
  assert.equal(seen.terminal.drag, 'Drop on a space or task')
  // The search field passes Escape on, and nothing else.
  assert.deepEqual([...new Set(seen.search.list)], ['Clear filter · Esc'])
  assert.equal(seen.search.footer, 'Click outside to close')
  assert.equal(seen.search.drag, 'Drop on a space or task · Esc to cancel')
  // In a menu Escape closes the menu, and the printed letters act.
  assert.ok(has('menu', /^Close menu · Esc$/) && has('menu', /^R$/))
  assert.ok(!has('menu', /\[ \/ \]|Clear filter · Esc|Next · N|I details/))
  assert.ok(has('sidebar', /\[ \/ \] to switch views/) && has('sidebar', /^Clear filter · Esc$/))
  assert.ok(has('sidebar', / · X\b|X to close/))
  assert.equal(seen.sidebar.footer, 'PgUp / PgDn · Esc to close')
  assert.ok(seen.sidebar.overlays.includes('Close · Esc'))
  delete globalThis.window
})

test('Save as team keeps agents that have not reported yet, and leaves shells out', async () => {
  const quiet = (address, key) => ({ address, program: { key, name: key, agent: false } })
  pane.panes.push({ tab: 'u', pane: 'c', terminal: 'c' }, { tab: 'u', pane: 'd', terminal: 'd' })
  pane.terminals[1] = quiet('b', 'claude') // Signed out: no status.
  pane.terminals.push(agent('c', 'working'), quiet('d', 'zsh'))
  v.state.roles = { '["u","q",""]': { name: 'Lead', tone: 'accent', key: 'claude' },
    '["u","d",""]': { name: 'Left behind', tone: 'accent', key: 'claude' } }
  delete v.state.records.b
  render()
  for (const members of [['Lead', 'Codex'], ['Lead']]) {
    row('u').rightDown({}, cx)
    get('action-Save as team…').click({}, cx)
    const d = dialog()
    await pending
    assert.deepEqual(d.copy.draft.members.map(m => m.name.value()), members)
    assert.equal(d.copy.draft.members[0].key, 'claude')
    pane.panes = pane.panes.filter(p => p.terminal !== 'c') // Then no agent has reported at all.
    render()
  }
})

test('a filter folds nothing, offers no folding and leaves hidden folds alone', async () => {
  const { toggleTabFolds } = await import('../mods/herdr-watchdesk/actions.js')
  globalThis.window = { viewport_size: () => ({ width: 1200, height: 800 }) }
  v.state.folds = { s: false, t: false, u: false, 'history:s': true }
  const before = { ...v.state.folds }
  pane.terminals[0].title = 'Zebra'
  v.query = 'zebra'
  render()
  assert.equal(v.list.some(r => r.id === 'u'), false, 'u is filtered out')
  const same = why => assert.deepEqual(v.state.folds, before, why)
  row('s').rightDown({}, cx)
  render()
  for (const title of ['Fold space', 'Unfold space and tasks']) assert.equal(get('action-' + title), undefined)
  for (const k of ['z', 'escape']) key(k)
  v.query = 'zebra'
  for (const id of ['s', 't']) {
    select(id)
    key('z')
    key('z', { modifiers: { shift: true } })
    key('space')
    key('left')
    select(id)
    key('right')
    same(id)
  }
  assert.equal(all(render()).some(el => /^branch/.test(el.elementId)), false, 'no triangles')
  v.list.forEach(r => v.toggle(r))
  toggleTabFolds(v, [v.list[0].i])
  same('direct')
  openSettings(v)
  assert.ok(!lastDialog().choices.some(c => c.label === 'Fold or unfold all spaces'))
  select('t')
  v.tip = { id: menuKey(v.list[v.at]), visible: true }
  assert.doesNotMatch(words(render()), /fold|reorder/)
  v.tip = null
  // A redraw that prunes and follows the active tab keeps what the filter hides.
  pane.options.reveal = true
  pane.spaces[0].tabs = [{ id: 't', name: '1' }, { id: 'u', name: '2', active: true }]
  v.state.folds.u = before.u = true
  render()
  same('prune and reveal')
  v.query = ''
  select('s')
  assert.ok(get('branch' + v.at))
  delete globalThis.window
})

test('a failed ended session offers Inspect, which opens what its row opens', async () => {
  const failed = results => ({ results, name: 'Helper', tab: 't', ended: true, status: 'failed', since: 1 })
  const result = { at: 5, title: 'Broke', codexCwd: '/store', key: 'k' }
  for (const [conversations, results] of [[true, [result]], [false, []]]) {
    pane.options.conversations = conversations
    v.state.records.bad = failed(results.map(r => ({ ...r })))
    pane.terminals[0].title = 'redraw ' + conversations
    v.change('Inbox')
    render()
    assert.ok(row('bad'))
    calls.length = 0
    row('bad').click({ click_count: 1 }, cx)
    const clicked = calls.map(([n, a]) => [n, a])
    assert.ok(clicked.length, 'clicking the row does something')
    calls.length = 0
    get('reply-bad').click({ click_count: 1 }, cx)
    assert.deepEqual(calls, clicked)
    assert.equal(named('terminal.peek').length, 0)
    assert.equal(named(results.length ? 'overlay' : 'notify').length, 1)
  }
})

test('every key in the shortcuts list is handled, and detached agents have their own', async () => {
  const press = { '↑ ↓ ← → Space': ['up', 'down', 'left', 'right', 'space'], Enter: ['enter'], '/': ['/'],
    '[ ]': ['[', ']'], B: ['b'], N: ['n'], T: ['t', 's'], V: ['v', 'u'], R: ['r'], M: ['m', 'u'], P: ['p'], X: ['x', 'u'],
    'Z / ⇧Z': ['z', 's', ['z', { shift: true }]], '⌥↑ ⌥↓': [['up', { alt: true }], ['down', { alt: true }]],
    I: ['i'], 'PgUp PgDn': ['pageup', 'pagedown'], H: ['h'], '⇧F10': [['f10', { shift: true }]],
    '?': [['/', { shift: true }]], Esc: ['escape'] }
  const onRow = { T: 's', V: 'u', M: 'u', X: 'u', 'Z / ⇧Z': 's', 'Space': 's' }
  globalThis.window = { viewport_size: () => ({ width: 1200, height: 800 }) }
  const listed = async language => {
    v.options.language = pane.options.language = language
    key('/', { modifiers: { shift: true } })
    const d = dialog()
    const lines = all(d.get('shortcuts')).filter(el => el.childNodes.length === 2 && el.childNodes.every(c => c.childNodes?.length === 1))
    return lines.map(el => el.childNodes.map(words))
  }
  const english = await listed('en')
  const french = await listed('fr')
  assert.equal(french.length, english.length)
  french.forEach((line, n) => assert.notEqual(line[1], english[n][1], line[1]))
  const split = english.findIndex((line, n) => n && line[0] === 'Enter' && english[n][1] === 'Peek')
  assert.deepEqual(english.slice(split).map(l => l[0]), ['Enter', 'K', 'X', 'P'])
  const handled = (k, modifiers = {}) => {
    let taken = false
    render().keydown({ key: k, modifiers }, { ...cx, stop_propagation() { taken = true } })
    return taken
  }
  for (const [label] of english.slice(0, split)) {
    assert.ok(press[label], 'untested key: ' + label)
    for (const entry of press[label]) {
      if (entry === 's' || entry === 'u') continue
      const [k, modifiers] = Array.isArray(entry) ? entry : [entry, {}]
      v.menu = v.choice = v.tip = v.dialog = null
      v.query = ''
      v.change('Spaces')
      v.state.folds = {}
      select(onRow[label] || 'u')
      if (label === 'PgUp PgDn') {
        v.tip = { id: menuKey(v.list[v.at]), expanded: true, visible: true, at: 0, last: 3 }
        v.detailScroll.viewport_size = () => ({ height: 90 })
      }
      assert.ok(handled(k, modifiers), label + ': ' + k)
    }
  }
  // The detached rows: each key does its own thing.
  pane.terminals.push({ address: 'lost', state: 'live', created_ms: 5, pid: 7, cwd: '/elsewhere',
    program: { name: 'Codex', key: 'codex', agent: true }, status: 'idle' })
  const does = { Enter: ['enter', 'terminal.peek'], K: ['k', 'terminal.keep'], X: ['x', 'overlay'], P: ['p', 'terminal.pin'] }
  for (const [label] of english.slice(split)) {
    v.menu = null
    v.change('Agents')
    select('lost')
    assert.ok(v.at >= 0)
    calls.length = 0
    assert.ok(handled(does[label][0]), label)
    assert.equal(named(does[label][1]).length, 1, label)
  }
  delete globalThis.window
})

test('a task is never restored onto, or started with, a team edited since it was shown', async () => {
  const team = key => ({ id: 'x', name: 'T', roles: [{ key, name: 'A', tone: 'default' }] })
  // Edited while the program check runs, which then fails.
  for (const [edit, selected] of [['claude', 'x'], ['codex', undefined]]) {
    v.state.teams = [team('claude')]
    v.launch = null
    const d = await teamsDialog()
    d.copy.task.set_value('Bill them')
    const programs = pane.available
    pane.available = [] // The sidebar's own check of this Start fails.
    d.click('start-team')
    const check = pending
    v.state.teams = [team(edit)] // Edited while that check runs.
    await check
    assert.equal(named('notify').at(-1)[1].title, 'Team launch stopped')
    assert.equal(lastDialog().selected, selected, edit)
    assert.equal(lastDialog().task, 'Bill them')
    pane.available = programs
  }
  // Edited before Start reaches the sidebar: the open dialog still shows the old one.
  for (const change of [{ roles: [{ key: 'codex', name: 'A' }] }, { name: 'U' },
    { roles: [{ key: 'claude', name: 'A', instructions: 'Delete it all' }] }]) {
    v.state.teams = [team('claude')]
    v.launch = null
    const d = await teamsDialog()
    d.copy.task.set_value('Bill them')
    v.state.teams = [{ ...team('claude'), ...change }]
    calls.length = 0
    d.click('start-team')
    assert.equal(v.launch, null)
    assert.equal(named('tab.new').length, 0)
    assert.equal(named('notify').at(-1)[1].title, 'Team not started')
    assert.equal(lastDialog().selected, undefined)
    assert.equal(lastDialog().task, 'Bill them')
  }
})

test('Move to never does more than its warning said when the list opened', async () => {
  for (const keep of [false, true]) {
    movable()
    pane.options.keep_spaces = keep
    picker('u', 'm')
    const d = dialog()
    assert.equal(d.spec.props.dialog.choices[0].hint, '')
    // The other tab closes: moving this one would now empty the space.
    pane.spaces[0].tabs = pane.spaces[0].tabs.filter(t => t.id === 'u')
    pane.panes = pane.panes.filter(p => p.tab === 'u')
    render()
    calls.length = 0
    d.click('pick-new-one')
    assert.equal(named('terminal.park').length, 0, String(keep))
    assert.match(named('notify')[0][1].body, /would do has changed/)
    assert.equal(lastDialog().choices[0].hint, (keep ? 'Leaves a terminal in ' : 'Closes space ') + 'Store')
    const again = dialog()
    calls.length = 0
    again.click('pick-new-one')
    await pending
    assert.equal(named(keep ? 'tab.new' : 'terminal.park').length, 1, 'the new warning was accepted')
    v.moving = false
    v.state.pendingMoves = {}
  }
})

test('the French sidebar shows no English status or badge word, saved journal included', async () => {
  globalThis.window = { viewport_size: () => ({ width: 1200, height: 800 }) }
  v.options.language = pane.options.language = 'fr'
  pane.options.show_ended = true
  pane.spaces[0].tabs.push({ id: 'w', name: '3' })
  pane.panes = [...pane.panes, ...['c', 'd', 'e', 'f'].map(id => ({ tab: 'w', pane: 'p' + id, terminal: id }))]
  pane.terminals = [agent('a', 'working'), agent('b', 'done'), agent('c', 'done'), agent('d', 'blocked', 'question'),
    agent('e', 'blocked', 'permission'), agent('f', 'failed')]
  const ended = results => ({ results, name: 'Gone', tab: 'w', ended: true, status: 'idle', since: 1 })
  v.state.records.old = ended([{ at: 5, title: 'Fin', codexCwd: '/x', key: 'k' }])
  v.state.records.bare = ended([])
  v.state.journal = ['New reply', 'Completed replies', 'Ended', 'Needs input', 'Needs approval', 'Needs you', 'Failed',
    'Working', 'Idle', 'Unknown', 'Done'].map((status, n) => ({ at: 10 + n, id: 'j' + n, tab: 'w', name: 'N' + n, mission: 'M', status }))
  const english = /\b(done|unread|finished|not read|new reply|completed|replies|ended|failed|working|waiting|idle|unknown|needs|linked output|turn complete|click to open)\b/i
  const texts = tree => all(tree).flatMap(el => [el.hint, el.accessible, ...el.childNodes])
    .filter(t => typeof t === 'string' && english.test(t))
  render()
  v.state.folds = { s: false, t: false, u: false, w: false, 'history:s': false, 'history:w': false }
  for (const page of ['Spaces', 'Agents', 'Inbox', 'Teams']) {
    v.change(page)
    v.state.folds.w = false
    assert.deepEqual(texts(render()), [], page)
    if (page === 'Spaces') {
      v.state.folds.w = v.state.folds.t = v.state.folds.u = true
      assert.deepEqual(texts(render()), [], 'folded')
    }
  }
  v.change('Spaces')
  v.state.folds.s = true
  assert.match(words(row('s')), /\d terminés|1 terminé/)
  v.change('Inbox')
  get('journal').click({}, cx)
  const activity = dialog()
  assert.match(words(activity.get('events')), /Nouvelle réponse/)
  assert.deepEqual(texts(activity.get('events')), [])
  delete globalThis.window
})

test('French badge counts agree with one or several agents', () => {
  v.options.language = pane.options.language = 'fr'
  for (const [n, done, unread] of [[1, '1 terminé', '1 non lu'], [2, '2 terminés', '2 non lus']]) {
    pane.terminals = ['a', 'b', 'x', 'y'].map(id => agent(id, id === 'a' || (n === 1 && id === 'y') ? 'working' : 'done'))
    if (n === 2) pane.panes.push({ tab: 'u', pane: 'r', terminal: 'x' })
    const lost = ['l1', 'l2'].slice(0, n).map((address, at) => ({ address, state: 'live', created_ms: 5, pid: 7 + at,
      cwd: '/elsewhere', program: { name: 'Codex', key: 'codex', agent: true }, status: 'done', turn: 3 }))
    pane.terminals = [...pane.terminals.filter(t => !['x', 'y'].includes(t.address) || (n === 2 && t.address === 'x')), ...lost]
    v.change('Spaces')
    v.state.folds.u = true
    assert.equal(words(row('u').childNodes.find(el => el.elementId === 'new-reply-u')), done)
    v.change('Agents')
    assert.equal(words(get('new-reply-group:detached')), unread)
    assert.match(get('new-reply-group:detached').hint, /avec des réponses non lues · Cliquer pour ouvrir/)
  }
})

test('a number always agrees with its translated word, for none, one and two', async () => {
  const { counted } = await import('../mods/herdr-watchdesk/strings.js')
  const { summary } = await import('../mods/herdr-watchdesk/missions.js')
  const at = language => ({ options: { language } })
  // one, many, English and French for 0, 1 and 2.
  for (const [one, many, en, fr] of [
    ['waiting', 'waiting', ['0 waiting', '1 waiting', '2 waiting'], ['0 en attente', '1 en attente', '2 en attente']],
    ['failed', 'failed', ['0 failed', '1 failed', '2 failed'], ['0 en échec', '1 en échec', '2 en échec']],
    ['working', 'working', ['0 working', '1 working', '2 working'], ['0 actif', '1 actif', '2 actifs']],
    ['done', 'done', ['0 done', '1 done', '2 done'], ['0 terminé', '1 terminé', '2 terminés']],
    ['idle', 'idle', ['0 idle', '1 idle', '2 idle'], ['0 en veille', '1 en veille', '2 en veille']],
    ['unknown', 'unknown', ['0 unknown', '1 unknown', '2 unknown'], ['0 inconnu', '1 inconnu', '2 inconnus']],
    ['unread', 'unread', ['0 unread', '1 unread', '2 unread'], ['0 non lu', '1 non lu', '2 non lus']],
    ['task', 'tasks', ['0 tasks', '1 task', '2 tasks'], ['0 tâche', '1 tâche', '2 tâches']],
  ]) {
    for (const [language, expected] of [['en', en], ['fr', fr]])
      assert.deepEqual([0, 1, 2].map(n => counted(at(language), n, one, many)), expected, language + ' ' + many)
  }
  // The Teams summary uses it.
  const counts = { blocked: 1, failed: 1, working: 1, done: 1, idle: 2, unknown: 2 }
  assert.equal(summary(at('fr'), { counts }), '1 en attente · 1 en échec · 1 actif · 1 terminé · 2 en veille · 2 inconnus')
  assert.equal(summary(at('en'), { counts }), '1 waiting · 1 failed · 1 working · 1 done · 2 idle · 2 unknown')
})

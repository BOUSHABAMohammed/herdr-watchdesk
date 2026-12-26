import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { calls, mountDialog, pane, reset, timer } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { openIdeas, ideaCount, ideaProblem, ideaCommand, templateProblem, resolvePrompt, repository, refreshIdeas } = await import('../mods/herdr-watchdesk/ideas.js')
let v, saved, jobs
const cx = { timer, notify() {}, stop_propagation() {}, spawn(fn) { jobs.push(fn(cx)) },
  focus_handle: () => ({ focus() {}, is_focused: () => true }) }
const settle = async () => { while (jobs.length) await Promise.all(jobs.splice(0)) }
const modal = () => mountDialog(Focus, v, cx)
const list = () => { openIdeas(v, v.model.roots[0]); return modal() }
const count = () => ideaCount(v, v.model.roots[0])
const git = path => ({ code: 0, stdout: path + '\n' })
const pi = { key: 'pi', name: 'Pi', run: ['pi'], installed: true }

beforeEach(t => {
  jobs = []
  saved = new Map()
  const old = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: k => saved.get(k) ?? null, setItem: (k, val) => saved.set(k, val), removeItem: k => saved.delete(k),
  } })
  t.after(() => old ? Object.defineProperty(globalThis, 'localStorage', old) : delete globalThis.localStorage)
  reset({ options: { empty: true }, spaces: ['main', 'beta', 'other'].map((id, n) => ({ id, name: id, folder: '/' + id, active: !n, tabs: [] })),
    panes: [], terminals: [], available: [pi], exec: (_, args, opts) => git(opts.cwd === '/other' ? '/clone/.git' : '/main/.git') })
  v = new Focus()
  v.init({}, cx)
  v.render(cx)
})

async function capture() {
  v.command('idea', cx)
  const d = modal()
  assert.equal(d.copy.space, 'main')
  d.copy.title.set_value('Remember $&')
  d.copy.text.set_value('second line\n"quoted"')
  d.click('confirm-idea')
  await settle()
  pane.checking = false
  refreshIdeas(v, cx)
  await settle()
  pane.checking = true
  assert.equal(count(), 1)
}

async function launch() {
  await capture()
  const d = list()
  const rev = d.copy.data.list[0].rev
  d.click('launch-' + rev)
  await settle()
  assert.equal(d.copy.text.value(), 'Remember $&\n\nsecond line\n"quoted"')
  d.copy.text.set_value('edited\n--literal')
  d.click('agent-pi')
  d.click('confirm-idea')
  await settle()
  v.render(cx)
  return rev
}

function handoff(argv, ended = false) {
  pane.spaces[0].tabs.push({ id: 'tab', name: v.launch.tempName })
  pane.panes.push({ tab: 'tab', terminal: 'terminal', pane: 'p' })
  pane.terminals.push({ address: 'terminal', argv, program: { key: 'pi', agent: true }, state: ended ? 'finished' : 'live' })
  v.render(cx)
}

test('capture, share linked counts, isolate clones, edit and confirm deletion', async () => {
  await capture()
  assert.deepEqual(v.model.roots.map(s => ideaCount(v, s)), [1, 1, 0])
  const d = list()
  d.click('edit-' + d.copy.data.list[0].rev)
  d.copy.title.set_value('Changed')
  d.click('confirm-idea')
  await settle()
  const next = list(), item = next.copy.data.list[0]
  assert.equal(item.title, 'Changed')
  next.click('remove-' + item.rev)
  next.click('cancel')
  assert.equal(count(), 1)
  next.click('remove-' + item.rev)
  next.click('confirm-idea')
  await settle()
  assert.deepEqual(v.model.roots.map(s => ideaCount(v, s)), [0, 0, 0])
})

test('B captures on the outlined project, palette defaults to the active one', () => {
  v.at = v.list.findIndex(row => row.i?.id === 'beta')
  assert.ok(v.at >= 0)
  v.render(cx).keydown({ key: 'b', modifiers: {} }, cx)
  assert.equal(modal().copy.space, 'beta')
  v.command('idea', cx)
  assert.equal(modal().copy.space, 'main')
})

test('B on an agent in a hidden space keeps that explicit target without revealing other hidden projects', async () => {
  pane.spaces[1].tabs.push({ id: 'task', name: 'Work' })
  pane.panes.push({ tab: 'task', terminal: 'helper', pane: 'p' })
  pane.terminals.push({ address: 'helper', status: 'working', program: { key: 'pi', agent: true } })
  v.state.hiddenSpaces = ['beta', 'other']
  v.state.page = 'Agents'
  v.render(cx)
  v.at = v.list.findIndex(row => row.i?.id === 'helper')
  assert.ok(v.at >= 0)
  v.render(cx).keydown({ key: 'b', modifiers: {} }, cx)
  const d = modal()
  assert.equal(d.copy.space, 'beta')
  assert.deepEqual(d.copy.data.choices.map(s => s.id), ['main', 'beta'])
  d.copy.title.set_value('Hidden project idea')
  d.click('confirm-idea')
  await settle()
  assert.ok([...saved.values()].some(text => text.includes('Hidden project idea')))
  assert.deepEqual(v.state.hiddenSpaces, ['beta', 'other'])
})

test('template is optional, literal, editable and resettable; title and description limits', () => {
  assert.ok(ideaProblem(' ', ''))
  assert.ok(ideaProblem('a'.repeat(201), ''))
  assert.ok(ideaProblem('a', 'b'.repeat(4001)))
  assert.ok(templateProblem('no token'))
  assert.equal(resolvePrompt('Discuss {{idea}}', { title: '$&{{idea}}' }), 'Discuss $&{{idea}}')
  openIdeas(v, null, 'template')
  const d = modal()
  d.copy.text.set_value('Custom {{idea}}')
  d.click('confirm-idea')
  openIdeas(v, null, 'template')
  const next = modal()
  assert.equal(next.copy.text.value(), 'Custom {{idea}}')
  next.click('reset-template')
  assert.equal(next.copy.text.value(), '{{idea}}')
  assert.equal(ideaCommand({ ...pi, run: ['sh', '-c'] }, 'test'), undefined)
})

test('single-word prompts cannot dispatch Claude or Codex subcommands', () => {
  for (const name of ['claude', 'codex']) {
    const agent = { installed: true, run: [name] }
    assert.deepEqual(ideaCommand(agent, 'update'), [name, '--', 'update\n'])
    assert.deepEqual(ideaCommand(agent, 'update this'), [name, '--', 'update this'])
  }
  assert.equal(ideaCommand(pi, '@file'), undefined)
})

test('Windows Git probe needs no env utility and passes the folder only as cwd', async () => {
  const folder = 'C:/Projects/Shop & Test'
  pane.exec = (cmd, args, opts) => {
    assert.equal(cmd, 'powershell.exe')
    assert.equal(opts.cwd, folder)
    assert.equal(args.join(' ').includes(folder), false)
    return { code: 0, stdout: folder + '/.git\r\n' }
  }
  assert.equal(await repository({ folder }), JSON.stringify([null, folder + '/.git']))
})

test('a transient Git error keeps counts and blocks writes without losing the draft', async () => {
  await capture()
  for (const e of v.ideaCache.values()) e.until = 0
  pane.exec = () => { throw Error('offline') }
  pane.checking = false
  refreshIdeas(v, cx)
  await settle()
  pane.checking = true
  assert.equal(count(), 1)
  const d = list()
  d.click('edit-' + d.copy.data.list[0].rev)
  d.copy.title.set_value('Unsaved draft')
  d.click('confirm-idea')
  await settle()
  assert.equal(modal().copy.title.value(), 'Unsaved draft')
  assert.equal(list().copy.data.list[0].title, 'Remember $&')
})

for (const reason of ['busy', 'changed repository', 'agent missing']) test('refused start restores the edited prompt: ' + reason, async () => {
  await capture()
  const d = list()
  d.click('launch-' + d.copy.data.list[0].rev)
  await settle()
  d.click('agent-pi')
  d.copy.text.set_value('New prompt')
  if (reason === 'busy') v.launch = { start: false }
  if (reason === 'changed repository') pane.exec = () => git('/new/.git')
  if (reason === 'agent missing') pane.available = []
  d.click('confirm-idea')
  await settle()
  const retry = modal()
  await settle()
  assert.equal(retry.copy.text.value(), 'New prompt')
  assert.ok(retry.copy.error)
  assert.equal(count(), reason === 'changed repository' ? 0 : 1)
  assert.equal(calls.some(([name]) => name === 'tab.new'), false)
})

for (const launchPrompt of [false, true]) test('a delayed failure preserves the ' + (launchPrompt ? 'prompt' : 'draft') + ' without replacing the next dialog', async () => {
  await capture()
  const d = list()
  if (launchPrompt) {
    d.click('launch-' + d.copy.data.list[0].rev)
    await settle()
    d.click('agent-pi')
  } else {
    d.click('new-idea')
    d.copy.title.set_value('Important')
  }
  d.copy.text.set_value('Keep this text')
  let reject
  pane.exec = () => new Promise((_, fail) => { reject = fail })
  d.click('confirm-idea')
  while (!reject) await new Promise(resolve => setImmediate(resolve))
  v.command('idea', cx)
  const next = modal()
  next.copy.title.set_value('Another draft')
  reject(Error('offline'))
  await settle()
  assert.equal(calls.filter(([name]) => name === 'overlay').at(-1)[1], next.spec)
  assert.equal(next.copy.title.value(), 'Another draft')
  next.click('cancel')
  v.command('idea', cx)
  const retry = modal()
  await settle()
  assert.equal(retry.copy.text.value(), 'Keep this text')
  assert.equal(retry.copy.mode, launchPrompt ? 'launch' : 'edit')
  assert.ok(![...saved.values()].join('').includes('Keep this text'))
})

test('a changed folder requires a fresh explicit choice before saving', async () => {
  v.command('idea', cx)
  const d = modal()
  d.copy.title.set_value('Which project?')
  pane.spaces[0].folder = '/other'
  d.click('confirm-idea')
  await settle()
  const retry = modal()
  assert.equal(retry.copy.space, undefined)
  retry.click('confirm-idea')
  assert.ok(retry.copy.error)
  retry.click('destination-main')
  retry.click('confirm-idea')
  await settle()
  assert.ok([...saved].some(([k, val]) => k.includes('/clone/.git') && val.includes('Which project?')))
})

test('a stale edit after handoff can be saved as a new idea', async () => {
  const rev = await launch()
  const d = list()
  d.click('edit-' + rev)
  d.copy.title.set_value('Follow up')
  handoff(v.launch.commands[0])
  d.click('confirm-idea')
  await settle()
  const retry = modal()
  assert.match(retry.copy.error, /new idea/i)
  assert.equal(retry.copy.idea, undefined)
  retry.click('confirm-idea')
  await settle()
  assert.equal(list().copy.data.list[0].title, 'Follow up')
})

test('filtered roots from archived tabs do not invalidate unchanged destinations', async () => {
  await capture()
  const { spaceTree } = await import('../mods/herdr-watchdesk/archivedTabs.js')
  const links = new Map([['archived', { id: 'archived', hidden: true }]])
  const targets = v.ideaTargets
  pane.checking = false
  v.model = spaceTree(v.model, links)
  refreshIdeas(v, cx)
  assert.equal(v.ideaTargets, targets)
})

test('a live matching launch removes only the handed-off revision, with no history', async () => {
  await launch()
  const start = calls.find(([name]) => name === 'tab.new')[1]
  assert.deepEqual(start.argv, ['pi', '--', 'edited\n--literal'])
  assert.equal(start.folder, '/main')
  assert.equal(count(), 1)
  handoff(start.argv)
  assert.equal(count(), 0)
  assert.ok(![...saved.values()].join('').includes('Remember'))
})

test('an edit while starting survives the previous handoff', async () => {
  const rev = await launch()
  const d = list()
  d.click('edit-' + rev)
  d.copy.title.set_value('New version')
  d.click('confirm-idea')
  await settle()
  handoff(v.launch.commands[0])
  assert.equal(list().copy.data.list[0].title, 'New version')
})

for (const reason of ['wrong command', 'exited']) test('keep on ' + reason, async () => {
  await launch()
  handoff(reason === 'exited' ? v.launch.commands[0] : ['pi'], reason === 'exited')
  assert.equal(count(), 1)
})

test('separate machines, fallback only outside Git, never on a timeout', async () => {
  const space = { folder: '/main' }
  assert.notEqual(await repository(space), await repository({ ...space, machine: 'remote' }))
  const initialized = await repository(space)
  pane.exec = () => git('--path-format=absolute\n.git')
  await assert.rejects(repository(space), /Git 2.31/)
  pane.exec = (cmd, args, options) => {
    if (cmd === 'pwd') {
      assert.deepEqual(args, ['-P'])
      return git(options.cwd === '/symlink' ? '/main' : options.cwd)
    }
    assert.equal(cmd, 'env')
    assert.deepEqual(args.slice(0, 2), ['LC_ALL=C', 'git'])
    return { code: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git' }
  }
  assert.equal(await repository(space), initialized)
  assert.equal(await repository({ folder: '/symlink' }), initialized)
  assert.notEqual(await repository(space), await repository({ folder: '/other' }))
  pane.exec = () => ({ code: 128, stdout: '', stderr: 'fatal: not a git repository: /old/.git/worktrees/beta' })
  await assert.rejects(repository(space))
  pane.exec = () => { throw Error('timeout') }
  await assert.rejects(repository(space))
})

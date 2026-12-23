import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { register } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { menuActions } = await import('../mods/herdr-watchdesk/actions.js')
const { historyTabs } = await import('../mods/herdr-watchdesk/conversations.js')
const { changeVisibility, linkedTab, tabLinks } = await import('../mods/herdr-watchdesk/archivedTabs.js')
let pending
const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => true }),
  stop_propagation() {}, notify() {}, spawn(fn) { pending = fn(cx) },
}
const sid = '00000000-1111-2222-3333-444444444444'
const start = () => {
  const view = new Focus()
  view.init({}, cx)
  return view
}
const text = e => typeof e === 'string' ? e : e.childNodes.map(text).join(' ')
function find(el, id) {
  if (!el || typeof el === 'string') return
  if (el.elementId === id) return el
  for (const child of el.childNodes) {
    const match = find(child, id)
    if (match) return match
  }
}
async function click(view, id) {
  const item = find(view.render(cx), id)
  assert.ok(item, id + ' should be present')
  item.click({}, cx)
  await pending
}
beforeEach(() => {
  reset({
    options: {warn:true, conversations:true},
    spaces: [{ id: 's', name: 'Store', tabs: [{ id: 'a', name: '1' }, { id: 'b', name: 'Test' }] }],
    panes: [{ pane: 'p', tab: 'a', terminal: 'one', cwd: '/work/store' },
            { pane: 'q', tab: 'b', terminal: 'other', cwd: '/work/store' }],
    terminals: [
      { address: 'one', title: 'Checkout', status: 'done', report: {app:'claude-code'},
        foreground: { pid: 32, argv: ['claude', '--resume', sid, 'secret'] } },
      { address: 'helper', parent: 'one', status: 'working', report: {app:'unrecognized'} },
      { address: 'other', status: 'working', title: 'Other', report: {app:'codex'} },
    ],
  })
})

test('History and tab menu open a dialog, close prompts to archive without ending or reviewing', async () => {
  const v = start()
  v.change('Inbox')
  await click(v, 'history')
  v.change('Spaces')
  v.render(cx).keydown({key:'h'}, cx)
  const actions = new Map(menuActions(v, v.model.tabs.get('a')))
  actions.get('Archive task…')()
  actions.get('Close task')()
  const spec = calls.at(-1)[1]
  assert.equal(spec.props.closeTarget.tab, 'a')
  assert.equal(spec.kind, 'dialog')
  assert.equal(spec.modal, true)
  assert.equal(find(v.render(cx), 'archive-first'), undefined)
  pane.props = { ...spec.props, overlay: 'confirm' }
  await click(start(), 'archive-first')
  assert.deepEqual(calls.map(([name, args]) => [name, args.props?.history?.tab]), [
    ['overlay', undefined], ['overlay', undefined], ['overlay', 'a'],
    ['overlay', undefined], ['close', undefined], ['overlay', 'a'],
  ])
  assert.equal(v.state.records.one.results.length, 1)
})

test('only the actual tab and helper are included, screen excerpts are opt-in and bounded', () => {
  const v = start()
  v.render(cx)
  const reads = []
  pane.rows = (id, from, count) => {
    reads.push([id,from,count])
    return id === 'one' ? null : {total:400, rows:[
      {cells:[{text:'hello'}], wrapped:true}, {cells:[{text:'!'}]},
    ]}
  }
  const [tab] = historyTabs(v.model, 'a', false)
  assert.equal(tab.name, 'Task 1')
  assert.deepEqual(tab.agents.map(a => a.id), ['one', 'helper'])
  assert.equal(tab.agents[0].session, sid)
  assert.equal(tab.agents[1].parent, 'one')
  assert.doesNotMatch(JSON.stringify(tab), /secret/)
  assert.deepEqual(reads, [])
  assert.equal(historyTabs(v.model, 'a', true)[0].agents[1].excerpt, 'hello!')
  assert.deepEqual(reads.at(-1), ['helper', 272, 128])
  v.model.tabs.get('a').space.machine = 'remote'
  assert.equal(historyTabs(v.model, 'a', true)[0].agents[1].excerpt, undefined)
  assert.equal(reads.length, 3)
})

function fixture(t, history) {
  const home = mkdtempSync(join(tmpdir(), 'history-test-'))
  t.after(() => rmSync(home, {recursive:true, force:true}))
  const logs = join(home, '.claude/projects/store')
  mkdirSync(logs, {recursive:true})
  writeFileSync(join(logs, sid + '.jsonl'), ['user','assistant'].map(role =>
    JSON.stringify({type:role, sessionId:sid, cwd:'/work/store', message:{role,content:role === 'user'
      ? 'Find the pin' : 'Pin found in [file](https://example.invalid)'}})).join('\n'))
  const mod = join(home, 'mods/herdr-watchdesk')
  mkdirSync(mod, {recursive:true})
  for (const name of ['transcripts.py','archive.py','codex_answer.py'])
    cpSync(new URL('../mods/herdr-watchdesk/' + name, import.meta.url), join(mod, name))
  Object.assign(pane, {checking:false, home, props:{history,overlay:'dialog'},
    write(path, content, expected) {
      assert.equal(expected,null)
      assert.ok(path.startsWith(home + '/data/herdr-watchdesk-history/'))
      writeFileSync(path, content, {flag:'wx'})
    },
    exec(bin,args) {
      assert.equal(bin, '/usr/bin/python3')
      assert.deepEqual(args.slice(0,4), ['-I','-B', join(mod,'archive.py'), home])
      assert.doesNotMatch(args.join(' '), /secret|the pin/)
      return { code:0, stdout:execFileSync(bin,args,{encoding:'utf8',env:{HOME:home, TMPDIR:home, PATH:'/usr/bin:/bin'}}) }
    },
  })
}

test('real isolated helper from preview to saved tab, reopen, search, read, back and escape', async t => {
  fixture(t, {tab:'a'})
  let view = start()
  await pending
  assert.match(text(view.render(cx)), /1 of 2 agents with text Save partial snapshot/)
  await click(view, 'save')
  assert.match(text(view.render(cx)), /Partial snapshot saved/)
  assert.deepEqual(readdirSync(join(pane.home, 'data/herdr-watchdesk-history')).map(p=>p.split('.').at(-1)), ['json'])
  pane.props.history = {}
  view = start()
  await pending
  await click(view,'Active')
  view.input.set_value('The PIN')
  view.input.fire('submit',cx)
  await pending
  assert.match(text(view.render(cx)), /Find the pin/)
  pane.terminals = pane.spaces = pane.panes = []
  await click(view,'Archived')
  assert.equal(view.list.total,1)
  view.render(cx).keydown({key:'enter'},cx)
  await pending
  assert.match(text(view.render(cx)), /Pin found in \[file\]/)
  await click(view,'whole-tab')
  assert.equal(view.list.total,2)
  await click(view,'conversation-0')
  view.render(cx).keydown({key:'escape'},cx)
  assert.equal(view.page,null)
  view.render(cx).keydown({key:'escape'},cx)
  assert.deepEqual(calls.at(-1),['close','dialog'])
  assert.ok(calls.every(([name])=>['exec','unlink','close'].includes(name)))
})

test('empty history, absent tab, explicit refresh after missing helper and no side effects during checks', async t => {
  pane.props = {history:{}}
  start()
  assert.equal(calls.length,0)
  fixture(t,{})
  const view = start()
  await pending
  await click(view,'Archived')
  assert.match(text(view.render(cx)), /No archived conversations/)
  view.input.set_value('absent')
  await click(view,'search-history')
  assert.match(text(view.render(cx)), /No matches/)
  pane.exec = () => { throw Error() }
  await click(view,'refresh')
  assert.match(text(view.render(cx)), /History unavailable/)
  assert.equal(find(view.render(cx),'save'),undefined)
})

test('ambiguous Codex title across tabs is rejected even for a single-tab preview', () => {
  pane.terminals[0] = { address:'one', status:'done', report:{app:'codex'}, title:'Other | store' }
  const v = start()
  v.render(cx)
  const first = () => historyTabs(v.model, 'a', false)[0].agents[0]
  assert.equal(first().conflict, true)
  pane.panes[1].cwd = '/different/store'
  v.render(cx)
  assert.equal(first().conflict, undefined)
})

test('ended Focus records retain the original Codex folder and title for the open tab', () => {
  const v = start()
  v.state.records.old = {
    name:'Finished', tab:'a', ended:true, status:'idle',
    results:[{title:'Original', codexCwd:'/work/store', at:123}],
  }
  v.render(cx)
  const agent = historyTabs(v.model, 'a', false)[0].agents.find(a => a.id === 'old')
  assert.equal(agent.provider,'codex')
  assert.equal(agent.title,'Original')
  assert.equal(agent.cwd,'/work/store')
  assert.equal(agent.ended,true)
  assert.equal(agent.completed,123)
})

function sidebar(page = 'Spaces', query = '') {
  const previous = { checking:pane.checking, props:pane.props }
  pane.checking = true
  pane.props = {}
  try {
    const view = start()
    view.state.page = page
    view.state.folds = { s:false, a:false, b:false, 'group:done':false }
    view.query = query
    view.render(cx)
    return view
  } finally {
    Object.assign(pane, previous)
  }
}

const ids = view => view.list.map(r => r.id)
const noCommands = () => assert.ok(calls.every(([name]) => ['exec','unlink','close'].includes(name)))

test('save hides only the target in Spaces and persists across views, unarchive preserves snapshots and agents', async t => {
  fixture(t, {tab:'a'})
  pane.options = { ...pane.options, helpers:true, reveal:true, empty:true }
  pane.spaces[0].active = pane.spaces[0].tabs[0].active = pane.panes[0].focused = true
  pane.terminals[0].created_ms = 100
  pane.terminals[0].parent = 'other' // Also appears under the other tab.
  const before = sidebar()
  assert.ok(ids(before).includes('a'))
  const view = start()
  await pending
  assert.equal(pane.shared, undefined)
  await click(view,'save')
  assert.match(text(view.render(cx)), /Unarchive task/)
  assert.equal(text(view.render(cx)).match(/Unarchive task/g).length,1)
  const file = join(pane.home,'data/herdr-watchdesk-history', view.saved + '.json')
  const snapshot = readFileSync(file,'utf8')
  pane.shared = JSON.parse(JSON.stringify(pane.shared))
  assert.doesNotMatch(JSON.stringify(pane.shared), /secret|the pin|Checkout/)
  const after = sidebar()
  assert.deepEqual(ids(after), ['s','b','other'])
  assert.deepEqual(ids(sidebar('Spaces','Checkout')), [])
  assert.equal(after.state.last,undefined)
  assert.deepEqual(after.counts,before.counts)
  assert.equal(after.state.records.one.results.length, 1)
  assert.ok(ids(sidebar('Agents')).includes('one'))
  pane.props.history = {}
  const library = start()
  await pending
  await click(library,'Archived')
  await click(library,'visibility-a')
  pane.shared = JSON.parse(JSON.stringify(pane.shared))
  assert.deepEqual(ids(sidebar()),ids(before))
  assert.equal(readFileSync(file,'utf8'),snapshot)
  assert.match(text(library.render(cx)),/Hide task from Spaces/)
  noCommands()
})

function legacySnapshots(count = 2) {
  const folder = join(pane.home,'data/herdr-watchdesk-history')
  mkdirSync(folder,{recursive:true, mode:0o700})
  for (let i=0; i<count; i++) {
    const archive = 'previous-' + i
    const data = {archive, version:1, saved:'2026-02-01T00:00:00.000+00:00',
      id:'a', space:'s', machine:'Local', name:'Tab 3', project:'Original',
      agents:['one','helper'].map(id => ({id,name:id,provider:'codex',source:'Session ID',
        messages:[{role:'assistant', text:'Legacy conversation'}]}))}
    writeFileSync(join(folder, archive + '.json'),JSON.stringify(data))
  }
  return folder
}

test('older duplicate snapshots never auto-hide a tab and have one reversible action without new files', async t => {
  fixture(t,{})
  const folder = legacySnapshots()
  const before = readdirSync(folder).map(name => readFileSync(join(folder,name),'utf8'))
  const view = start()
  await pending
  await click(view,'Archived')
  assert.equal(view.list.total,4)
  assert.equal(pane.shared,undefined)
  assert.ok(ids(sidebar()).includes('a'))
  assert.equal(text(view.render(cx)).match(/Hide task from Spaces/g).length,1)
  await click(view,'visibility-a')
  assert.ok(!ids(sidebar()).includes('a'))
  assert.equal(text(view.render(cx)).match(/Unarchive task/g).length,1)
  await click(view,'visibility-a')
  assert.ok(ids(sidebar()).includes('a'))
  assert.deepEqual(readdirSync(folder).map(name => readFileSync(join(folder,name),'utf8')),before)
  pane.spaces[0].tabs = [pane.spaces[0].tabs[1]]
  assert.equal(find(view.render(cx),'visibility-a'),undefined)
  assert.match(text(view.render(cx)),/Snapshot only/)
  await click(view,'conversation-0')
  assert.match(text(view.render(cx)),/Legacy conversation/)
  noCommands()
})

test('failed save or changed messages leave the live tab visible and retry is safe', async t => {
  fixture(t,{tab:'a'})
  const view = start()
  await pending
  const write = pane.write
  pane.write = () => { throw Error('no space') }
  await click(view,'save')
  assert.match(text(view.render(cx)),/History unavailable/)
  assert.ok(ids(sidebar()).includes('a'))
  pane.write = write
  await click(view,'refresh')
  pane.terminals[0].title = 'Changed'
  await click(view,'save')
  assert.match(text(view.render(cx)), /changed/)
  assert.equal(pane.shared, undefined)
  assert.deepEqual(readdirSync(join(pane.home,'data/herdr-watchdesk-history')),[])
  await click(view,'refresh')
  pane.sharedError = true
  await click(view,'save')
  assert.match(text(view.render(cx)), /Could not update task visibility/)
  assert.ok(ids(sidebar()).includes('a'))
  pane.sharedError = false
  await click(view,'visibility-a')
  assert.ok(!ids(sidebar()).includes('a'))
  pane.sharedError = true
  await click(view,'visibility-a')
  assert.ok(!ids(sidebar()).includes('a'))
  pane.sharedError = false
  assert.equal(readdirSync(join(pane.home,'data/herdr-watchdesk-history')).length,1)
  noCommands()
})

test('renaming keeps a mark, machine, space, stale terminal and stale button do not match', () => {
  pane.checking = false
  pane.terminals[0].created_ms = 1000
  const live = tabLinks().get('a')
  const entry = { ...live, archive:'copy' }
  const legacy = { ...entry, anchors:undefined, saved:'1970-01-01T00:00:00Z', agentIds:['one'] }
  assert.equal(linkedTab(legacy, tabLinks()), undefined)
  assert.equal(linkedTab({...entry,machine:'remote'},tabLinks()),undefined)
  assert.equal(linkedTab({...entry,space:'different'},tabLinks()),undefined)
  assert.equal(linkedTab({...entry,id:'b'},tabLinks()),undefined)
  changeVisibility(entry,true,live.anchors)
  pane.spaces[0].tabs[0].name = 'Custom title'
  pane.spaces[0].name = 'New name'
  assert.equal(tabLinks().get('a').hidden,true)
  pane.terminals[0].created_ms++
  assert.equal(tabLinks().get('a').hidden,false)
  assert.match(changeVisibility(entry,true,live.anchors),/changed/)
  assert.ok(ids(sidebar()).includes('a'))
  noCommands()
})

test('missing archive file cannot strand an archived tab', async t => {
  fixture(t,{})
  const folder = legacySnapshots(1)
  const view = start()
  await pending
  await click(view,'Archived')
  await click(view,'visibility-a')
  writeFileSync(join(folder,'previous-0.json'),'{')
  await click(view,'refresh')
  assert.match(text(view.render(cx)),/unreadable archives/)
  await click(view,'visibility-a')
  assert.ok(ids(sidebar()).includes('a'))
  noCommands()
})

test('a successful-looking response from a different tab never hides anything', async t => {
  fixture(t,{tab:'a'})
  const v = start()
  await pending
  const execute = pane.exec
  pane.exec = (bin,args) => {
    if (args.length === 4) return execute(bin,args)
    return {code:0,stdout:JSON.stringify({saved:'unverified', digest:v.digest,
      entries:[{archive:'unverified', id:'b', space:'s', machine:'Local', count:2}]})}
  }
  v.digest = v.list.digest
  await click(v,'save')
  assert.match(text(v.render(cx)),/Could not verify/)
  assert.equal(v.saved,undefined)
  assert.equal(pane.shared,undefined)
  noCommands()
})

test('same-named tabs in grouped projects remain independent', () => {
  pane.options.group_spaces = true
  pane.checking = false
  const second = pane.spaces[0].tabs.pop()
  second.name = '1'
  pane.spaces.push({id:'s2', name:'Store', tabs:[second]})
  const live = tabLinks().get('a')
  const snapshot = { ...live, archive:'saved' }
  changeVisibility(snapshot,true,live.anchors)
  assert.deepEqual(ids(sidebar()),['s','b','other'])
  assert.ok(ids(sidebar('Agents')).includes('one'))
  changeVisibility(snapshot,false,live.anchors)
  assert.ok(ids(sidebar()).includes('a'))
  assert.ok(ids(sidebar()).includes('b'))
  noCommands()
})

test('tab replacement between saving and acknowledgement keeps the replacement visible', async t => {
  fixture(t,{tab:'a'})
  const v = start()
  await pending
  const execute = pane.exec
  pane.exec = (bin,args) => {
    const result = execute(bin,args)
    if (args.length > 4) pane.terminals[0].created_ms = 999
    return result
  }
  await click(v,'save')
  assert.match(text(v.render(cx)),/Visibility was not changed/)
  assert.match(text(v.render(cx)),/Snapshot only/)
  assert.equal(pane.shared,undefined)
  assert.ok(ids(sidebar()).includes('a'))
  assert.ok(v.saved)
  noCommands()
})

test('archived-only mode never reads current tabs and deletion requires a second explicit action', async t => {
  fixture(t, {tab:'a'})
  let view = start()
  await pending
  await click(view,'save')
  const folder=join(pane.home,'data/herdr-watchdesk-history')
  const before=readdirSync(folder)
  pane.options={conversations:false}
  pane.props.history={}
  view=start()
  await pending
  assert.equal(view.scope,'Archived')
  assert.ok(!find(view.render(cx),'Active'))
  await click(view,'conversation-0')
  await click(view,'delete-snapshot')
  await click(view,'cancel-delete')
  assert.deepEqual(readdirSync(folder),before)
  await click(view,'delete-snapshot')
  await click(view,'confirm-delete')
  assert.deepEqual(readdirSync(folder),[])
  assert.ok(readdirSync(join(pane.home,'.claude/projects/store')).length)
  assert.ok(pane.terminals.length)
})

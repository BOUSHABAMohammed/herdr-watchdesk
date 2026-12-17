import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, timer, settle } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Watchdesk } = await import('../mods/herdr-watchdesk/main.js')
const { candidates } = await import('../mods/herdr-watchdesk/idleReview.js')
const { settingsActions } = await import('../mods/herdr-watchdesk/actions.js')
const { MIRROR } = await import('../mods/herdr-watchdesk/storage.js')
const cx = { timer, focus_handle: () => ({ focus() {}, is_focused: () => false }), notify() {}, stop_propagation() {} }
const elements = r => typeof r === 'string' ? [] : [r, ...r.childNodes.flatMap(elements)]
const find = (tree,id) => elements(tree).find(n => n.elementId === id)
const click = (tree,id) => find(tree,id).click({click_count:1},cx)
let state, raw, agent, view
const list = () => candidates(structuredClone(state), 5) || []
beforeEach(() => {
  const since = Date.now()-7200000
  state = { hiddenSpaces:['s'],records:{},pins:{},rev:5 }
  raw = {address:'t1',created_ms:since-120000,state:'live',status:'idle',status_ms:since,
    program:{agent:true,key:'codex'},turn:1,labels:{'herdr.seen':'1'},foreground:{pid:12},report:{app:'codex',state:'idle'}}
  agent = {address:'t1',app:'codex',pane:'p',tab:'tb',space:'s',status:'idle',since,seq:83}
  reset({checking:false,machines:[{name:null,layout:'ready'}],shared:{[MIRROR]:JSON.stringify(state)},
    spaces:[{id:'s',name:'Watch',tabs:[{id:'tb',name:'1',panes:1}]}],
    panes:[{pane:'p',terminal:'t1',tab:'tb',status:'idle',name:'Watch QA'}],
    agents:[agent],terminals:[raw]})
})
function open() {
  const item = settingsActions({state:{hiddenSpaces:[]},mirrorRev:5}).find(([s])=>s==='Review idle agents…')
  item[1]()
  pane.props = {...calls[0][1].props,overlay:'review'}
  view = new Watchdesk()
  view.init({},cx)
  const tree = view.render(cx)
  assert.match(find(tree,'idle-t1').accessible,/Hidden space.*2h/)
  click(tree,'idle-t1')
  return view.render(cx)
}
test('hidden pane opens existing confirmation and closes only after explicit approval',()=>{
  const tree=open()
  assert.match(tree.accessible,/Hidden space.*also closes the space/)
  assert.equal(calls.length,1)
  click(tree,'close')
  click(tree,'close')
  assert.deepEqual(calls.slice(1), [['pane.close', {pane:'p'}]])
  pane.spaces = pane.agents = pane.terminals = pane.panes = []
  view.render(cx)
  settle(cx)
  assert.deepEqual(calls.at(-1), ['close','review'])
})
test('confirmation defaults to cancel',()=>{
  open().keydown({key:'enter'},cx)
  assert.ok(find(view.render(cx), 'idle-t1'))
  assert.equal(calls.length, 1)
})
test('visible Claude and Codex panes, oldest first',()=>{
  state.hiddenSpaces=[]
  pane.spaces[0].tabs[0].panes=2
  pane.panes.push({...pane.panes[0],pane:'p2',terminal:'t2'})
  pane.agents.push({...agent,pane:'p2',address:'t2',app:'claude-code',since:agent.since-1000})
  pane.terminals.push({...raw,address:'t2',status_ms:raw.status_ms-1000,program:{agent:true,key:'claude'},report:{app:'claude-code',state:'idle'}})
  assert.deepEqual(list().map(i=>i.target.terminal),['t2','t1'])
})
for (const [event,change] of Object.entries({
  'missing PID':()=>delete raw.foreground, 'missing turn':()=>delete raw.turn,
  'missing raw report':()=>delete raw.report, 'mismatched provider':()=>raw.report.app='claude',
  'unseen turn':()=>raw.labels['herdr.seen']='0', 'missing pane status':()=>pane.panes[0].status=null,
  'stale mirror':()=>state.rev=4, 'wrong space':()=>agent.space='other',
  'archived tab':()=>pane.shared['herdr-watchdesk.archivedTab.v1.["Local","s","tb"]']={
    archive:'snapshot',anchors:[{id:'t1',created:raw.created_ms}]},
  working:()=>raw.status='working', approval:()=>agent.status='blocked',
  focused:()=>pane.panes[0].focused=true, pinned:()=>agent.pinned=true,
  'pinned project':()=>state.pins.s=true, 'pinned tab':()=>state.pins.tb=true,
  'pinned row':()=>state.pins.t1=true, 'pinned in core':()=>raw.labels['herdr.pinned']='1',
  'new reply':()=>raw.status='done', 'unreviewed reply':()=>state.records.t1={results:[{key:'r'}]},
  ended:()=>raw.state='finished', 'unavailable mirror':()=>state.unavailable=true,
  'no timer':()=>agent.since=null, 'recent activity':()=>raw.status_ms=Date.now(),
  'live child':()=>pane.terminals.push({address:'t3',parent:'t1',state:'live'}),
  'child agent':()=>raw.parent='other', shell:()=>raw.program.shell=true,
  'missing report':()=>pane.agents=[], 'disconnected':()=>pane.machines=[],
  remote:()=>pane.spaces[0].machine='remote', 'partial tab':()=>pane.spaces[0].tabs[0].panes=2,
})) test('exclude and revalidate: '+event,()=>{
  const tree=open()
  change()
  pane.shared[MIRROR]=JSON.stringify(state)
  assert.deepEqual(list(),[])
  click(tree,'close')
  assert.equal(calls.length,1)
  assert.equal(find(view.render(cx),'close'),undefined)
})
for (const mutate of [()=>raw.created_ms++,()=>raw.turn++,()=>raw.foreground.pid++,()=>agent.seq++])
  test('refuse a replaced or changed session: '+mutate.toString(),()=>{
    const tree=open()
    mutate()
    click(tree,'close')
    assert.equal(calls.length,1)
  })

test('Herdr 0.1.21 supplies agent time even when the terminal time is null', () => {
  raw.status_ms = null
  raw.turn = 0
  assert.equal(list()[0].since, agent.since)
  agent.since = Date.now()
  assert.deepEqual(list(), [])
})

test('a native receipt clears only its own Claude bookmark without a separate review action', () => {
  agent.app = raw.report.app = 'claude-code'
  raw.program.key = 'claude'
  raw.status = raw.report.state = 'done'
  raw.status_ms = null
  assert.equal(list().length, 1)
  state.records.t1 = { results: [{key: 'old', at: agent.since - 1}], done: true, stamp: raw.turn }
  assert.deepEqual(list(), [])
  delete state.records.t1
  raw.labels['herdr.seen'] = '0'
  assert.deepEqual(list(), [])
})

test('a stale confirmation stays cancelled when focus moves away again', () => {
  const tree = open()
  agent.focused = true
  assert.equal(find(view.render(cx), 'close'), undefined)
  agent.focused = false
  click(tree, 'close')
  assert.equal(find(view.render(cx), 'close'), undefined)
  assert.equal(calls.length, 1)
})

test('palette navigation and escape work in French', () => {
  pane.options = { language: 'fr' }
  const sidebar = new Watchdesk()
  Object.assign(sidebar, {state, mirrorRev: 5, flush() {}})
  sidebar.command('idle-review')
  pane.props = {...calls[0][1].props, overlay: 'review'}
  view = new Watchdesk()
  view.init({}, cx)
  const tree = view.render(cx)
  assert.match(find(tree, 'idle-t1').accessible, /Projet masqué/)
  tree.keydown({key:'down'}, cx)
  view.render(cx).keydown({key:'enter'}, cx)
  find(view.render(cx), 'confirm-close').keydown({key:'escape'}, cx)
  const list = view.render(cx)
  assert.ok(find(list, 'idle-t1'))
  list.keydown({key:'escape'}, cx)
  assert.deepEqual(calls.slice(1), [['close', 'review']])
})

test('review two split panes without reopening or reusing the previous confirmation', () => {
  pane.spaces[0].tabs[0].panes = 2
  pane.panes.push({...pane.panes[0], pane:'p2', terminal:'t2'})
  pane.agents.push({...agent, pane:'p2', address:'t2'})
  pane.terminals.push({...raw, address:'t2'})
  const first = open()
  click(first, 'close')
  pane.spaces[0].tabs[0].panes = 1
  for (const items of [pane.panes, pane.agents, pane.terminals]) items.shift()
  const next = view.render(cx)
  settle(cx)
  assert.equal(find(next, 'idle-t1'), undefined)
  click(next, 'idle-t2')
  click(first, 'close')
  assert.deepEqual(calls.slice(1), [['pane.close', {pane:'p'}]])
  const second = view.render(cx)
  assert.ok(find(second, 'cancel').activeDescendant)
  assert.match(second.accessible, /also closes the space/)
  click(second, 'close')
  pane.spaces = pane.agents = pane.terminals = pane.panes = []
  view.render(cx)
  settle(cx)
  assert.deepEqual(calls.slice(2), [['pane.close', {pane:'p2'}], ['close','review']])
})

test('a temporarily empty list cannot dismiss a repopulated or disconnected review', () => {
  click(open(), 'close')
  agent.focused = true
  view.render(cx)
  agent.focused = false
  settle(cx)
  assert.ok(find(view.render(cx), 'idle-t1'))
  pane.machines = []
  view.render(cx)
  settle(cx)
  assert.equal(calls.length, 2)
})

function agentsSidebar() {
  pane.checking = true
  pane.options = {row_actions:'hover', helpers:true}
  const sidebar = new Watchdesk()
  sidebar.init({}, cx)
  sidebar.state.page = 'Agents'
  sidebar.state.hiddenSpaces = state.hiddenSpaces
  sidebar.mirrorRev = 5
  return sidebar
}

test('Agents hover closes a recent idle agent only after revalidation and confirmation', () => {
  raw.status_ms = agent.since = Date.now() - 500
  assert.deepEqual(list(), [])
  const sidebar = agentsSidebar()
  const root = sidebar.render(cx)
  assert.equal(find(root, 'close-pane-p'), undefined)
  const index = sidebar.list.findIndex(r => r.id === 't1')
  find(root, 'row' + index).hoverChange(true, cx)
  click(sidebar.render(cx), 'close-pane-p')
  pane.checking = false
  pane.props = {...calls.at(-1)[1].props, overlay:'agent'}
  view = new Watchdesk()
  view.init({}, cx)
  const dialog = view.render(cx)
  assert.ok(find(dialog, 'cancel').activeDescendant)
  click(dialog, 'close')
  assert.deepEqual(calls.slice(-2), [['close','agent'], ['pane.close',{pane:'p'}]])
})

function manualDialog() {
  const sidebar = agentsSidebar()
  pane.options.row_actions = 'always'
  pane.options.review_rows = false
  sidebar.state.records = structuredClone(state.records)
  sidebar.state.pins = state.pins
  pane.shared[MIRROR] = JSON.stringify(state)
  click(sidebar.render(cx), 'close-pane-p')
  pane.checking = false
  pane.props = {...calls.at(-1)[1].props, overlay:'manual'}
  view = new Watchdesk()
  view.init({}, cx)
  return view.render(cx)
}

for (const [name, change] of Object.entries({
  focused: () => agent.focused = pane.panes[0].focused = true,
  'Herdr pin': () => raw.labels['herdr.pinned'] = '1',
  'Watchdesk pin': () => state.pins.t1 = true,
  'pinned project': () => state.pins.s = true,
  'saved reply': () => state.records.t1 = {results:[{key:'pending'}]},
  'new reply': () => {
    raw.status = raw.report.state = agent.status = pane.panes[0].status = 'done'
    raw.labels['herdr.seen'] = '0'
  },
})) test('Agents allows manual confirmation only, strict review excludes ' + name, () => {
  change()
  assert.deepEqual(list(), [])
  const dialog = manualDialog()
  assert.ok(find(dialog, 'cancel').activeDescendant)
  if (name.includes('reply')) assert.match(dialog.accessible, /unreviewed replies.*Check Inbox/)
  assert.equal(calls.length, 1)
  click(dialog, 'close')
  assert.deepEqual(calls.slice(1), [['close','manual'], ['pane.close',{pane:'p'}]])
})

for (const [name, change] of Object.entries({
  working: () => agent.status = 'working',
  waiting: () => raw.report.state = 'blocked',
  'changed process': () => raw.foreground.pid++,
  'new reply after confirmation opened': () => {
    state.records.t1 = {results:[{key:'new'}]}
    pane.shared[MIRROR] = JSON.stringify(state)
  },
})) test('Agents refuses a stale confirmation for ' + name, () => {
  const dialog = manualDialog()
  change()
  click(dialog, 'close')
  assert.equal(calls.length, 1)
  assert.equal(find(view.render(cx), 'close'), undefined)
})

test('Agents rejects stale row clicks and hides working and blocked actions', () => {
  const sidebar = agentsSidebar()
  pane.options.row_actions = 'always'
  const original = sidebar.render(cx)
  for (const status of ['working', 'blocked']) {
    agent.status = status
    assert.equal(find(sidebar.render(cx), 'close-pane-p'), undefined)
  }
  click(original, 'close-pane-p')
  assert.equal(calls.length, 0)
})

test('last hidden idle pane is revalidated after the replacement starts', async () => {
  pane.options = {keep_spaces:true}
  const dialog = open()
  let pending
  const context = {...cx, sleep:async () => {}, spawn(fn) { pending = fn(context) }}
  find(dialog,'close').click({},context)
  assert.deepEqual(calls.at(-1), ['tab.new',{space:'s',focus:false}])
  pane.spaces[0].tabs.push({id:'next',name:'2',panes:1})
  pane.panes.push({pane:'new',tab:'next',terminal:'shell'})
  pane.terminals.push({address:'shell',state:'live'})
  raw.status = 'working'
  await pending
  assert.equal(calls.at(-1)[0], 'notify')
  assert.ok(!calls.some(([name]) => name === 'pane.close'))
})

test('receipts survive later turns and never clear an older unseen bookmark', () => {
  raw.status = raw.report.state = 'done'
  const saved = structuredClone(state)
  assert.equal(candidates(saved, 5).length, 1)
  assert.equal(saved.records.t1.results[0].seen, true)
  raw.turn++
  assert.deepEqual(candidates(saved, 5), [])
  raw.labels['herdr.seen'] = String(raw.turn)
  assert.equal(candidates(saved, 5).length, 1)
  assert.equal(saved.records.t1.results.length, 2)
  delete saved.records.t1.results[1].seen
  assert.deepEqual(candidates(saved, 5), [])
  assert.equal(saved.records.t1.results[1].seen, undefined)
  assert.deepEqual(calls, [])
})

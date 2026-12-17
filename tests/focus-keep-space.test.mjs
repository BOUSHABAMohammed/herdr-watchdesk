import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset, timer } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Watchdesk } = await import('../mods/herdr-watchdesk/main.js')
const { default: Tabs } = await import('../mods/herdr-watchdesk-tabs/main.js')
const { menuActions } = await import('../mods/herdr-watchdesk/actions.js')
const { ensureTerminal } = await import('../mods/herdr-watchdesk/keepSpace.js')
const { closeCommand } = await import('../mods/herdr-watchdesk/closing.js')
const commandFor = name => closeCommand(name, () => ({records:{}, hiddenSpaces:[], pins:{}}))
let sidebar, modal, task
const cx = {
  timer, focus_handle: () => ({focus() {}, is_focused: () => false}),
  notify() {}, stop_propagation() {}, sleep: async () => {},
  spawn(fn) { task = fn(cx) },
}
function find(tree, id) {
  if (typeof tree === 'string') return
  if (tree.elementId === id) return tree
  for (const child of tree.childNodes) {
    const result = find(child, id)
    if (result) return result
  }
}
function click(tree, id) {
  find(tree, id).click({click_count:1}, cx)
}
function replacement() {
  pane.spaces[0].tabs.push({id:'new', name:'2', panes:1})
  pane.panes.push({tab:'new', pane:'q', terminal:'shell'})
  pane.terminals.push({address:'shell', state:'live', program:{shell:true}})
}
beforeEach(() => {
  reset({
    options:{keep_spaces:true, shells:true, empty:true},
    spaces:[{id:'s', name:'Home', active:true, tabs:[{id:'t', name:'1', active:true, panes:1}]}],
    panes:[{pane:'p', tab:'t', terminal:'a', focused:true}],
    terminals:[{address:'a', created_ms:123, state:'live', program:{shell:true}}],
    machines:[{name:null, layout:'ready'}],
  })
  sidebar = new Watchdesk()
  sidebar.init({}, cx)
  sidebar.render(cx)
  task = null
})
function confirm(command) {
  commandFor(command)
  assert.equal(calls[0][0], 'overlay')
  pane.props = {...calls[0][1].props, overlay:'approval'}
  modal = new Watchdesk()
  modal.init({}, cx)
  const tree = modal.render(cx)
  assert.match(tree.accessible, /fresh terminal will keep this space open/)
  return tree
}
for (const kind of ['tab','pane']) {
  test('last ' + kind + ' waits for a live replacement in the same space', async () => {
    const dialog = confirm('close-' + kind)
    pane.onRun = name => { if (name === 'tab.new') replacement() }
    click(dialog, 'close')
    click(dialog, 'close')
    assert.deepEqual(calls.slice(1), [['tab.new',{space:'s', focus:false}]])
    await task
    assert.deepEqual(calls.slice(2), [['close','approval'], [kind+'.close',kind==='tab'?{id:'t'}:{pane:'p'}]])
  })
}
test('cancel before confirmation starts no shell', () => {
  click(confirm('close-pane:p'), 'cancel')
  assert.deepEqual(calls.slice(1), [['close','approval']])
})
test('a failed replacement cannot remove the original', async () => {
  click(confirm('close-tab:t'), 'close')
  await task
  assert.deepEqual(calls.map(c => c[0]), ['overlay','tab.new','notify'])
})
test('a replaced terminal cannot inherit the decision', async () => {
  const tree = confirm('close-pane')
  click(tree, 'close')
  replacement()
  pane.terminals[0].created_ms++
  await task
  assert.equal(calls.at(-1)[0], 'notify')
  assert.ok(!calls.some(([name]) => name === 'pane.close'))
})
test('a different space cannot count as a replacement', async () => {
  pane.spaces.push({id:'other', tabs:[{id:'new'}]})
  pane.panes.push({tab:'new', terminal:'b'})
  pane.terminals.push({address:'b', state:'live'})
  await assert.rejects(ensureTerminal('s','t',cx), /did not start/)
})
test('ordinary splits and sibling tabs close without extra shells', () => {
  pane.spaces[0].tabs[0].panes = 2
  pane.panes.push({tab:'t',pane:'q',terminal:'b'})
  commandFor('close-pane:q')
  replacement()
  commandFor('close-tab:t')
  assert.deepEqual(calls, [['pane.close',{pane:'q'}], ['tab.close',{id:'t'}]])
})
test('explicit space action requests native confirmation and no replacement', () => {
  menuActions(sidebar, sidebar.model.roots[0]).find(([s]) => s === 'Close space…')[1]()
  assert.deepEqual(calls, [['space.close',{id:'s'}]])
})
test('stale buttons never substitute the active tab', () => {
  commandFor('close-tab:gone')
  commandFor('close-pane:gone')
  assert.deepEqual(calls, [])
})
test('pane header and context menu send the clicked ID', () => {
  pane.props = {pane:'p'}
  const header = new Tabs()
  header.init({},cx)
  header.childView.hovered = true
  click(header.render(cx), 'ph-x-p')
  pane.props = {overlay:'popup', tab:'tab', target:{id:'t',space:'s'}}
  const menu = new Tabs()
  menu.init({},cx)
  click(menu.render(cx),'mi-2')
  assert.deepEqual(calls,[['herdr-watchdesk.close-pane:p'],['close','popup'],['herdr-watchdesk.close-tab:t']])
})

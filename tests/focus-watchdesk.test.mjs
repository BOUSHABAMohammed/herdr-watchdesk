import test, { beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
import { calls, mountDialog, pane, reset } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { selectTab } = await import('../mods/herdr-watchdesk-tabs/sidebar.js')
const { supervise, requests, toggleSnooze, roleKey, projectKey } = await import('../mods/herdr-watchdesk/supervision.js')
const { menuActions } = await import('../mods/herdr-watchdesk/actions.js')
const { preview } = await import('../mods/herdr-watchdesk/tips.js')
const { python } = await import('../mods/herdr-watchdesk/python.js')
const options = JSON.parse(readFileSync(new URL('../layouts/herdr-watchdesk.json', import.meta.url))).options
const defaults = Object.fromEntries(Object.entries(options).map(([key,o]) => [key,o.default]))
let v, pending, scrolled
const cx = { focus_handle: () => ({focus(){},is_focused:()=>true}), stop_propagation(){},notify(){},
  spawn(fn){ pending = fn(cx) }, timer:{after(){}} }
const render = () => v.render(cx)
const ids = () => v.list.filter(r=>r.kind==='node').map(r=>r.id)
const selected = () => v.list[v.at]?.id
function get(el, id) {
  if (!el || typeof el === 'string') return
  if (el.elementId === id) return el
  for (const c of el.childNodes) {
    const found = get(c,id)
    if (found) return found
  }
}
const click = id => get(render(),id).click({},cx)
const dialog = () => mountDialog(Focus,v,cx)
async function startTeam(task='') {
  action(v.model.roots[0],'Start team…')
  const d=dialog()
  await pending
  d.copy.task.set_value(task)
  d.click('start-team')
  await pending
  render()
  return d
}
function action(i,title) { new Map(menuActions(v,i)).get(title)() }
const item = id => v.model.items.get(id)
function agent(address, status, kind) {
  return { address, title: 'Task ' + address, status, status_ms:100, program:{agent:true,key:'codex',name:'Codex'},
    report:{state:status,kind,model:'Model A',msg:'Activity ' + address} }
}
// The team tab gets a unique temporary name. Each pane runs the command it was launched with.
const tempName=()=>calls.find(([k])=>k==='tab.new')[1].name
const lastArgv=()=>calls.filter(([k])=>k==='tab.new'||k==='pane.split').at(-1)[1].argv
function launched(id){ return {...agent(id,'idle'),argv:['/bin/zsh','-lic','"$@"; exec "$0" -li','/bin/zsh',...lastArgv()]} }
beforeEach(()=>{
  reset({options:{...defaults}, machines:[{name:null,layout:'ready'}],
    spaces:[{id:'s',name:'Store',active:true,tabs:[{id:'t',name:'1',active:true},{id:'u',name:'2'}]}],
    panes:[{tab:'t',pane:'p',terminal:'a',focused:true},{tab:'u',pane:'q',terminal:'b'}],
    terminals:[agent('a','working'),agent('b','blocked','permission'),{...agent('c','blocked','question'),parent:'a'}]})
  v = new Focus()
  v.init({},cx)
  v.scroll.scroll_to_item = n => { scrolled=n }
  render()
})

test('clicking the selected horizontal tab reopens its project and scrolls to its active pane only once',()=>{
  v.state.folds={s:true,t:true,u:true}
  render()
  assert.deepEqual(ids(),['s'])
  selectTab('t')
  render()
  assert.deepEqual(ids(),['s','t','a','c','u'])
  assert.equal(selected(),'a')
  assert.equal(scrolled,v.at)
  assert.equal(v.state.folds.u,true)
  v.state.folds.s=true
  render()
  assert.deepEqual(ids(),['s'])
  selectTab('t')
  render()
  assert.equal(selected(),'a')
})

test('horizontal selection waits for the correct tab, leaves Inbox and restores hidden sidebar',()=>{
  pane.layout={children:[{id:'sidebar',hidden:true}]}
  v.change('Inbox')
  selectTab('u')
  render()
  assert.equal(v.state.page,'Inbox')
  assert.deepEqual(calls.slice(0,2),[['tab.select',{id:'u'}],['layout.show',{id:'sidebar'}]])
  pane.spaces[0].tabs.forEach(t=>t.active=t.id==='u')
  pane.panes.forEach(p=>p.focused=p.tab==='u')
  render()
  assert.equal(selected(),'b')
  assert.equal(v.state.page,'Spaces')
})

test('tree click reopens folded active branch, disabled sync respects folds',()=>{
  v.state.folds.t=true
  render()
  click('row1')
  render()
  assert.equal(selected(),'a')
  pane.options.reveal=false
  v.state.folds.t=true
  selectTab('t')
  render()
  assert.ok(!ids().includes('a'))
})

test('explicit reveal of an archived tab is temporary and retains its visibility mark',()=>{
  const key='herdr-watchdesk.archivedTab.v1.["Local","s","t"]'
  pane.shared={[key]:{archive:'saved',anchors:[{id:'a',created:null}]}}
  render()
  assert.ok(!ids().includes('a'))
  v.command('reveal')
  render()
  assert.equal(selected(),'a')
  assert.equal(v.temporaryTab,'t')
  assert.equal(pane.shared[key].archive,'saved')
  v.change('Spaces')
  render()
  assert.ok(!ids().includes('a'))
})

test('stable selection follows the same terminal after priority, sorting and state changes',()=>{
  v.change('Agents')
  render()
  v.move(v.list.findIndex(r=>r.id==='a'))
  pane.terminals[0]=agent('a','blocked','question')
  render()
  assert.equal(selected(),'a')
  v.pin(item('c'))
  render()
  assert.equal(selected(),'a')
})

test('Agents lists one current state. Inbox ignores saved bookmarks and drops resolved requests',()=>{
  pane.terminals[0].status='done'
  render()
  pane.terminals[0]=agent('a','working')
  v.change('Agents')
  render()
  assert.equal(ids().filter(id=>id==='a').length,1)
  assert.ok(!v.list.some(r=>r.status==='done'))
  v.change('Inbox')
  render()
  assert.equal(ids().length,2)
  pane.options.review_rows=true
  pane.terminals[1].status='working'
  render()
  assert.deepEqual(ids(),['c'])
  assert.equal(v.inboxCount,1)
  assert.equal(item('a').results.length,1)
})

test('question precedes permission and next request never types into a terminal',()=>{
  v.command('next')
  render()
  assert.equal(selected(),'c')
  v.command('next')
  render()
  assert.equal(selected(),'b')
  assert.deepEqual(calls,[['terminal.peek',{terminal:'c'}],['pane.focus',{pane:'q'}]])
})

test('snooze expires and a different request immediately overrides it',()=>{
  const now=Date.now()
  toggleSnooze(v,item('c'),now)
  render()
  assert.deepEqual(requests(v).map(i=>i.id),['b'])
  assert.equal(supervise(v,now+600001)[0].id,'c')
  pane.terminals[2].report.kind='permission'
  render()
  assert.equal(requests(v).length,2)
})

test('role labels, tone, live activity, model and filters work for helpers without panes',()=>{
  action(item('c'),'Role or alias…')
  const d=dialog()
  d.copy.input.set_value('Architect')
  d.click('tone-accent')
  d.click('apply-role')
  v.change('Agents')
  v.query='role:arch is:waiting'
  render()
  assert.deepEqual(ids(),['c'])
  assert.equal(item('c').tone,'accent')
  assert.equal(item('c').modelName,'Model A')
  assert.equal(item('c').activity,'Activity c')
  pane.terminals[2].report.state='idle'
  render()
  assert.equal(item('c').activity,'')
})

test('quick filter chips search Agents',()=>{
  click('filters')
  click('is-working')
  render()
  assert.equal(v.state.page,'Agents')
  assert.deepEqual(ids(),['a'])
})

test('Done, Idle and Failed chips separate unread turns from idle agents and failures',()=>{
  pane.terminals[0]=agent('a','done')
  pane.terminals[1]=agent('b','idle')
  pane.terminals[2]={...agent('c','failed'),parent:'a'}
  for(const [word,id] of [['done','a'],['idle','b'],['failed','c']]) {
    click('filters')
    click('is-'+word)
    render()
    assert.equal(v.query,'is:'+word)
    assert.deepEqual(ids(),[id])
    assert.equal(v.list[0].id,'group:'+word)
  }
  v.query='IS:DONE Task a'
  render()
  assert.deepEqual(ids(),['a'])
  pane.terminals[0]=agent('a','idle')
  render()
  assert.deepEqual(ids(),[])
  v.query='is:idle'
  render()
  assert.deepEqual(ids().sort(),['a','b'])
})

test('quiet is an observation, never a failure. Journal is bounded and excludes output',()=>{
  supervise(v,Date.now()+901000)
  assert.ok(item('a').quiet)
  assert.equal(item('a').status,'working')
  for(let n=0;n<105;n++) {
    pane.terminals[0].status=n%2?'working':'idle'
    v.update()
  }
  assert.equal(v.state.journal.length,100)
  assert.ok(!JSON.stringify(v.state.journal).includes('Activity a'))
  v.change('Inbox')
  click('journal')
  const d=dialog()
  assert.ok(d.get('events'))
  d.click('clear-log')
  assert.equal(v.state.journal.length,0)
})

test('muted project retains blocked agents and excludes their notifications',()=>{
  const space=v.model.roots[0]
  action(space,'Mute notifications')
  assert.ok(v.state.muted[projectKey(space)])
  item('a').status='blocked'
  assert.deepEqual(supervise(v),[])
  assert.equal(requests(v).length,3)
})

test('terminal preview reads only on opt-in, bounds output and excludes remote terminals',()=>{
  const reads=[]
  pane.rows=(id,start,count)=>{
    reads.push([id,start,count])
    return {total:10,rows:Array.from({length:count},()=>({cells:[{text:'sample'}]}))}
  }
  const info={title:'Example',summary:[],lines:[]}
  assert.equal(preview(v,item('a'),info),info)
  pane.options.preview_output=true
  assert.equal(preview(v,{...item('a'),id:'host/a'},info),info)
  assert.equal(preview(v,item('a'),info).lines.length,3)
  assert.deepEqual(reads,[['a',0,1],['a',2,8]])
})

test('templates persist program keys and labels only and launch through installed agents',async()=>{
  pane.available=[{key:'codex',installed:true,run:['codex']}]
  pane.terminals[0].argv=['codex','secret']
  action(v.model.tabs.get('t'),'Save as team…')
  assert.equal(v.state.teams.length,0,'nothing is saved before Save team')
  dialog().click('save-team')
  assert.ok(!JSON.stringify(v.state.teams).includes('secret'))
  await startTeam()
  const [kind,args]=calls.at(-1)
  assert.equal(kind,'tab.new')
  assert.deepEqual({...args,name:undefined},{space:'s',name:undefined,argv:['codex']})
  assert.match(args.name,/^Task 1 · starting [0-9a-f]{5}$/)
  pane.spaces[0].tabs[0].active=false
  pane.spaces[0].tabs.push({id:'new',name:tempName(),active:true})
  pane.panes.push({tab:'new',terminal:'d',pane:'newpane'})
  pane.terminals.push(launched('d'))
  render()
  assert.equal(v.state.roles[roleKey(item('d'))].name,'Codex')
  assert.equal(v.launch,null)
  assert.deepEqual(calls.at(-1),['tab.rename',{id:'new',name:'Task 1'}])
  assert.ok(!calls.some(([cmd,args])=>cmd==='notify'&&args.title==='Team launch stopped'),'a completed launch is silent')
})

test('missing interpreter uses PATH and an execution failure is not replayed',async()=>{
  pane.exec=bin=>{ if(bin.startsWith('/')) throw Error('ENOENT'); return {code:1} }
  assert.equal((await python(['-I'],100)).code,1)
  assert.deepEqual(calls.map(c=>c[1]),['/usr/bin/python3','python3'])
})

test('the whole team starts in one new tab. Unexpected panes stop further splits',async()=>{
  pane.available=[{key:'codex',installed:true,run:['codex']}]
  const roles=['Coordinator','Architect','Reviewer'].map(name=>({name,key:'codex'}))
  v.state.teams=[{name:'Debate',roles}]
  await startTeam()
  pane.spaces[0].tabs[0].active=false
  pane.spaces[0].tabs.push({id:'chat',name:tempName(),active:true})
  for (const id of ['d','e','f']) {
    pane.panes.push({tab:'chat',terminal:id,pane:'pane-'+id})
    pane.terminals.push(launched(id))
    render()
  }
  assert.deepEqual(calls.filter(([k])=>k==='pane.split').map(c=>c[1].pane),['pane-d','pane-e'])
  assert.equal(v.state.roles[roleKey(item('f'))].name,'Reviewer')
  assert.equal(v.launch,null)
})

test('project focus restricts Spaces only and the global Inbox includes remote questions',()=>{
  pane.spaces.push({id:'remote/s',machine:'remote',name:'Other',tabs:[{id:'remote/t',name:'Review'}]})
  pane.panes.push({tab:'remote/t',terminal:'remote/a',pane:'remote/p'})
  pane.terminals.push(agent('remote/a','blocked','question'))
  render()
  action(v.model.roots[0],'Focus on this project')
  render()
  assert.ok(!ids().includes('remote/s'))
  v.change('Inbox')
  render()
  assert.ok(ids().includes('remote/a'))
  v.change('Spaces')
  click('all-projects')
  render()
  assert.ok(ids().includes('remote/s'))
})

test('private alerts exclude role and project, detailed alerts preserve the reason',()=>{
  pane.checking=false
  v.options.alerts=true
  v.alert([item('c')])
  assert.equal(calls.at(-1)[1].body,'An agent needs your attention.')
  v.options.private_alerts=false
  v.alert([item('c')])
  assert.match(calls.at(-1)[1].body,/Store.*Needs input/)
})

test('French sidebar preserves internal identifiers and user labels',()=>{
  pane.options.language='fr'
  const inbox=get(render(),'Inbox')
  assert.match(inbox.accessible,/Suivi/)
  inbox.click({},cx)
  assert.ok(get(render(),'next-request'))
  assert.equal(v.state.page,'Inbox')
  assert.equal(v.model.roots[0].name,'Store')
})

test('Windows host uses the Python launcher fallback and excludes the macOS desktop hook',async()=>{
  pane.platform='windows'
  pane.options.desktop=true
  v.desktopAlert('sample')
  pane.exec=bin=>{ if (bin!=='py') throw Error('The system cannot find the file specified'); return {code:0} }
  await python(['-I','script.py'],100)
  assert.deepEqual(calls.map(c=>c[1]),['python3','python','py'])
  assert.deepEqual(calls.at(-1)[2],['-3','-I','script.py'])
})

test('macOS treats notification content as an argument, outside the osascript program',()=>{
  pane.platform='macos'
  pane.options.desktop=true
  const title='Project "Review"'
  v.desktopAlert(title)
  assert.equal(calls[0][1],'/usr/bin/osascript')
  assert.equal(calls[0][2].at(-1),title)
  assert.ok(!calls[0][2][1].includes(title))
})

test('a stale horizontal click cannot reveal an archived tab during a later switch',()=>{
  const key='herdr-watchdesk.archivedTab.v1.["Local","s","t"]'
  pane.shared={[key]:{archive:'saved',anchors:[{id:'a',created:null}]},
    'herdr-watchdesk.selectTab':{id:'t',nonce:'stale',at:Date.now()-9000}}
  render()
  assert.ok(!ids().includes('a'))
})

test('a competing tab with the same name and command never receives a role, split or launch',async()=>{
  pane.available=[{key:'codex',installed:true,run:['codex']}]
  v.state.teams=[{name:'Review',roles:[{key:'codex',name:'A'},{key:'codex',name:'B'}]}]
  await startTeam()
  // Someone else opens a tab named like the team, running the same program.
  pane.spaces[0].tabs.push({id:'other',name:'Review',active:true})
  pane.panes.push({tab:'other',terminal:'x',pane:'otherpane'})
  pane.terminals.push(launched('x'))
  render()
  assert.ok(!calls.some(([cmd])=>cmd==='pane.split'))
  assert.equal(v.state.roles?.[roleKey(item('x'))],undefined)
  // Our tab appears under its temporary name. Only it is used.
  pane.spaces[0].tabs.push({id:'ours',name:tempName(),active:false})
  pane.panes.push({tab:'ours',terminal:'d',pane:'pane-d'})
  pane.terminals.push(launched('d'))
  render()
  assert.deepEqual(calls.filter(([k])=>k==='pane.split').map(c=>c[1].pane),['pane-d'])
  pane.panes.push({tab:'other',terminal:'y',pane:'pane-y'})
  pane.terminals.push(launched('y'))
  render()
  assert.equal(v.state.roles?.[roleKey(item('y'))],undefined)
  assert.equal(v.launch.tab,'ours')
  pane.panes.push({tab:'ours',terminal:'e',pane:'pane-e'})
  pane.terminals.push(launched('e'))
  render()
  assert.equal(v.launch,null)
  assert.equal(v.state.roles[roleKey(item('d'))].name,'A')
  assert.equal(v.state.roles[roleKey(item('e'))].name,'B')
  assert.deepEqual(calls.at(-1),['tab.rename',{id:'ours',name:'Review'}])
})

test('a program that rewrites its visible arguments still binds through the launch wrapper',async()=>{
  pane.available=[{key:'claude',installed:true,run:['claude']}]
  v.state.teams=[{name:'Pair',roles:[{key:'claude',name:'Lead',instructions:'Plan'}]}]
  await startTeam()
  pane.spaces[0].tabs.push({id:'ours',name:tempName(),active:true})
  pane.panes.push({tab:'ours',terminal:'d',pane:'pane-d'})
  pane.terminals.push({...launched('d'),foreground:{argv:['claude']}})
  render()
  assert.equal(v.launch,null)
  assert.equal(v.state.roles[roleKey(item('d'))].name,'Lead')
})

test('a pane whose program does not match waits, then the launch stops and names the tab left',async()=>{
  pane.available=[{key:'codex',installed:true,run:['codex']}]
  v.state.teams=[{name:'Review',roles:[{key:'codex',name:'A'},{key:'codex',name:'B'}]}]
  await startTeam()
  pane.spaces[0].tabs.push({id:'ours',name:tempName(),active:true})
  pane.panes.push({tab:'ours',terminal:'d',pane:'pane-d'})
  pane.terminals.push({...agent('d','idle'),argv:['/bin/zsh','-l'],foreground:{argv:['vim']}})
  render()
  assert.ok(v.launch)
  assert.ok(!calls.some(([cmd])=>cmd==='pane.split'))
  v.launch.deadline=0
  render()
  assert.equal(v.launch,null)
  const toast=calls.filter(([k])=>k==='notify').at(-1)[1]
  assert.equal(toast.title,'Team launch stopped')
  assert.ok(toast.body.includes(tempName()))
})

const {default: Tabs} = await import('../mods/herdr-watchdesk-tabs/main.js')
for (const platform of ['macos','linux','windows']) {
  test(platform+' tab strip mouse handlers reveal a folded active project and preserve drag',()=>{
    pane.platform=platform
    pane.layout={children:[{id:'sidebar',size:{px:300}}]}
    const tabs=new Tabs()
    tabs.init({},cx)
    v.state.folds.s=true
    v.state.folds.t=true
    render()
    const strip=tabs.render(cx)
    const tab=get(strip,'tab-t')
    tab.leftDown({click_count:1},cx)
    tab.leftUp({},cx)
    render()
    assert.equal(selected(),'a')
    assert.equal(v.state.folds.t,false)
    const signal=pane.shared['herdr-watchdesk.selectTab']
    tab.leftDown({click_count:1},cx)
    get(strip,'tab-u').leftUp({},cx)
    assert.equal(calls.at(-1)[0],'tab.move')
    assert.equal(pane.shared['herdr-watchdesk.selectTab'],signal)
  })
}

function fourAgents() {
  pane.spaces[0].tabs[0].name='API review'
  for (const [id,status] of [['d','done'],['e','working']]) {
    pane.panes.push({tab:'t',pane:'pane-'+id,terminal:id})
    pane.terminals.push(agent(id,status))
  }
  render()
}

test('Teams counts each participant once, folds independently and filters by role',()=>{
  fourAgents()
  v.state.roles={[roleKey(item('c'))]:{name:'Architect'}}
  click('Teams')
  render()
  const row=v.list[0]
  assert.equal(row.mission,'Store / API review')
  assert.deepEqual(row.team.counts,{working:2,blocked:1,done:1})
  assert.equal(v.list.filter(r=>r.compact).length,4)
  v.toggle(row)
  render()
  assert.deepEqual(ids(),['t','u'])
  assert.equal(v.state.folds.t,false)
  v.query='role:architect'
  render()
  assert.deepEqual(ids(),['t','c'])
  v.state.hiddenSpaces=['s']
  render()
  assert.deepEqual(ids(),[])
})

test('compact rows apply to large teams in Spaces and Teams and respect Full',()=>{
  fourAgents()
  for (const page of ['Spaces','Teams']) {
    v.change(page)
    pane.options.team_density='auto'
    render()
    assert.equal(v.list.filter(r=>r.compact).length,4)
    pane.options.team_density='full'
    render()
    assert.ok(!v.list.some(r=>r.compact))
  }
})

test('quick reply opens the exact helper in an interactive overlay without changing tab',()=>{
  v.change('Inbox')
  click('reply-c')
  assert.deepEqual(calls,[['terminal.peek',{terminal:'c'}]])
  assert.equal(v.state.page,'Inbox')
  assert.ok(v.model.tabs.get('t').active)
})

test('activity recap keeps the latest transition per person per team since opening Activity',()=>{
  pane.terminals[0].status='idle'
  render()
  pane.terminals[0].status='working'
  pane.terminals[1].status='working'
  render()
  v.change('Inbox')
  click('journal')
  assert.equal(v.recap.length,2)
  assert.match(v.recap.join(' '),/Store \/ Task 1.*Working/)
  assert.doesNotMatch(v.recap.join(' '),/Idle/)
  click('journal')
  click('journal')
  assert.deepEqual(v.recap,[])
})

test('four saved roles receive distinct instructions and a one-off task as a single CLI argument',async()=>{
  const names=['Coordinator','Architect','Reviewer','Challenger']
  const roles=names.map((name,n)=>({name,key:n%2?'claude':'codex'}))
  pane.available=['codex','claude'].map(key=>({key,run:key==='codex'?[key,'--no-daemon']:[key],installed:true}))
  v.state.teams=[{name:'Review',roles}]
  action(v.model.roots[0],'Start team…')
  const d=dialog()
  d.click('edit-team')
  d.copy.draft.members.forEach((m,n)=>m.instructions.set_value('Check '+n))
  d.click('save-team')
  await startTeam('Review "Cart" & tests')
  pane.spaces[0].tabs[0].active=false
  pane.spaces[0].tabs.push({id:'review',name:tempName(),active:true})
  for (const id of ['d','e','f','g']) {
    pane.panes.push({tab:'review',terminal:id,pane:'pane-'+id})
    pane.terminals.push(launched(id))
    render()
  }
  assert.equal(v.launch,null)
  const commands=calls.filter(([k])=>['tab.new','pane.split'].includes(k)).map(c=>c[1].argv)
  assert.deepEqual(commands,names.map((name,n)=>[...pane.available[n%2].run,'Role: '+name+'\nCheck '+n+'\nTask: Review "Cart" & tests']))
  assert.ok(!JSON.stringify(v.state.teams).includes('Cart'))
})

test('unsupported prompt programs cannot partially launch a team',async()=>{
  pane.available=[{key:'codex',installed:true,run:['codex']},{key:'other',installed:true,run:['other']}]
  v.state.teams=[{name:'Review',roles:[{key:'codex',name:'A'},{key:'other',name:'B',instructions:'Review'}]}]
  await startTeam()
  assert.ok(!v.launch,'the dialog refuses')
  // The sidebar checks again: programs can change after the dialog looked.
  v.command('dialog:'+encodeURIComponent(JSON.stringify({nonce:v.dialog.nonce,start:v.state.teams[0].id,team:v.state.teams[0],space:'s',task:''})),cx)
  await pending
  assert.equal(calls.findLast(([cmd])=>cmd==='notify')[1].title,'Team launch stopped')
  assert.equal(v.launch,null)
  assert.ok(!calls.some(([cmd])=>cmd==='tab.new'))
})

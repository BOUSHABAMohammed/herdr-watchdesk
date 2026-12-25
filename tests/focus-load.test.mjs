import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'
import { readFileSync } from 'node:fs'
import { reset } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const options = JSON.parse(readFileSync(new URL('../layouts/herdr-watchdesk.json',import.meta.url))).options
function fixture(n) {
  const spaces=[],panes=[],terminals=[]
  for(let k=0;k<n;k++) {
    const space='s'+Math.floor(k/10),tab='t'+Math.floor(k/5)
    if(k%10===0) spaces.push({id:space,name:space,tabs:[],active:k===0})
    if(k%5===0) spaces.at(-1).tabs.push({id:tab,name:tab,active:k%10===0})
    if(k%5<2) panes.push({terminal:'a'+k,pane:'p'+k,tab,focused:k===0})
    const status=['blocked','done','idle','working','working'][k%5]
    terminals.push({address:'a'+k,program:{agent:true,name:'Codex'},title:'Check '+k,status,
      parent:k%5>1?'a'+(k-k%5):undefined,turn:1,status_ms:10000,
      report:{state:status,task:'Run checks',kind:'question'}})
  }
  return { spaces,panes,terminals,options:Object.fromEntries(Object.entries(options).map(([k,o])=>[k,o.default])) }
}
const cx={focus_handle:()=>({focus(){},is_focused:()=>false})}
for (const n of [50,100,200,500]) test('supervision under load · '+n+' agents', t=>{
  reset(fixture(n))
  const v = new Focus()
  v.init({},cx)
  v.render(cx)
  for(const item of [...v.model.tabs.values(),...v.model.roots]) v.state.folds[item.id]=false
  const elapsed=[]
  for(let k=0;k<30;k++) {
    const start=performance.now()
    v.update()
    JSON.stringify(v.state)
    elapsed.push(performance.now()-start)
  }
  elapsed.sort((a,b)=>a-b)
  const then=performance.now()
  v.render(cx)
  t.diagnostic('model + state median '+elapsed[15].toFixed(2)+'ms, p95 '+elapsed[28].toFixed(2)+'ms, mock tree '+(performance.now()-then).toFixed(2)+'ms')
  assert.equal(v.model.agents.length,n)
  assert.equal(v.counts.blocked,n/5)
  assert.equal(v.counts.done,n/5)
  for(const page of ['Spaces','Agents','Inbox']) {
    v.change(page)
    v.render(cx)
    const ids=v.list.filter(r=>r.i?.agent).map(r=>r.id)
    assert.equal(ids.length,page==='Inbox'?2*n/5:n)
    assert.equal(new Set(ids).size,ids.length)
  }
})

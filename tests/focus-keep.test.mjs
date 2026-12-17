import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { calls, reset } from './focus-host.mjs'
register('./focus-host.mjs', import.meta.url)
const { keepHelper } = await import('../mods/herdr-supervisor/keep.js')
const item = { id: 'child', parent: 'middle', tab: 'origin' }
function setup() {
  reset({
    terminals: ['child', 'middle', 'lead'].map((address, i, all) =>
      ({ address, parent: all[i+1], state: 'live' })),
    panes: [{ terminal: 'other', tab: 'wrong', focused: true }, { terminal: 'lead', tab: 'origin' }],
    spaces: [{ id: 'a', tabs: [{ id: 'wrong' }] }, { id: 'b', tabs: [{ id: 'origin' }] }],
  })
}
test('nested helper uses parent tab regardless of focus', async () => {
  setup()
  await keepHelper(item)
  assert.deepEqual(calls, [['hc', ['label', 'child', 'herdr.space=b', 'herdr.tab=origin']]])
})
test('stale tab stops placement', async () => {
  setup()
  await keepHelper({ ...item, tab: 'wrong' })
  assert.deepEqual(calls.map(c => c[0]), ['notify'])
})

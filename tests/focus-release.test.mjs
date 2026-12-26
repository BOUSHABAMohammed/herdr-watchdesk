import assert from 'node:assert/strict'
import { register } from 'node:module'
import test, { beforeEach } from 'node:test'
import { calls, pane, reset } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { loadReview } = await import('../mods/herdr-watchdesk/reader.js')
const { menuActions } = await import('../mods/herdr-watchdesk/actions.js')
const storage = await import('../mods/herdr-watchdesk/storage.js')

let stored
beforeEach(() => {
  reset({ checking: false, options: {} })
  stored = new Map()
  globalThis.localStorage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => {
      if (storage.utf8Bytes(value) > 1024 * 1024) throw Error('value exceeds the 1048576-byte per-value limit')
      stored.set(key, value)
    },
  }
})

test('without an explicit opt-in no live provider history is read', async () => {
  for (const options of [{}, { conversations: false }]) {
    pane.options = options
    calls.length = 0
    const view = {}
    let job
    loadReview(view, { cwd: '/repo', title: 'T', at: 1 }, { focus_handle: () => ({ focus() {} }), spawn: fn => { job = fn({ notify() {} }) } })
    await job
    assert.deepEqual(view.answer, { error: 'disabled' })
    assert.ok(!calls.some(([k]) => k === 'exec'))
    const tab = { kind: 'tab', id: 't', name: '1', space: { id: 's' }, members: [] }
    const titles = menuActions({ options, state: { pins: {}, folds: {} }, model: { items: new Map() } }, tab).map(a => a[0])
    assert.ok(!titles.includes('Archive task…'))
  }
})

function reply(n, extra = '') {
  return { at: n, end: 1000, boundary: 980, hash: 12345, title: 'Reply ' + n + extra, key: n + '-1' }
}

function bigState() {
  const records = {}
  for (let a = 0; a < 40; a++) {
    records['live' + a] = { results: Array.from({ length: 80 }, (_, n) => reply(a * 1000 + 80 - n, ' '.repeat(100))) }
    records['ended' + a] = { ended: true, results: [], status: 'idle', since: 1, name: 'x'.repeat(12000) }
  }
  return {
    records,
    teams: [{ name: 'Review', roles: [{ key: 'codex', name: 'Reviewer', instructions: 'Keep me' }] }],
    roles: { r: { name: 'Lead' } }, pins: { s: true }, filters: ['is:waiting'], hiddenSpaces: ['h'],
    journal: Array.from({ length: 100 }, (_, n) => ({ at: n, text: 'j'.repeat(500) })),
  }
}

test('storage sizing keeps exact UTF-8 boundaries for large ASCII and multilingual values', () => {
  for (const value of ['x'.repeat(100000), 'x'.repeat(99999) + 'é', '漢字'.repeat(1000), '😀'.repeat(1000)]) {
    const bytes = Buffer.byteLength(value)
    assert.equal(storage.fits(value, bytes), true)
    assert.equal(storage.fits(value, bytes - 1), false)
  }
})

test('oversized state evicts only derived data and keeps every reply with its bookmark', () => {
  const state = bigState()
  const view = { state }
  const count = Object.values(state.records).reduce((n, r) => n + r.results.length, 0)
  assert.ok(storage.utf8Bytes(JSON.stringify(state)) > 1024 * 1024)
  storage.persist(view, { ...state })
  const saved = JSON.parse(stored.get(storage.STORE))
  assert.ok(storage.utf8Bytes(stored.get(storage.STORE)) <= storage.BUDGET)
  const results = Object.values(saved.records).flatMap(r => r.results)
  assert.equal(results.length, count)
  assert.ok(results.every(r => r.hash === 12345 && r.end === 1000 && r.boundary === 980))
  assert.deepEqual(saved.teams, state.teams)
  assert.deepEqual([saved.roles, saved.pins, saved.filters, saved.hiddenSpaces],
    [state.roles, state.pins, state.filters, state.hiddenSpaces])
  assert.equal(saved.journal, undefined)
  assert.ok(!Object.keys(saved.records).some(id => id.startsWith('ended')))
  // Applied to memory only after the write succeeded.
  assert.ok(!Object.keys(state.records).some(id => id.startsWith('ended')))
  assert.deepEqual(state.journal, [])
  assert.equal(view.storageError, null)
})

test('state that cannot fit is kept in memory unchanged and the failure is visible', () => {
  const state = bigState()
  const before = JSON.stringify(state)
  const view = { state }
  storage.persist(view, { ...state }, 1024)
  assert.equal(stored.get(storage.STORE), undefined)
  assert.match(view.storageError, /storage limit/)
  assert.equal(JSON.stringify(state), before)
  assert.ok(calls.some(([k, a]) => k === 'notify' && /not saved/.test(a.title)))
})

test('a rejected write is reported instead of breaking rendering', () => {
  globalThis.localStorage.setItem = () => { throw Error('disk full') }
  const view = { state: { records: {} } }
  storage.persist(view, { records: {}, hiddenSpaces: [] })
  assert.match(view.storageError, /disk full/)
})

test('dialogs get an explicit unavailable marker instead of stale or oversized state', () => {
  const view = { state: { records: {} } }
  storage.persist(view, { records: { a: { results: [reply(1)] } }, hiddenSpaces: ['h'] })
  assert.match(pane.shared[storage.MIRROR], /"hiddenSpaces":\["h"\]/)
  assert.ok(JSON.parse(pane.shared[storage.MIRROR]).records.a)
  // A failed publication never leaves the previous state in place and retries on the next save.
  pane.sharedError = true
  storage.persist(view, { records: {}, hiddenSpaces: [] })
  assert.equal(view.mirrored, null)
  pane.sharedError = false
  storage.persist(view, { records: {}, hiddenSpaces: [] })
  const { rev, ...mirror } = JSON.parse(pane.shared[storage.MIRROR])
  assert.deepEqual(mirror, { records: {}, hiddenSpaces: [] })
  assert.equal(rev, view.mirrorRev)
  assert.ok(!storage.mirrorUnknown({ rev }, view.mirrorRev))
  assert.ok(storage.mirrorUnknown({ rev: rev - 1 }, view.mirrorRev))
  assert.ok(storage.mirrorUnknown({ rev }, -1))
  // Too large to share: publish the marker, not the data.
  storage.persist({ state: bigState() }, { ...bigState() })
  assert.deepEqual(JSON.parse(pane.shared[storage.MIRROR]), { unavailable: true })
  assert.deepEqual(storage.readStore(true), { unavailable: true })
  pane.shared = {}
  assert.deepEqual(storage.readStore(true), { unavailable: true })
})

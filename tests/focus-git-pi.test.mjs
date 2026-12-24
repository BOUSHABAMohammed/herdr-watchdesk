import test from 'node:test';
import assert from 'node:assert/strict';
import { receiver } from '../prototypes/review/watchdesk-review/bridge.mjs';

function fixture() {
  const branch = [{ id: 'initial', type: 'other' }], calls = [];
  const state = { session: 'abc', ui: false, idle: true, queued: false, editor: '', mode: 'tui' };
  const ctx = {
    sessionManager: {
      getSessionId: () => state.session,
      getLeafId: () => branch.at(-1)?.id,
      getBranch: () => branch,
    },
    get mode() { return state.mode; },
    isIdle: () => state.idle, hasPendingMessages: () => state.queued,
    ui: { getEditorText: () => state.editor },
  };
  const pi = { sendUserMessage(text, options) { calls.push({ text, options }); } };
  const receive = receiver(pi, ctx, 't7', '/work', () => state.ui);
  const post = (fields, connected = () => true) => receive({ pid: process.pid, terminal: 't7', root: '/work', ...fields }, connected);
  const probe = async () => (await post({ action: 'probe' })).binding;
  const record = text => branch.push({ id: 'entry', type: 'message', message: { role: 'user', content: [{ type: 'text', text }] } });
  return { state, calls, post, probe, record };
}
const message = { action: 'send', text: 'Review comments on main. Explain this ✓', id: 'r1' };

test('Pi requires the intended process, worktree, session, leaf and live connection', async () => {
  const f = fixture();
  const request = { ...message, binding: await f.probe() };
  for (const delta of [{ pid: 1 }, { terminal: 't8' }, { root: '/other' }, { binding: await fixture().probe() },
    { text: '/reload' }, { text: message.text + '\u001b' }, { text: message.text + '界'.repeat(3000) }]) {
    assert.equal((await f.post({ ...request, ...delta })).status, 'refused');
  }
  assert.equal((await f.post(request, () => false)).status, 'refused');
  f.state.session = 'new';
  assert.equal((await f.post(request)).status, 'refused');
  f.state.session = 'abc';
  f.record('intervening turn');
  assert.equal((await f.post(request)).status, 'refused');
  assert.equal(f.calls.length, 0);
});

test('Pi refuses busy, queued, blocked, non-TUI and unsent input without touching it', async () => {
  for (const delta of [{ idle: false }, { queued: true }, { ui: true }, { mode: 'rpc' }, { editor: 'my draft' }, { editor: ' ' }]) {
    const f = fixture();
    Object.assign(f.state, delta);
    const reply = await f.post({ ...message, binding: await f.probe() });
    assert.equal(reply.status, 'refused');
    assert.equal(f.calls.length, 0);
    assert.equal(f.state.editor, delta.editor ?? '');
  }
});

test('only the exact new Pi user entry acknowledges a single submission', async () => {
  const f = fixture();
  const request = { ...message, binding: await f.probe() };
  const pending = f.post(request);
  assert.equal((await f.post(request)).status, 'unknown');
  assert.equal((await f.post({ ...request, id: 'different' })).status, 'refused');
  f.record(message.text);
  assert.deepEqual(await pending, { status: 'received', id: message.id, entry: 'entry' });
  assert.equal((await f.post({ ...request, binding: await f.probe() })).status, 'unknown');
  assert.deepEqual(f.calls, [{ text: message.text, options: { expandPromptTemplates: false } }]);
});

test('transformed input and a dropped connection never authorize a second submission', async () => {
  for (const disconnect of [false, true]) {
    const f = fixture();
    let connected = true;
    const pending = f.post({ ...message, binding: await f.probe() }, () => connected);
    if (disconnect) connected = false;
    else f.record('another message');
    assert.equal((await pending).status, 'unknown');
    assert.equal((await f.post({ ...message, binding: await f.probe(), id: 'retry' })).status, 'refused');
    assert.equal(f.calls.length, 1);
  }
});

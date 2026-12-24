import test from 'node:test';
import assert from 'node:assert/strict';
import { accepted, fixMessage, requested, reviewerPane, reviewOrigin, sameRecipient, sendFixes, visibleText } from '../mods/herdr-watchdesk-git/fixes.js';
import { capture } from '../mods/herdr-watchdesk-git/independent.js';
import { snapshot } from '../mods/herdr-watchdesk-git/git.js';
import { canRecover } from '../mods/herdr-watchdesk-git/delivery.js';
import { receiver } from '../prototypes/review/watchdesk-review/bridge.mjs';

const repo = { cwd: '/work', space: 's', tab: 'tab', agent: 't7', on: null };
const target = { address: 't7', tab: 'tab', cwd: '/work', identity: 'agent', name: 'Agent' };
const file = { path: 'file.js', group: 'Unstaged' };
const finding = { file: 0, severity: 'high', title: 'Boundary', detail: 'Check empty lists.', anchor: 'after:1' };
const findings = ['accepted', 'dismissed', undefined, 'accepted'].map((decision, id) => ({ ...finding, title: 'Finding-' + id, id, decision }));
const complete = { token: 'a'.repeat(32), state: 'complete', findings, manifest: [file], branch: 'demo', head: 'a'.repeat(40) };

async function fixture() {
  const exec = async (_, args) => {
    const stdout = args.includes('rev-parse') ? '/work\n' : args.includes('status')
      ? `# branch.head demo\0# branch.oid ${complete.head}\0` + '1 .M N... 100644 100644 100644 aaa bbb file.js\0'
      : args.includes('--numstat') ? '1\t1\tfile.js\0'
      : `index ${'1'.repeat(40)}..${'2'.repeat(40)} 100644\n@@ -1 +1 @@\n-old\n+new\n`;
    return { code: 0, stdout };
  };
  exec.verifyFiles = async (_, checks) => assert.deepEqual(checks, [{ path: file.path, oid: '2'.repeat(40), mode: '100644' }]);
  const data = await snapshot(exec, repo);
  const job = { ...complete, ...(await capture(exec, data)).job };
  let state = job;
  const calls = [];
  const io = { exec, active: () => true, targets: () => [target], read: () => state, write: next => { state = next; },
    send: async args => { assert.ok(state.attempt.id); calls.push(args); return { code: 0 }; } };
  const submit = (to = target) => sendFixes(io, data, job, [0], to, fixMessage(job, [0]));
  return { io, job, submit, calls, data };
}

test('acceptance alone sends nothing; explicit subset excludes dismissed, unselected and pending findings', async () => {
  const { io, submit, calls, job } = await fixture();
  assert.deepEqual(accepted(job).map(f => f.id), [0, 3]);
  assert.equal(calls.length, 0);
  for (const ids of [[], [0, 0], [1], [2], [8]]) assert.throws(() => fixMessage(job, ids));
  const text = fixMessage(job, [0]);
  assert.match(text, /Finding-0/);
  assert.doesNotMatch(text, /Finding-[123]/);
  assert.equal(await submit(), true);
  assert.deepEqual(calls, [['send', '--if', 'idle', '--', 't7', text]]);
  assert.equal(io.read().findings[0].request.address, 't7');
  assert.deepEqual(accepted(io.read()).map(f => f.id), [3]);
  assert.throws(() => fixMessage(io.read(), [0]));
  await assert.rejects(submit());
  assert.equal(calls.length, 1);
});

test('review data escapes invisible control characters in both preview and payload', () => {
  assert.equal(visibleText('a\u202eb\u200bc\u{e0001}'), 'a\\u202eb\\u200bc\\udb40\\udc01');
  const text = fixMessage({ ...complete, branch: 'bad\u2028name', manifest: [{ ...file, path: 'a\u2066b' }] }, [0]);
  assert.ok(text.includes('bad\\u2028name') && text.includes('a\\u2066b'));
});

test('changed approvals, stale content, wrong recipient, edited preview and competing dialogs fail closed', async () => {
  for (const setup of [f => f.io.write({ ...f.job, outdated: true }), f => f.io.write({ ...f.job, findings: [] }),
    f => { f.io.targets = () => []; }, f => { f.io.active = () => false; },
    f => { f.io.exec.verifyFiles = async () => { throw new Error('stale'); }; }]) {
    const f = await fixture(); setup(f);
    await assert.rejects(f.submit()); assert.equal(f.calls.length, 0);
  }
  const f = await fixture();
  await assert.rejects(sendFixes(f.io, f.data, f.job, [0], target, 'other message'));
  await assert.rejects(f.submit({ ...target, pi: true }));
  assert.equal(f.calls.length, 0);
  await Promise.allSettled([f.submit(), f.submit()]);
  assert.equal(f.calls.length, 1);
});

test('unknown receipt keeps exactly the submitted batch locked for explicit recovery', async () => {
  const { io, submit } = await fixture();
  io.send = async () => { throw new Error('disconnected'); };
  assert.equal(await submit(), false);
  const pending = io.read();
  assert.deepEqual(pending.attempt.ids, [0]);
  assert.ok(canRecover(pending.attempt));
  await assert.rejects(submit());
  const recovered = requested(pending, pending.attempt.ids, pending.attempt);
  assert.equal(recovered.findings[0].request.id, pending.attempt.id);
  assert.equal(recovered.attempt, undefined);
  assert.deepEqual(accepted(recovered).map(f => f.id), [3]);
});

test('exact correction request passes the real Pi companion contract without terminal injection', async () => {
  const { io, submit, job, calls } = await fixture();
  const branch = [];
  const ctx = { sessionManager: { getSessionId: () => 'abc', getLeafId: () => branch.at(-1)?.id, getBranch: () => branch },
    mode: 'tui', isIdle: () => true, hasPendingMessages: () => false, ui: { getEditorText: () => '' } };
  const receive = receiver({ sendUserMessage: text => branch.push({ id: 'receipt', type: 'message', message: { role: 'user', content: text } }) }, ctx, 't7', '/work', () => false);
  const send = fields => receive({ pid: process.pid, terminal: 't7', root: '/work', ...fields }, () => true);
  const { binding } = await send({ action: 'probe' });
  io.exec.pi = async (_, to, action, id, text) => send({ binding: to.binding, action, id, text });
  assert.equal(await submit({ ...target, pi: true, binding }), true);
  assert.equal(branch.length, 1); assert.equal(branch[0].message.content, fixMessage(job, [0]));
  assert.equal(calls.length, 0);
});

test('Pi session replacement and terminal reuse require an explicit new recipient choice', async () => {
  const terms = [{ address: 't7', created_ms: 123, foreground: { pid: 456 }, report: { app: 'pi' } }];
  const binding = JSON.stringify(['instance', 'session', 'leaf']);
  const origin = await reviewOrigin({ pi: async () => ({ binding }) }, repo, [], terms);
  const route = { target: { ...target, pi: true, binding: JSON.stringify(['instance', 'session', 'later']) } };
  assert.equal(sameRecipient(route, origin, terms).target.address, 't7');
  for (const change of [{ created_ms: 789 }, { foreground: { pid: 2 } }]) {
    assert.equal(sameRecipient(route, origin, [{ ...terms[0], ...change }]).target, null);
  }
  route.target.binding = JSON.stringify(['instance', 'other', 'leaf']);
  assert.equal(sameRecipient(route, origin, terms).target, null);
});

test('discussion only focuses the verified reviewer task, not a tab with a matching title', () => {
  const pane = { terminal: 't9', tab: 'review', pane: 'p9' };
  const term = { address: 't9', state: 'live', labels: { 'herdr.space': 's', 'herdr.tab': 'review' },
    foreground: { argv: ['python', '/task.py', 'run', complete.token] } };
  const lookup = t => reviewerPane(complete, 's', [pane], [t], '/task.py');
  assert.equal(lookup(term), pane);
  assert.equal(lookup({ ...term, foreground: { argv: ['zsh'] } }), null);
  assert.equal(lookup({ ...term, state: 'dead' }), null);
  assert.equal(lookup({ ...term, foreground: { argv: ['python', '/task.py', 'run', 'other'] } }), null);
});

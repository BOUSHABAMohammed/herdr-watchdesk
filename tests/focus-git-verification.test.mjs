import test from 'node:test';
import assert from 'node:assert/strict';
import { completionTracker, receiver } from '../prototypes/review/watchdesk-review/bridge.mjs';
import { completion, quiet, verdict, approvedIssues } from '../mods/herdr-watchdesk-git/verification.js';
import { requested } from '../mods/herdr-watchdesk-git/fixes.js';

const receipt = { entry: 'user', pid: 100 };
const attempt = { id: 'r1', address: 't5', at: Date.now() - 1000, baseline: 'a'.repeat(32), auto: true };
const job = requested({ manifest: [{ path: 'a' }], findings: [{ id: 0, file: 0, decision: 'accepted' },
  { id: 1, file: 0, decision: 'dismissed' }] }, [0], attempt, receipt);
const cycle = job.verification;
const text = 'Review comments on approved findings · explicit correction request.\nTest.';

function fixture() {
  const tracker = completionTracker(), branch = [];
  const session = { getSessionId: () => 's', getBranch: () => branch, getLeafId: () => branch.at(-1)?.id };
  const ctx = { sessionManager: session, mode: 'tui', isIdle: () => true, hasPendingMessages: () => false, ui: { getEditorText: () => '' } };
  const emit = (type, event = {}) => tracker.event(type, event);
  function message(role, fields = {}) {
    const message = { role, ...fields };
    branch.push({ type: 'message', id: role, message });
    emit('message_end', { message });
  }
  const start = () => {
    emit('input', { source: 'extension', text });
    emit('agent_start'); message('system'); message('user', { content: [{ type: 'text', text }] });
  };
  const settle = (stopReason = 'stop', aborted = false) => {
    message('assistant', { content: [{ type: 'text', text: 'Done' }], stopReason });
    emit('agent_settled', { aborted });
  };
  return { ctx, session, tracker, branch, emit, message, start, settle, status: () => tracker.status(attempt.id, ctx) };
}

test('Pi receipt and settlement are separate and bind to the exact user entry, process and request', async () => {
  const f = fixture();
  const receive = receiver({ sendUserMessage: f.start }, f.ctx, 't5', '/work', () => false, f.tracker);
  const post = fields => receive({ terminal: 't5', root: '/work', pid: process.pid, ...fields }, () => true);
  const { binding } = await post({ action: 'probe' });
  const ack = await post({ action: 'send', text, id: 'r1', binding });
  assert.deepEqual(ack, { status: 'received', entry: 'user', tracked: true, id: 'r1' });
  const query = () => post({ action: 'completion', id: 'r1' });
  assert.equal(completion(cycle, await query()), 'waiting');
  f.settle();
  const result = await query();
  assert.equal(completion(cycle, result), 'ready');
  for (const change of [{ entry: 'other' }, { id: 'r2' }, { finished: 0 }, { final: null }]) {
    assert.equal(completion(cycle, { ...result, ...change }), 'manual');
  }
  assert.equal(completion(cycle, result, Date.now() + 121000), 'manual');
  assert.equal((await post({ action: 'completion', id: 'r1', pid: 2 })).status, 'refused');
  assert.equal(requested(job, [0], attempt).verification.state, 'manual');
  assert.equal(requested(job, [0], { ...attempt, auto: false }, receipt).verification.state, 'manual');
});

test('errors, session changes, compaction, interjections and extra runs fail closed', () => {
  for (const disturb of [f => f.emit('input', { source: 'interactive', text: 'wait' }), f => f.emit('session_compact'),
    f => f.emit('session_tree'), f => f.emit('agent_start'), f => f.message('user', { content: 'extra' }),
    f => f.message('toolResult', { isError: true, toolName: 'bash' }), f => f.message('assistant', { stopReason: 'error' }),
    f => { f.ctx.hasPendingMessages = () => true; }, f => { f.session.getSessionId = () => 'changed'; },
    f => { f.branch[1].message.content = 'not the approved request'; }, f => f.settle('stop', true)]) {
    const f = fixture(); f.tracker.arm('r1', text, f.session, null); f.start(); disturb(f); f.settle();
    assert.equal(f.status().status, 'manual', String(disturb));
  }
  const f = fixture(); f.tracker.arm('r1', text, f.session, null); f.start();
  const tool = (run, id, command, isError) => {
    run.message('assistant', { content: [{ type: 'toolCall', name: 'bash', id, arguments: { command } }] });
    run.message('toolResult', { toolCallId: id, toolName: 'bash', isError });
  };
  const other = fixture(); other.tracker.arm('r1', text, other.session, null); other.start();
  tool(other, 'a', 'npm test', true); tool(other, 'b', 'git status', false); other.settle();
  assert.equal(other.status().status, 'manual');
  tool(f, 'a', 'npm test', true); tool(f, 'b', 'npm test', false); f.settle();
  assert.equal(f.status().status, 'settled');
  f.emit('agent_start'); assert.equal(f.status().status, 'manual');
});

test('other active agents in the same worktree or unknown locations prevent automatic verification', async () => {
  const author = { address: 't5', foreground: { pid: 100 }, status: 'done', state: 'live', report: { app: 'pi' } };
  const agents = [{ address: 't6', status: 'working' }];
  const testQuiet = (root, terms) => quiet(async () => ({ code: 0, stdout: root + '\n' }), { cwd: '/work' }, agents, terms, cycle);
  const terms = [author, { address: 't6', foreground: { cwd: '/work/nested' } }];
  assert.equal(await testQuiet('/work', terms), false);
  assert.equal(await testQuiet('/else', terms), true);
  assert.equal(await testQuiet('/work', [author]), false);
  assert.equal(await testQuiet('/else', []), false);
});

test('verdict requires exact approved coverage and matching snapshot; no implicit correction for new issues', () => {
  const active = { ...job, verification: { ...cycle, state: 'running', digest: 'frozen' } };
  assert.deepEqual(approvedIssues(active).map(i => i.number), [1]);
  const decision = { number: 1, status: 'unresolved', detail: 'Still present' };
  const result = { decisions: [decision], findings: [{ title: 'New issue' }] };
  assert.equal(verdict(active, result, 'changed').state, 'stale');
  const checked = verdict(active, result, 'frozen');
  assert.equal(checked.state, 'complete'); assert.equal(checked.findings[0].request, undefined);
  for (const decisions of [[], [decision, decision], [{ ...decision, number: 2 }], [{ ...decision, status: 'maybe' }]]) {
    assert.throws(() => verdict(active, { ...result, decisions }, 'frozen'));
  }
});

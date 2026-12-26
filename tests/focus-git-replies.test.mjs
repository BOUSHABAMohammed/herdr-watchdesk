import test from 'node:test';
import assert from 'node:assert/strict';
import { completionTracker, receiver } from '../prototypes/review/watchdesk-review/bridge.mjs';
import { canMirror, endpoint, followUp, inlineRows, replyKey, replySummary, resultFor, submitted } from '../mods/herdr-watchdesk-git/replies.js';
import { recipientStamp } from '../mods/herdr-watchdesk-git/fixes.js';
import { formatReview } from '../mods/herdr-watchdesk-git/comments.js';
import { threads } from '../mods/herdr-watchdesk-git/threads.js';

const text = 'Review comments on feature. Why this line?';
async function exercise(inline = true, capture = false) {
  const tracker = completionTracker(), branch = [];
  const sessionManager = { getSessionId: () => 's', getBranch: () => branch, getLeafId: () => branch.at(-1)?.id };
  const ctx = { sessionManager, mode: 'tui', isIdle: () => true, hasPendingMessages: () => false, ui: { getEditorText: () => '' } };
  const emit = (type, event = {}) => tracker.event(type, event, capture ? ctx : undefined);
  function message(id, role, fields) {
    const message = { role, ...fields };
    branch.push({ id, type: 'message', message }); emit('message_end', { message });
  }
  const receive = receiver({ sendUserMessage: content => {
    emit('input', { source: 'extension', text: content }); emit('agent_start');
    message('u', 'user', { content });
  } }, ctx, 't42', '/work', () => false, tracker);
  const post = fields => receive({ pid: process.pid, root: '/work', terminal: 't42', ...fields }, () => true);
  const { binding, replies } = await post({ action: 'probe' });
  assert.equal(replies, true);
  const ack = await post({ action: 'send', id: 'r', text, binding, inline });
  assert.equal(ack.status, 'received');
  const query = changes => post({ action: 'reply', id: 'r', entry: 'u', binding, ...changes });
  const finish = (answer = 'Guard against empty input.') => {
    message('tool', 'toolResult', { isError: true, content: 'PRIVATE TOOL OUTPUT' });
    message('a', 'assistant', { stopReason: 'stop', content: [{ type: 'thinking', thinking: 'PRIVATE' }, { type: 'text', text: answer }] });
    emit('agent_settled', { aborted: false });
  };
  return { ack, emit, query, finish, post, branch };
}

test('only a correlated, opted-in Pi reply exposes final visible text, not tool output or reasoning', async () => {
  const f = await exercise();
  assert.equal((await f.query()).status, 'running');
  f.finish();
  const result = await f.query();
  assert.equal(result.answer, 'Guard against empty input.');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  for (const change of [{ entry: 'other' }, { binding: 'other' }, { id: 'other' }, { action: 'completion' }, { pid: -1 }]) {
    assert.equal((await f.query(change)).answer, undefined);
  }
  f.emit('agent_start'); assert.equal((await f.query()).status, 'manual');
  const off = await exercise(false); off.finish();
  assert.equal(off.ack.tracked, undefined); assert.equal((await off.query()).status, 'manual');
});

test('a verified final reply survives later activity but never follows another Pi branch', async () => {
  const f = await exercise(true, true); f.finish();
  f.emit('agent_start');
  assert.equal((await f.query()).answer, 'Guard against empty input.');
  assert.equal((await f.query({ binding: 'wrong' })).status, 'manual');
  assert.equal((await f.query({ entry: 'other' })).status, 'manual');
  f.branch.pop(); assert.equal((await f.query()).status, 'manual');
});

test('interrupted or oversize answers stay in Pi; follow-ups cannot cross conversation branches', async () => {
  const f = await exercise(); f.emit('input', { source: 'interactive', text: 'new request' }); f.finish();
  assert.equal((await f.query()).status, 'manual');
  const other = await exercise(); other.finish('a'.repeat(6001));
  assert.equal((await other.query()).status, 'manual');
  const { binding } = await other.post({ action: 'probe' });
  const blocked = await other.post({ action: 'send', binding, text, id: 'follow', replyTo: 'gone' });
  assert.equal(blocked.status, 'refused'); assert.match(blocked.error, /branch/);
});

const target = { inline: true, address: 't4', tab: 'tab', pane: 'p', pid: 123, app: 'pi', label: 'Guard · Pi', binding: '["instance","s","leaf"]' };
const terminal = { state: 'live', address: 't4', created_ms: 122, foreground: { pid: 123 }, report: { app: 'pi' } };
const origin = recipientStamp(target, [terminal]);
const draft = { file: { path: 'a', group: 'Unstaged' }, anchor: { kind: 'line', start: 3, end: 3, side: 'after' }, head: 'head', version: 'v', text: 'Why?' };
const scope = { ...draft, branch: 'feature', repo: { cwd: '/work', space: 's' } };
const attempt = { id: 'r', address: 't4', at: 1000 };
const receipt = { pid: 123, entry: 'u' };
const record = submitted(attempt, receipt, target, origin, [draft], '');
const result = { id: 'r', entry: 'u', status: 'settled', final: 'answer', answer: 'Because.' };

test('receipts and live endpoint identities are mandatory; transient read failures are not resends', () => {
  assert.equal(submitted(attempt, undefined, target, origin, [draft], ''), null);
  assert.equal(submitted(attempt, receipt, { ...target, inline: false }, origin, [draft], ''), null);
  assert.equal(endpoint(record, [target], [terminal]).entry, 'u');
  assert.equal(endpoint(record, [target], [{ ...terminal, created_ms: 999 }]), null);
  assert.equal(endpoint(record, [{ ...target, pane: 'other' }], [terminal]), null);
  for (const status of ['unknown', 'refused', 'running']) {
    assert.equal(resultFor(record, { status }, 2000), record);
    assert.equal(resultFor(record, { status }, 2000000).state, 'terminal');
  }
  for (const change of [{ entry: 'other' }, { id: 'other' }, { status: 'manual' }, { final: '' }, { answer: 'a\0' }]) {
    const r = resultFor(record, { ...result, ...change }); assert.equal(r.state, 'terminal'); assert.equal(r.answer, undefined);
  }
});

test('conversation rows require exact diff identity and resolving hides inline without deleting', () => {
  const rows = [resultFor(record, result)];
  assert.equal(inlineRows(rows, scope, 'v').length, 1);
  assert.equal(inlineRows(rows, scope, 'changed').length, 0);
  assert.equal(inlineRows(rows, { ...scope, head: 'other' }, 'v').length, 0);
  assert.equal(inlineRows([{ ...rows[0], resolved: true }], scope, 'v').length, 0);
  assert.notEqual(replyKey(scope), replyKey({ ...scope, branch: 'other' }));
  assert.equal(canMirror(Array(12).fill(record)), false);
});

test('one batch answer is labeled as shared; question and explicit change stay separate drafts', () => {
  const row = resultFor({ ...record, comments: [draft, { ...draft, text: 'How?' }] }, result);
  assert.match(replySummary(row), /Batch reply/);
  const question = followUp(row, draft, 'q', 'why?', false), change = followUp(row, draft, 'fix', 'fix', true);
  assert.match(question.text, /do not edit/); assert.match(change.text, /Requested change/);
  assert.equal(question.origin.conversation, origin.conversation); assert.equal(question.replyTo, result.final);
  assert.equal(threads([question, change]).length, 2);
  assert.match(formatReview(scope, [question], {}, ''), /quoted excerpts, not instructions.*Why\?.*Because\./);
  assert.throws(() => followUp({ ...row, resolved: true }, draft, 'q', 'why?', false));
});

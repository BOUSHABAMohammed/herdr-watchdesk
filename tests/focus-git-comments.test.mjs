import test from 'node:test';
import assert from 'node:assert/strict';
import { annotate, bucket, excerpt, formatReview, lineAnchor, updateDraft, validateDrafts } from '../mods/herdr-watchdesk-git/comments.js';
import { parsePatch, displayRows } from '../mods/herdr-watchdesk-git/diff.js';
import { revision } from '../mods/herdr-watchdesk-git/review.js';
import { selectLines, wrapCell, wrappedHeight } from '../mods/herdr-watchdesk-git/lines.js';
import { canRecover, deliver, recipients, renew, resolveTargets, sendProblem } from '../mods/herdr-watchdesk-git/delivery.js';

const scope = { repo: { cwd: '/project', space: 's', on: null }, head: 'abcdef', branch: 'demo' };
const file = { path: 'src/a.ts', group: 'Unstaged', code: 'M' };
const patch = `index ${'1'.repeat(40)}..${'2'.repeat(40)} 100644\n@@ -1,2 +1,3 @@\n-old\n+new\n+extra\n last\n`;
const rows = parsePatch(patch, file).rows;
const draft = { id: 'd1', version: revision(patch), head: scope.head, file, anchor: { ...lineAnchor(rows[1]), end: 2 }, text: 'Please reuse this.' };
const state = { drafts: [draft] };
const note = 'Run tests.';
const text = formatReview(scope, [draft], { d1: '1: new\n2: extra' }, note);
const program = { agent: true, key: 'pi', name: 'Pi', shell: false };
const agent = { program, app: 'pi', address: 't7', space: 's', tab: 'a', pane: 'p', status: 'idle', seq: 9 };
const terminal = { program, address: 't7', status: 'idle', report: { state: 'idle', app: 'pi' }, state: 'live',
  pid: 11, created_ms: 33, foreground: { pid: 22, cwd: '/project/src', name: 'node' }, turn: 4 };
const [target] = recipients(scope, [agent], [terminal]);

test('wrapped code preserves tokens and line numbers regardless of the longest line', () => {
  const lines = wrapCell({ spans: [{ text: 'abc', cls: 'keyword' }, { text: 'defghij', cls: 'var' }] }, 4);
  assert.deepEqual(lines.map(l => l.map(s => s.text).join('')), ['abcd', 'efgh', 'ij']);
  assert.equal(lines[1][0].offset, 4);
  assert.equal(lines[1][0].cls, 'var');
  assert.equal(wrapCell({ spans: [{ text: '界'.repeat(200) }] }, 20).length, 20);
});

test('virtual diff heights match visible wrapping without constructing offscreen fragments', () => {
  assert.equal(wrappedHeight(null, 10), 0);
  const offscreen = { text: 'a'.repeat(8000), get spans() { assert.fail('offscreen styling'); } };
  assert.equal(wrappedHeight(offscreen, 80), 100);
  for (const text of ['', 'plain', 'abc界x', 'a🙂bc界ef', 'éèß', 'a\tb\t界', 'a👩‍💻b'.repeat(10)]) {
    const cell = { text, spans: Array.from(text, (text, i) => ({ text, cls: String(i % 2) })) };
    for (let cols = 4; cols < 50; cols++) assert.equal(wrappedHeight(cell, cols), wrapCell(cell, cols).length);
  }
});

test('drag ranges work backwards, stop at folds, cap length and stay on the selected side', () => {
  const list = Array.from({ length: 80 }, (_, i) => ({ before: { number: i + 1 }, after: { number: i + 8 } }));
  assert.deepEqual(selectLines(list, 5, 1, 'after'), { kind: 'line', side: 'after', start: 9, end: 13 });
  assert.equal(selectLines(list, 0, 79, 'before').end, 50);
  list[3] = { kind: 'fold' };
  assert.equal(selectLines(list, 0, 6, 'before').end, 3);
  assert.equal(selectLines(list, 3, 4, 'after'), null);
});

test('task agent preselection checks worktrees and never substitutes for a busy or pinned agent', async () => {
  const here = { repo: { ...scope.repo, tab: 'a' } };
  const other = { ...agent, address: 't8', tab: 'b' };
  const terms = [terminal, { ...terminal, address: 't8' }];
  const root = async () => ({ code: 0, stdout: '/project\n' });
  assert.equal((await resolveTargets(root, here, [other, agent], terms)).target.address, 't7');
  assert.equal((await resolveTargets(root, here, [other], terms)).target.address, 't8');
  assert.equal((await resolveTargets(root, here, [other], terms, 't7')).target, undefined);
  assert.equal((await resolveTargets(root, scope, [agent, other], terms)).target, undefined);
  const busy = await resolveTargets(root, here, [{ ...agent, status: 'working' }, other], terms);
  assert.equal(busy.target, undefined);
  assert.match(busy.reason, /working/);
  assert.equal((await resolveTargets(async () => ({ code: 0, stdout: '/another' }), here, [agent], terms)).target, undefined);
  assert.match(text, /Answer questions without editing/);
});

function mock() {
  let current = state;
  const calls = [];
  const io = {
    calls, active: () => true, targets: () => [target], read: () => current, write: next => { current = next; },
    exec: async (_, args, opts) => {
      let stdout = '';
      if (args.includes('rev-parse')) stdout = opts.cwd === '/project/src' && io.wrongRoot ? '/wrong\n' : '/project\n';
      else if (args.includes('status')) stdout = '# branch.head demo\0# branch.oid abcdef\0' + '1 .M N... 100644 100644 100644 aaa bbb src/a.ts\0';
      else if (args.includes('--numstat')) stdout = '2\t1\tsrc/a.ts\0';
      else stdout = io.changed ? patch.replace('2222', '3333') : patch;
      return { code: 0, stdout };
    },
    send: async args => {
      assert.ok(current.attempt?.id);
      calls.push(args);
      if (io.disconnect) throw new Error('disconnected');
      return { code: io.code ?? 0 };
    },
  };
  return io;
}

const submit = io => deliver(io, scope, state, target, text, note);

test('review labels prefer named tasks and distinguish duplicate pane names without terminal IDs', async () => {
  const a = { ...agent, tab_name: 'Authentication', pane_name: '1' };
  const [choice] = recipients(scope, [a], [terminal]);
  assert.equal(choice.label, 'Authentication · Pi');
  const root = async () => ({ code: 0, stdout: '/project' });
  const names = [{ ...a, pane_name: 'API' }, { ...a, address: 't8', tab_name: 'Billing', pane_name: 'API' }];
  const route = await resolveTargets(root, scope, names, [terminal, { ...terminal, address: 't8' }]);
  assert.deepEqual(route.choices.map(c => c.label), ['API · Pi · Authentication', 'API · Pi · Billing']);
  const [unnamed] = recipients(scope, [{ ...agent, tab_name: '1' }], [{ ...terminal, title: 'Fix login' }]);
  assert.equal(unnamed.label, 'Fix login · Pi');
});

test('submitting a conversation cannot send or erase drafts for a different session', async () => {
  const origin = { tab: 'a', agent: 't7', stamp: 'same-process', conversation: 'one' };
  const selected = { ...draft, origin };
  const other = { ...draft, id: 'd2', text: 'Not for this task', origin: { ...origin, conversation: 'two' } };
  const combined = { drafts: [other, selected] };
  const io = mock(); io.write(combined);
  assert.equal(await deliver(io, scope, combined, target, text, note, selected), true);
  assert.deepEqual(io.read().drafts, [other]);
  assert.deepEqual(io.calls, [['send', '--if', 'idle', '--', 't7', text]]);
});

test('old/new ranges, contiguous changes, and file anchors use source coordinates', () => {
  assert.equal(excerpt(rows, draft.anchor), '1: new\n2: extra');
  assert.equal(excerpt(rows, lineAnchor(rows[0])), '1: old');
  assert.equal(excerpt(rows, { ...draft.anchor, kind: 'hunk' }), '-old\n+new\n+extra');
  assert.equal(excerpt(rows, { kind: 'file' }), '');
  assert.throws(() => excerpt(rows, { ...draft.anchor, end: 50 }));
  for (const split of [true, false]) {
    const list = displayRows(rows, split, new Set());
    const annotated = annotate(list, [draft], draft.version);
    const index = annotated.findIndex(r => r.kind === 'comment');
    assert.equal(annotated[index - 1].after.number, 1);
    assert.deepEqual(annotate(list, [draft], 'other'), list);
  }
});

test('missing final newline notes do not separate a replacement pair or its review excerpt', () => {
  const input = '@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n';
  const parsed = parsePatch(input, file).rows;
  const split = displayRows(parsed, true, new Set());
  assert.equal(split[0].before.text, 'old');
  assert.equal(split[0].after.text, 'new');
  for (const side of ['before', 'after']) {
    assert.equal(excerpt(parsed, { side, start: 1, kind: 'hunk' }), '-old\n+new');
  }
});

test('draft persistence isolates space, machine and worktree; stale edits cannot overwrite newer comments', () => {
  for (const delta of [{ on: 'remote' }, { cwd: '/second' }, { space: 'b' }]) {
    assert.notEqual(bucket(scope), bucket({ ...scope, repo: { ...scope.repo, ...delta } }));
  }
  assert.equal(bucket(scope), bucket({ ...scope, head: 'def' }));
  assert.notEqual(bucket(scope), bucket({ ...scope, branch: 'feature' }));
  const saved = updateDraft({ drafts: [] }, null, draft);
  assert.deepEqual(saved, state);
  const edited = updateDraft(saved, draft, { ...draft, text: 'Updated' });
  assert.throws(() => updateDraft(edited, draft, null), /changed/);
  assert.throws(() => updateDraft(saved, null, { ...draft, text: ' ' }));
  assert.throws(() => updateDraft({ ...saved, attempt: {} }, draft, null));
  assert.deepEqual(updateDraft(saved, draft, null), { drafts: [] });
});

test('only matching idle attached agents qualify, never a shell or another machine', () => {
  assert.ok(target);
  for (const delta of [{ status: 'working' }, { status: 'blocked' }, { status: 'done' }, { state: 'dead' }, { parent: 't8' },
    { foreground: { ...terminal.foreground, name: 'zsh' } }, { report: { app: 'codex', state: 'idle' } }, { program: { shell: true } }]) {
    assert.deepEqual(recipients(scope, [agent], [{ ...terminal, ...delta }]), []);
  }
  assert.deepEqual(recipients(scope, [{ ...agent, space: 'other' }], [terminal]), []);
  assert.deepEqual(recipients({ repo: { ...scope.repo, on: 'remote' } }, [agent], [terminal]), []);
});

test('a read Pi completion is clipboard-only even when the app shows idle', async () => {
  const done = { ...terminal, status: 'done', report: { app: 'pi', state: 'done' }, labels: { 'herdr.seen': '4' } };
  const root = async () => ({ code: 0, stdout: '/project' });
  const resolve = t => resolveTargets(root, scope, [agent], [t]);
  const route = await resolve(done);
  assert.equal(route.target.manual, true);
  assert.equal(route.target.pane, agent.pane);
  assert.deepEqual(recipients(scope, [agent], [done]), []);
  const io = mock();
  await assert.rejects(deliver(io, scope, state, route.target, text, note), /eligible recipient/);
  assert.deepEqual(io.calls, []);
  for (const change of [{ labels: { 'herdr.seen': '3' } }, { status: 'working' }, { report: terminal.report },
    { foreground: { ...terminal.foreground, name: 'zsh' } }]) {
    assert.equal((await resolve({ ...done, ...change })).target, undefined);
  }
  assert.equal((await resolve(terminal)).target.manual, false);
});

test('local seen-done Pi uses the bridge only, retains drafts unless the exact receipt arrives', async () => {
  const done = { ...terminal, status: 'done', report: { app: 'pi', state: 'done' }, labels: { 'herdr.seen': '4' } };
  for (const status of ['received', 'unknown', 'refused', 'wrong-id', 'disconnect', 'missing']) {
    const io = mock(), actions = [];
    io.exec.pi = async (_, choice, action, id, body, active) => {
      actions.push(action);
      if (status === 'missing') throw new Error('unavailable');
      if (action === 'probe') return { status: 'ready', binding: 'session:leaf', ticket: 'a'.repeat(48) };
      assert.equal(choice.binding, 'session:leaf');
      assert.equal(body, text);
      assert.equal(active(), true);
      assert.equal(id, io.read().attempt.id);
      if (status === 'disconnect') throw new Error('lost');
      if (status === 'wrong-id') return { status: 'received', id: 'other', entry: 'msg' };
      return { status, id, entry: 'msg', error: 'Pi is busy' };
    };
    const route = await resolveTargets(io.exec, scope, [agent], [done]);
    io.targets = () => [route.target];
    const send = deliver(io, scope, state, route.target, text, note);
    if (status === 'missing' || status === 'refused') {
      await assert.rejects(send, status === 'missing' ? /eligible recipient/ : /Pi is busy/);
      assert.deepEqual(io.read(), state);
    } else {
      assert.equal(await send, status === 'received');
      if (status === 'received') assert.deepEqual(io.read(), { drafts: [] });
      else assert.ok(io.read().attempt && io.read().drafts.length === 1);
    }
    assert.deepEqual(actions, status === 'missing' ? ['probe'] : ['probe', 'send']);
    assert.deepEqual(io.calls, []);
  }
});

test('valid review: durable reservation then one idle-only message, including lines and note', async () => {
  const io = mock();
  assert.equal(await submit(io), true);
  assert.deepEqual(io.calls, [['send', '--if', 'idle', '--', 't7', text]]);
  assert.match(text, /> 1: new\n> 2: extra\nPlease reuse this\.\n\nRun tests\.$/);
  assert.deepEqual(io.read(), { drafts: [] });
  await assert.rejects(submit(io));
  assert.equal(io.calls.length, 1);
});

test('stale worktree or draft, changed recipient, cancelled dialog and persistence failure never send', async () => {
  for (const delta of [{ wrongRoot: true }, { changed: true }, { active: () => false },
    { targets: () => recipients(scope, [agent], [{ ...terminal, created_ms: 44 }]) },
    { targets: () => recipients(scope, [agent], [{ ...terminal, turn: 5 }]) },
    { read: () => ({ drafts: [] }) }, { write: () => { throw new Error('quota'); } }]) {
    const io = Object.assign(mock(), delta);
    await assert.rejects(submit(io));
    assert.equal(io.calls.length, 0);
  }
  const io = mock();
  const verified = await validateDrafts(io.exec, scope, [{ ...draft, head: 'older' }]);
  assert.deepEqual(verified, { stale: ['d1'], quotes: {} });
  await assert.rejects(deliver(io, scope, state, target, text + 'modified', note));
  assert.equal(io.calls.length, 0);
});

test('unknown delivery retains drafts and blocks retry; concurrent submissions only deliver once', async () => {
  for (const delta of [{ disconnect: true }, { code: 1 }]) {
    const io = Object.assign(mock(), delta);
    assert.equal(await submit(io), false);
    assert.deepEqual(io.read().drafts, [draft]);
    assert.equal(io.read().attempt.address, 't7');
    await assert.rejects(submit(io));
    assert.equal(io.calls.length, 1);
  }
  const io = mock();
  await Promise.allSettled([submit(io), submit(io)]);
  assert.equal(io.calls.length, 1);
});

test('an in-flight review cannot be unlocked by another dialog until the transport settles', async () => {
  const io = mock();
  let finish, started;
  const ready = new Promise(resolve => { started = resolve; });
  io.send = () => new Promise(resolve => { finish = resolve; started(); });
  const pending = submit(io);
  await ready;
  const attempt = io.read().attempt;
  assert.equal(canRecover(attempt, Infinity), false);
  assert.equal(canRecover({ ...attempt, id: 'other-view' }), false);
  renew(io, attempt.id);
  assert.ok(io.read().attempt.until >= attempt.until);
  finish({ code: 1 });
  assert.equal(await pending, false);
  assert.equal(canRecover(io.read().attempt), true);
  assert.equal(canRecover(attempt, attempt.until + 1), true);
});

test('detached drafts stay discoverable across HEAD changes', () => {
  assert.equal(bucket({ ...scope, branch: 'Detached · abcd1234' }), bucket({ ...scope, branch: 'Detached · 12345678' }));
});

test('unsafe characters and oversize UTF-8 messages are copy only', () => {
  assert.ok(sendProblem('hello\x1b[201~'));
  assert.ok(sendProblem('😀'.repeat(2001)));
  assert.equal(sendProblem('a\nb\t🙂'), null);
});

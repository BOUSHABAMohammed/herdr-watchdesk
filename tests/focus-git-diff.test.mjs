import test from 'node:test';
import assert from 'node:assert/strict';
import { changedRange, displayRows, parsePatch } from '../mods/herdr-watchdesk-git/diff.js';
import { adjacent, changeMark, checkMarks, fileKey, orderedFiles, revision } from '../mods/herdr-watchdesk-git/review.js';

import { selectLines } from '../mods/herdr-watchdesk-git/lines.js';
import { lineAnchor, annotate } from '../mods/herdr-watchdesk-git/comments.js';

const file = { path: 'app.ts', group: 'Unstaged' };
const scope = { repo: { cwd: '/project', on: null }, branch: 'feature', head: 'abc', file };
const header = `index ${'a'.repeat(40)}..${'b'.repeat(40)} 100644\n--- a/app.ts\n+++ b/app.ts\n`;
const diff = body => parsePatch(header + '@@ -1,5 +1,6 @@\n' + body, file);

test('unified gutter counts each side independently and split fills missing partners', () => {
  const model = diff(' const name = 1;\n-old\n+new\n+extra\n last\n');
  assert.deepEqual(model.rows.map(r => [r.before?.number, r.after?.number]),
    [[1, 1], [2, undefined], [undefined, 2], [undefined, 3], [3, 4]]);
  const split = displayRows(model.rows, true, new Set());
  assert.deepEqual(split.map(r => [r.before?.text, r.after?.text]),
    [['const name = 1;', 'const name = 1;'], ['old', 'new'], [undefined, 'extra'], ['last', 'last']]);
  assert.equal(model.lastNumber, 4);
  assert.equal(model.rows[0].after.spans[0].cls, 'keyword');
});

test('split aligns the threshold edit past an insertion without moving review anchors', () => {
  const { rows } = diff(' function shipping(cart) {\n-  if (cart.total > FREE_OVER) {\n+  if (cart.express) return EXPRESS;\n+  if (cart.total >= FREE_OVER) {\n   return 0;\n');
  const split = displayRows(rows, true, new Set());
  assert.equal(split[1].before, null);
  assert.equal(split[2].matched, true);
  assert.equal(split[2].before.number, 2);
  assert.equal(split[2].after.number, 3);
  assert.equal(selectLines(split, 1, 2, 'before'), null);
  assert.deepEqual(selectLines(split, 0, 2, 'before'), { kind: 'line', side: 'before', start: 1, end: 2 });
  const draft = { anchor: lineAnchor(split[2], 'before'), version: 'v' };
  assert.equal(annotate(split, [draft], 'v')[3].draft, draft);
  assert.deepEqual(displayRows(rows, false, new Set()), rows);
});

test('uncertain and oversized replacements retain positional rows without emphasis', () => {
  for (const body of ['-apple\n+berry\n', '-some old value\n'.repeat(70) + '+some new value\n'.repeat(70)]) {
    const { rows } = diff(body);
    const paired = displayRows(rows, true, new Set());
    assert.equal(paired.length, rows.length / 2);
    assert.ok(paired.every(row => !row.matched && row.before.number === row.after.number));
  }
});

test('removed multiline comment does not leak into additions; blank lines and no-newline markers stay distinct', () => {
  const model = diff('-/* gone\n+const x = 1;\n+\n\\ No newline at end of file\n');
  assert.equal(model.rows[0].before.spans[0].cls, 'comment');
  assert.equal(model.rows[1].after.spans[0].cls, 'keyword');
  assert.equal(model.rows[2].after.text, '');
  assert.equal(model.rows[3].kind, 'note');
});

test('context folds preserve three lines beside changes and reopen without renumbering', () => {
  const block = Array.from({ length: 10 }, (_, i) => ` line ${i}\n`).join('');
  const { rows } = diff(`${block}+first\n${block}-last\n${block}`);
  const collapsed = displayRows(rows, false, new Set());
  const folds = collapsed.filter(row => row.kind === 'fold');
  assert.deepEqual(folds.map(row => row.count), [7, 4, 7]);
  const open = displayRows(rows, false, new Set(folds.map(row => row.id)));
  assert.deepEqual(open.filter(row => row.kind !== 'fold'), rows);
  assert.equal(collapsed.filter(row => row.kind === ' ').length, 12);
});

test('inline emphasis preserves common prefix and suffix, including emoji boundaries', () => {
  assert.deepEqual(changedRange('left false;', 'left true;'), [5, 9]);
  assert.deepEqual(changedRange('a😃b', 'a😄b'), [1, 3]);
  assert.equal(changedRange('old', 'new'), null);
  assert.equal(changedRange('same', 'same'), null);
});

test('binary and metadata-only diffs are readable without treating headers as source', () => {
  const text = header + 'Binary files a/app.ts and b/app.ts differ\n';
  assert.equal(parsePatch(text, file).binary, true);
  assert.equal(revision(text), null);
  const rename = parsePatch('rename from a\nrename to b\n', file);
  assert.deepEqual(rename.rows.map(r => r.text), ['rename from a', 'rename to b']);
  assert.equal(diff('+a\n+' + 'x'.repeat(10000)).truncated, true);
  assert.equal(diff('+a\n'.repeat(20001)).truncated, true);
});

test('navigation follows sidebar groups, wraps and refuses a different root or branch', () => {
  const files = [file, { ...file, group: 'Staged' }, { path: 'new', group: 'Untracked' }];
  const data = { ...scope, files };
  assert.deepEqual(orderedFiles(files), [files[1], file, files[2]]);
  assert.equal(adjacent(data, scope, -1), files[1]);
  assert.equal(adjacent(data, { ...scope, file: files[2] }, 1), files[1]);
  assert.equal(adjacent(data, { ...scope, branch: 'other' }, 1), null);
  assert.equal(adjacent(data, { ...scope, repo: { cwd: '/different' } }, -1), null);
  assert.equal(adjacent({ ...data, files: [file] }, scope, 1), null);
});

test('review identity isolates machine, worktree, branch, head and stage; bounded marks exclude source', () => {
  const key = fileKey(scope, file);
  for (const delta of [{ repo: { ...scope.repo, on: 'server' } }, { repo: { cwd: '/other' } }, { head: 'def' }, { branch: 'other' }]) {
    assert.notEqual(fileKey({ ...scope, ...delta }, file), key);
  }
  assert.notEqual(fileKey(scope, { ...file, group: 'Staged' }), key);
  const version = revision(header + '@@ -1 +1 @@\n-secret\n+secret2\n');
  assert.equal(version, header.split('\n')[0]);
  assert.equal(revision('index abc..def\n'), null);
  assert.deepEqual(changeMark(changeMark({}, key, version), key, null), {});
  const marks = Object.fromEntries(Array.from({ length: 256 }, (_, n) => [`key${n}`, version]));
  const next = changeMark(marks, key, version);
  assert.equal(Object.keys(next).length, 256);
  assert.equal(next.key0, undefined);
});

test('review verification rotates through bounded batches and leaves transient failures alone', async () => {
  const files = Array.from({ length: 6 }, (_, n) => ({ ...file, path: `name${n}` }));
  const marks = Object.fromEntries(files.map(f => [fileKey(scope, f), revision(header)]));
  const seen = [];
  const exec = async (_, args) => {
    seen.push(args.at(-1));
    if (args.at(-1) === 'name2') throw new Error('offline');
    return { code: 0, stdout: args.at(-1) === 'name4' ? header.replace('bbbb', 'cccc') : header };
  };
  const data = { ...scope, files };
  const first = await checkMarks(exec, data, marks, 0);
  assert.deepEqual(first, { stale: [], cursor: 4 });
  const second = await checkMarks(exec, data, marks, first.cursor);
  assert.deepEqual(second.stale, [fileKey(scope, files[4])]);
  assert.equal(seen.length, 8);
});

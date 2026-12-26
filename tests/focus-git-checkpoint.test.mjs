import test from 'node:test';
import assert from 'node:assert/strict';
import { checkpointFiles, snapshot, patch } from '../mods/herdr-watchdesk-git/git.js';
import { parsePatch } from '../mods/herdr-watchdesk-git/diff.js';
import { bucket, validateDrafts } from '../mods/herdr-watchdesk-git/comments.js';
import { adjacent, fileKey, checkMarks, revision } from '../mods/herdr-watchdesk-git/review.js';

const id = '1'.repeat(32), before = 'a'.repeat(40), after = 'b'.repeat(40), empty = '0'.repeat(40);
const repo = { cwd: '/project', on: null, space: 's', checkpoint: { id, branch: 'main' } };
const listing = `:100644 100644 ${before} ${after} M\0app.ts\0:000000 100644 ${empty} ${after} A\0a\tb\n\0` +
  '1\t1\tapp.ts\0-\t-\ta\tb\n\0';
const text = `index ${before}..${after} 100644\n@@ -1 +1 @@\n-57\n+64\n`;

test('checkpoint raw and numstat paths, including NUL-delimited binary files', () => {
  const [file, added] = checkpointFiles(listing);
  assert.equal(file.version, revision(text));
  assert.equal(added.version, revision(`new file mode 100644\nindex ${empty}..${after}\n`));
  assert.equal(added.path, 'a\tb\n');
  assert.equal(added.stats.binary, true);
  assert.deepEqual(checkpointFiles(''), []);
  assert.throws(() => checkpointFiles(':broken\0name\0'));
  assert.throws(() => checkpointFiles(listing.slice(0, -1)));
});

test('file to symlink changes track both sections without rendering headers as source', () => {
  const [file] = checkpointFiles(`:100644 120000 ${before} ${after} T\0link\0` + '1\t1\tlink\0');
  const body = `diff --git a/link b/link\ndeleted file mode 100644\nindex ${before}..${empty}\n--- a/link\n+++ /dev/null\n@@ -1 +0,0 @@\n-old\n` +
    `diff --git a/link b/link\nnew file mode 120000\nindex ${empty}..${after}\n--- /dev/null\n+++ b/link\n@@ -0,0 +1 @@\n+new\n`;
  assert.equal(revision(body), file.version);
  assert.notEqual(revision(body.replace(after, before)), file.version);
  const source = parsePatch(body, file).rows.filter(row => row.before || row.after);
  assert.deepEqual(source.map(row => (row.before || row.after).text), ['old', 'new']);
});

test('marks, drafts and navigation cannot cross checkpoints or fall back to a worktree diff', async () => {
  const calls = [];
  const exec = { checkpoint: async (...args) => {
    calls.push(args);
    return args[1] === 'list' ? listing : text;
  } };
  const data = await snapshot(exec, repo);
  const file = data.files.find(f => f.path === 'app.ts');
  const key = fileKey(data, file);
  assert.equal(data.summary.count, 2);
  assert.equal(await patch(exec, repo, file), text);
  assert.deepEqual(calls[1], [repo, 'patch', 'main', id, 'app.ts', 1000000, 'M']);
  const other = await snapshot(exec, { ...repo, checkpoint: { ...repo.checkpoint, id: '2'.repeat(32) } });
  assert.notEqual(bucket(data), bucket(other));
  assert.notEqual(bucket(data), bucket({ ...data, repo: { ...repo, checkpoint: null } }));
  assert.equal(adjacent(other, { ...data, file }, 1), null);
  assert.notEqual(fileKey(other, file), key);
  await assert.rejects(patch(exec, { ...repo, checkpoint: null }, file), /missing/);
  await assert.rejects(patch(exec, repo, { ...file, group: 'Staged' }), /changed/);
  const prior = calls.length;
  assert.deepEqual((await checkMarks(exec, data, { [key]: file.version }, 0)).stale, []);
  assert.deepEqual((await checkMarks(exec, data, { [key]: 'outdated' }, 0)).stale, [key]);
  assert.equal(calls.length, prior);
  const draft = { id: 'comment', file, head: data.head, version: file.version, anchor: { side: 'after', start: 1, end: 1 } };
  assert.deepEqual(await validateDrafts(exec, data, [draft]), { stale: [], quotes: { comment: '1: 64' } });
  assert.deepEqual((await validateDrafts(exec, other, [draft])).stale, ['comment']);
});

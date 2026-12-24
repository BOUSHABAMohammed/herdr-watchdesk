import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { status, numstat, patch, snapshot, folders } from '../mods/herdr-watchdesk-git/git.js';
import { fileKey, revision, checkMarks } from '../mods/herdr-watchdesk-git/review.js';
import { parsePatch, displayRows } from '../mods/herdr-watchdesk-git/diff.js';
import { attachFindings, capture, current, planned, reviewKey } from '../mods/herdr-watchdesk-git/independent.js';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'wd-git-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { HOME: home, PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const cwd = join(home, 'project');
  function run(cmd, args, opts) {
    const result = spawnSync(cmd, args, { cwd: opts.cwd, env, encoding: 'utf8' });
    if (result.error) throw result.error;
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }
  function git(...args) {
    const r = run('git', args, { cwd: home });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  }
  git('init', '-q', '-b', 'sample', cwd);
  const write = (path, text) => writeFileSync(join(cwd, path), text);
  return { home, cwd, write, run, git: (...args) => git('-C', cwd, ...args) };
}

test('delegated review freezes mixed edits and anchors findings only on the matching side and revision', async t => {
  const { cwd, run, git, write } = fixture(t);
  write('a.js', 'original\n');
  git('add', 'a.js');
  write('a.js', 'updated!\n');
  write('new.txt', 'new\n');
  const index = join(cwd, '.git/index');
  const initial = readFileSync(index), refs = git('for-each-ref');
  const data = await snapshot(run, { cwd, space: 'A' });
  const { files, job } = await capture(run, data);
  assert.deepEqual(files.map(f => f.group), ['Staged', 'Unstaged', 'Untracked']);
  assert.deepEqual(files[1].lines, ['before:1', 'after:1']);
  assert.ok(!JSON.stringify(job).includes('updated!'));
  assert.notEqual(reviewKey(data), reviewKey({ ...data, repo: { ...data.repo, space: 'B' } }));
  const selection = { ...data, file: files[1] };
  const findings = [{ id: 0, file: 1, anchor: 'after:1', decision: 'accepted' }, { id: 1, file: 0, anchor: 'after:1' }];
  const complete = { ...job, state: 'complete', findings };
  for (const split of [true, false]) {
    const rows = displayRows(parsePatch(files[1].diff, files[1]).rows, split, new Set());
    const out = attachFindings(rows, complete, selection, files[1].version);
    assert.equal(out.length, rows.length + 1);
    assert.deepEqual(out.at(-1).finding, findings[0]);
    assert.equal(attachFindings(rows, complete, selection, files[0].version), rows);
    assert.equal(attachFindings(rows, { ...complete, outdated: true }, selection, files[1].version), rows);
  }
  assert.ok(await current(run, data, job));
  write('a.js', 'another!\n');
  assert.equal(await current(run, data, job), false);
  assert.match(files[1].diff, /updated!/);
  assert.deepEqual(readFileSync(index), initial);
  assert.equal(git('for-each-ref'), refs);
  assert.equal(readFileSync(join(cwd, 'a.js'), 'utf8'), 'another!\n');
});

test('review never includes ignored, sensitive, nested or binary files in the submitted diff', async t => {
  const { cwd, run, git, write } = fixture(t);
  write('.gitignore', 'hidden.txt\n');
  write('hidden.txt', 'ignored\n');
  write('sample.txt', 'public\n');
  for (const name of ['prod.env', '.envrc', 'config.tfvars', '.env.development', 'id_rsa']) write(name, 'private\n');
  write('config.py', 'SECRET_KEY = "abcdefgh12345"\n');
  write('db.conf', 'DB_PASSWORD=hunter2hunter2\n');
  write('aws.config', 'AWS_SECRET_ACCESS_KEY="abcdefghijklmnopqrstuvwxyz"\n');
  write('binary', Buffer.from([0,1,2]));
  git('init', '-q', 'nested');
  const data = await snapshot(run, { cwd, space: 'A' });
  const { files } = await capture(run, data);
  assert.deepEqual(files.map(f => f.path), ['.gitignore', 'sample.txt']);
  assert.equal(planned({ ...data, files: [{ path: 'nested/', group: 'Untracked' }] }).included.length, 0);
  assert.throws(() => planned({ ...data, repo: { on: 'remote' } }), /local/);
  assert.throws(() => planned({ ...data, files: [{ group: 'Conflicts' }] }), /conflicts/);
});

test('capture fails when files move between reads', async t => {
  const { cwd, run, write } = fixture(t);
  write('editing', 'one\n');
  const data = await snapshot(run, { cwd });
  const racing = (cmd, args, opts) => {
    const result = run(cmd, args, opts);
    if (args.includes('--no-index')) write('editing', 'two\n');
    return result;
  };
  await assert.rejects(capture(racing, data), /moved/);
});

test('nested cwd: unborn branch, staged and unstaged versions, literal filenames, unchanged index', async t => {
  const { cwd, run, git, write } = fixture(t);
  const path = 'src/ [file]\tname\n.ts';
  mkdirSync(join(cwd, 'src'));
  write(path, 'original\n');
  git('add', '.');
  write(path, 'edited\n');
  write('src/binary', Buffer.from([0, 1, 2]));
  const index = join(cwd, '.git/index');
  const before = readFileSync(index);
  const data = await snapshot(run, { cwd: join(cwd, 'src') });
  assert.equal(data.branch, 'sample');
  assert.equal(data.head, '(initial)');
  assert.deepEqual(data.summary, { count: 2, add: 2, del: 1 });
  assert.deepEqual(data.files.map(f => f.group), ['Staged', 'Unstaged', 'Untracked']);
  assert.equal(data.files[0].path, path);
  assert.deepEqual(data.files[0].stats, { add: 1, del: 0 });
  assert.deepEqual(data.files[1].stats, { add: 1, del: 1 });
  const staged = await patch(run, data.repo, data.files[0]);
  assert.match(staged, /\+original/);
  assert.doesNotMatch(staged, /edited/);
  assert.match(await patch(run, data.repo, data.files[1]), /-original\n\+edited/);
  assert.match(await patch(run, data.repo, data.files[2]), /Binary files/);
  assert.deepEqual(readFileSync(index), before);
});

test('untracked pathspec syntax is literal, ignored files are excluded, stale selections fail closed', async t => {
  const { cwd, run, git, write } = fixture(t);
  write('.gitignore', 'secret\n');
  write('secret', 'hidden');
  write(':(glob)*', 'literal\n');
  const data = await snapshot(run, { cwd });
  assert.ok(!data.files.some(f => f.path === 'secret'));
  const file = data.files.find(f => f.path === ':(glob)*');
  assert.match(await patch(run, data.repo, file), /\+literal/);
  git('add', '.');
  await assert.rejects(patch(run, data.repo, file), /File changed/);
});

test('real Git: same-size worktree edit invalidates only its own review, not the staged revision', async t => {
  const { cwd, run, git, write } = fixture(t);
  const lines = Array.from({ length: 35 }, (_, i) => `export const retry${i} = ${i};`).join('\n') + '\n';
  write('limits.ts', lines);
  git('add', '.');
  write('limits.ts', lines.replace('= 14;', '= 42;'));
  const data = await snapshot(run, { cwd });
  const marks = {};
  for (const file of data.files) {
    const text = await patch(run, data.repo, file);
    marks[fileKey(data, file)] = revision(text);
    if (file.group === 'Unstaged') {
      const rows = displayRows(parsePatch(text, file).rows, true, new Set());
      assert.deepEqual(rows.filter(row => row.kind === 'fold').map(row => row.count), [11, 17]);
      assert.equal(rows.find(row => row.kind === 'pair').after.number, 15);
    }
  }
  assert.equal(Object.keys(marks).length, 2);
  assert.deepEqual((await checkMarks(run, data, marks, 0)).stale, []);
  write('limits.ts', lines.replace('= 14;', '= 57;'));
  assert.deepEqual((await checkMarks(run, data, marks, 0)).stale, [fileKey(data, data.files[1])]);
});

test('untracked directory links show link text, not the linked directory contents', async t => {
  const { cwd, run, write } = fixture(t);
  mkdirSync(join(cwd, 'target'));
  write('target/null', 'not the link');
  symlinkSync('target', join(cwd, 'link'));
  const data = await snapshot(run, { cwd });
  const text = await patch(run, data.repo, data.files.find(f => f.path === 'link'));
  assert.match(text, /new file mode 120000/);
  assert.match(text, /\+target\n/);
  assert.doesNotMatch(text, /not the link/);
  assert.ok(revision(text));
});

test('staged rename from file to folder does not include newly added siblings', async t => {
  const { cwd, write, git, run } = fixture(t);
  git('config', 'user.name', 'BOUSHABAMohammed');
  git('config', 'user.email', '15806599+BOUSHABAMohammed@users.noreply.github.com');
  for (const key of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) assert.match(git('var', key), /15806599\+BOUSHABAMohammed@/);
  write('x', 'original\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  git('mv', 'x', 'tmp');
  mkdirSync(join(cwd, 'x'));
  git('mv', 'tmp', 'x/a');
  write('x/b', 'other\n');
  git('add', '.');
  const data = await snapshot(run, { cwd });
  const file = data.files.find(f => f.path === 'x/a');
  assert.equal(file.code, 'R');
  const text = await patch(run, data.repo, file);
  assert.match(text, /rename to x\/a/);
  assert.doesNotMatch(text, /other|x\/b/);
});

test('ordinary no-index warnings are not fatal and blank context retains Git prefixes', async () => {
  const file = { group: 'Untracked', path: 'new' };
  const exec = async (cmd, args) => {
    if (cmd === 'readlink') return { code: 1 };
    assert.ok(args.includes('diff.suppressBlankEmpty=false'));
    if (args.includes('ls-files')) return { code: 0, stdout: 'new\0' };
    return { code: 1, stdout: 'diff --git a/new b/new\n', stderr: 'warning: line endings' };
  };
  assert.match(await patch(exec, { cwd: '/project' }, file), /^diff --git/);
});

test('non-repository and clean tree are different states', async t => {
  const { cwd, home, run } = fixture(t);
  assert.equal(await snapshot(run, { cwd: home }), null);
  assert.deepEqual((await snapshot(run, { cwd })).files, []);
});

test('renames, detached HEAD, binary stats, conflict and folder grouping', () => {
  assert.equal(status('# branch.oid abcdef0123\0# branch.head topic\0# branch.upstream origin/topic\0').upstream, 'origin/topic');
  const result = status('# branch.oid abcdef0123\0# branch.head (detached)\0' +
    '2 RM N... 100644 100644 100644 aaa bbb R100 dir/new file\0old\0' +
    'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict\0');
  assert.equal(result.branch, 'Detached · abcdef01');
  assert.deepEqual(result.files, [
    { group: 'Staged', code: 'R', path: 'dir/new file', from: 'old' },
    { group: 'Unstaged', code: 'M', path: 'dir/new file' },
    { group: 'Conflicts', code: 'U', path: 'conflict' },
  ]);
  assert.deepEqual(folders(result.files).map(([dir, list]) => [dir, list.length]), [['', 1], ['dir', 2]]);
  const stats = numstat('0\t0\t\0old\0dir/new file\0-\t-\tbin\0');
  assert.deepEqual(stats.get('dir/new file'), { add: 0, del: 0 });
  assert.equal(stats.get('bin').binary, true);
  assert.throws(() => status('? missing terminator'), /Incomplete/);
});

test('read operations pin the remote machine and root, disable external diff and optional locks', async () => {
  const calls = [];
  const exec = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { code: 0, stdout: args.includes('rev-parse') ? '/other tree\n' : args.includes('status')
      ? '# branch.head remote\0' + '1 .D N... 100644 100644 000000 aaa bbb -file\0' : '' };
  };
  const data = await snapshot(exec, { cwd: '/other tree/sub', on: 'remote' });
  await patch(exec, data.repo, data.files[0]);
  for (const { cmd, args, opts } of calls) {
    assert.equal(cmd, 'git');
    assert.equal(opts.on, 'remote');
    assert.equal(opts.cwd, args.includes('rev-parse') ? '/other tree/sub' : '/other tree');
    assert.ok(args.includes('--no-optional-locks'));
    if (args.includes('diff')) assert.ok(args.includes('--no-ext-diff') && args.includes('--no-textconv'));
  }
  assert.deepEqual(calls.at(-1).args.slice(-2), ['--', '-file']);
});

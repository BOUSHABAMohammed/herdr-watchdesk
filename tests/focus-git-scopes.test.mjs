import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { symlinkSync, chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { patch, snapshot } from '../mods/herdr-watchdesk-git/git.js';
import { requested, verifyFixes } from '../mods/herdr-watchdesk-git/fixes.js';
import { correctionDelta, reportBlocks } from '../mods/herdr-watchdesk-git/verification.js';
import { fileURLToPath } from 'node:url';
import { capture, current, reviewBatches, reviewKey } from '../mods/herdr-watchdesk-git/independent.js';
import { targets, pin, fetchTarget, targetKey, recentCommits } from '../mods/herdr-watchdesk-git/comparisons.js';

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'wd-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { HOME: cwd, PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
  const exec = (cmd, args, opts) => {
    const r = spawnSync(cmd, args, { cwd: opts.cwd, encoding: 'utf8', env });
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const git = (...args) => {
    const r = exec('git', args, { cwd });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.trim();
  };
  const write = (path, text) => writeFileSync(join(cwd, path), text + '\n');
  const commit = path => { git('add', '--', path); git('commit', '-qm', path); return git('rev-parse', 'HEAD'); };
  git('init', '-qb', 'trunk');
  git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid');
  write('a', 'before');
  const root = commit('a');
  write('upstream', 'only upstream');
  const target = commit('upstream');
  git('switch', '-qc', 'feature/review', root);
  write('a', 'after'); write('b', 'another'); git('add', 'b');
  const tip = commit('a');
  const work = () => snapshot(exec, { cwd, space: 'test' });
  return { git, cwd, work, root, target, tip, write, exec };
}

test('a split type change does not count the second section headers as changed lines', () => {
  const diff = 'diff --git a/x b/x\n@@ -1 +0,0 @@\n-old\ndiff --git a/x b/x\n--- /dev/null\n+++ b/x\n@@ -0,0 +1,100 @@\n' + ('+' + 'a'.repeat(1000) + '\n').repeat(100);
  const lines = ['before:1', ...Array.from({ length: 100 }, (_, i) => `after:${i + 1}`)];
  const [first, second] = reviewBatches([{ path: 'x', group: 'Branch', diff, lines }]).flat();
  assert.equal(first.lines.length, first.diff.split('\n').filter(l => l.startsWith('+a')).length + 1);
  assert.equal(second.lines[0], `after:${first.lines.length}`);
});

test('oversized historical scopes allow explicit subsets without losing revision or privacy checks', async t => {
  const { exec, work, git, target, write } = fixture(t);
  for (let i = 0; i < 61; i++) write(`entry-${i}`, 'new');
  write('large', 'a'.repeat(1000).concat('\n').repeat(100));
  git('add', '--', 'large', ...Array.from({ length: 61 }, (_, i) => `entry-${i}`));
  git('commit', '-qm', 'many');
  const data = await work();
  for (const choice of [{ kind: 'branch', ref: 'refs/heads/trunk', id: target }, { kind: 'commit', hash: data.head }]) {
    const { scope, files, requests, job } = await capture(exec, data, choice);
    assert.equal(files.length, choice.kind === 'branch' ? 64 : 62);
    assert.equal(job.batchCount, 3);
    assert.equal(requests[0].length, 60);
    for (const batch of requests) {
      assert.ok(batch.reduce((n, f) => n + f.diff.length, 0) <= 96000);
      for (const f of batch) assert.equal(job.manifest[f.index].path, f.path);
    }
    assert.deepEqual([...new Set(requests.flat().map(f => f.path))], files.map(f => f.path));
    const choose = paths => capture(exec, data, { ...choice, subset: { history: scope.history, paths } });
    const large = await choose(['large']);
    const parts = large.requests.flat();
    assert.equal(parts.length, 2);
    assert.deepEqual(parts.flatMap(f => f.lines), large.files[0].lines);
    assert.equal(parts[0].diff + parts[1].diff.replace(/^@@ .*\n/, ''), large.files[0].diff);
    assert.ok(parts[1].diff.startsWith(`@@ -0 +${parts[0].lines.length + 1} @@`));
    await assert.rejects(choose(['missing']), /changed/);
    await assert.rejects(choose([]), /changed/);
    const result = await choose(['entry-60']);
    assert.deepEqual(result.files.map(f => f.path), ['entry-60']);
    assert.match(result.job.title, /1 of /);
    assert.deepEqual(result.job.history, scope.history);
    await assert.rejects(capture(exec, data, { ...choice, subset: { history: { ...scope.history, tip: target }, paths: ['entry-60'] } }), /changed/);
  }
});

function pollingFixture(t) {
  const repo = fixture(t), calls = [];
  const exec = (cmd, args, opts) => {
    calls.push(args);
    return repo.exec(cmd, args, opts);
  };
  const script = fileURLToPath(new URL('../mods/herdr-watchdesk-git/verify_fixes.py', import.meta.url));
  exec.verifyFiles = (where, paths, action) => {
    assert.equal(action, 'plain-blobs');
    const r = exec('python3', ['-I', '-B', script, JSON.stringify(paths), action], where);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  async function poll(job) {
    calls.length = 0;
    return current(exec, await snapshot(exec, { cwd: repo.cwd, space: 'test' }), job, { polling: true });
  }
  return { ...repo, exec, calls, poll };
}

test('idle selected reviews batch plain untracked files, still recheck inventory and never cache action checks', async t => {
  const { exec, work, calls, write, git, cwd, poll } = pollingFixture(t);
  const paths = Array.from({ length: 18 }, (_, i) => `file ${i}.md`);
  for (const path of paths) write(path, 'plain');
  const { job } = await capture(exec, await work(), { kind: 'selected', paths });
  assert.ok(await poll(job));
  assert.equal(calls.length, 7); // two snapshots, check-attr, ls-files, one no-follow helper
  assert.equal(calls.filter(a => a.includes('status')).length, 2);
  calls.length = 0;
  assert.ok(await current(exec, await work(), job));
  assert.equal(calls.filter(a => a.includes('--no-index')).length, paths.length);
  write(paths[3], 'other');
  assert.equal(await poll(job), false);
  write(paths[3], 'plain');
  assert.ok(await poll(job));
  chmodSync(join(cwd, paths[1]), 0o755);
  assert.equal(await poll(job), false);
  chmodSync(join(cwd, paths[1]), 0o644);
  write('.gitignore', paths[2]);
  assert.equal(await poll(job), false);
  write('.gitignore', 'ignore-me');
  git('add', paths[0]);
  assert.equal(await poll(job), false);
});

test('polling honors attributes, CRLF, replacements, helper failure and excluded paths', async t => {
  const { exec, work, calls, write, git, cwd, poll } = pollingFixture(t);
  const paths = ['normal', 'line', 'formatted', ...Array.from({ length: 16 }, (_, i) => `plain${i}`)];
  paths.forEach(p => write(p, 'content'));
  write('line', 'content\r');
  git('config', 'core.autocrlf', 'input');
  write('.gitattributes', 'formatted text');
  write('.env', 'hidden');
  const { job } = await capture(exec, await work(), { kind: 'selected', paths: [...paths, '.env'] });
  assert.ok(await poll(job));
  const probes = calls.filter(a => a.includes('plain-blobs'));
  assert.equal(probes.length, 1);
  assert.ok(!probes[0].at(-2).includes('formatted') && !probes[0].at(-2).includes('.env'));
  assert.ok(calls.some(a => a.includes('--no-index') && a.includes('./line')));
  write('.gitattributes', 'formatted -diff');
  assert.equal(await poll(job), false);
  write('.gitattributes', 'formatted text');
  const helper = exec.verifyFiles;
  exec.verifyFiles = () => { throw Error('unavailable'); };
  assert.ok(await poll(job));
  exec.verifyFiles = helper;
  rmSync(join(cwd, 'normal'));
  symlinkSync('formatted', join(cwd, 'normal'));
  assert.equal(await poll(job), false);
});

test('tracked polling batches staged and unstaged versions separately and detects same-size edits', async t => {
  const { exec, work, calls, write, git, poll } = pollingFixture(t);
  for (const name of ['a', 'b']) { write(name, 'index'); git('add', name); write(name, 'later'); }
  const { job } = await capture(exec, await work());
  assert.ok(await poll(job));
  assert.equal(calls.filter(a => a.includes('--full-index')).length, 2);
  write('a', 'other');
  assert.equal(await poll(job), false);
  git('add', 'a'); write('a', 'later');
  assert.equal(await poll(job), false);
  git('mv', 'b', 'moved');
  assert.equal(await poll(job), false);
});

test('historical selection cannot bypass a sensitive deletion or silently include unselected files', async t => {
  const { exec, work, git, write } = fixture(t);
  write('.env', 'private data'); git('add', '.env'); git('commit', '-qm', 'before');
  git('mv', '.env', 'public.txt'); write('a', 'updated'); git('commit', '-qam', 'after');
  const data = await work(), choice = { kind: 'commit', hash: data.head };
  const history = await pin(exec, data, choice);
  await assert.rejects(capture(exec, data, { ...choice, subset: { history, paths: ['public.txt'] } }), /No reviewable/);
});

test('commit picker pages pinned history and hands the complete selected ID to review', async t => {
  const { git, work, root, target, tip, exec } = fixture(t);
  for (let i = 0; i < 39; i++) git('commit', '--allow-empty', '-qm', `Subject ${i} · café 👩‍💻\u202e!`);
  const data = await work();
  const first = await recentCommits(exec, data);
  assert.equal(first.rows.length, 40);
  assert.equal(first.more, true);
  assert.equal(first.rows[0].subject, 'Subject 38 · café 👩‍💻 !');
  assert.equal(first.rows[0].author, 'Test');
  assert.match(first.rows[0].date, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(first.rows.at(-1).id, tip);
  assert.ok(!first.rows.some(c => c.id === target));
  git('commit', '--allow-empty', '-qm', 'New HEAD');
  const last = await recentCommits(exec, data, first.rows.length);
  assert.deepEqual(last.rows.map(c => c.id), [root]);
  assert.equal(last.more, false);
  assert.equal((await pin(exec, data, { kind: 'commit', hash: last.rows[0].id })).tip, root);
});

test('commit picker handles unborn branches and refuses malformed history', async () => {
  const data = { repo: { cwd: '/fixture' }, head: '(initial)' };
  assert.deepEqual(await recentCommits(null, data), { rows: [], more: false });
  data.head = 'c'.repeat(40);
  await assert.rejects(recentCommits(() => ({ code: 0, stdout: data.head + '\0date\0author\0partial' }), data), /Incomplete/);
  await assert.rejects(recentCommits(null, { ...data, head: '--all' }), /Invalid/);
});

test('branch comparison uses the unique merge base, pins both revisions and excludes dirty files', async t => {
  const { git, cwd, work, root, target, tip, write, exec } = fixture(t);
  write('a', 'unstaged'); write('extra', 'untracked');
  const data = await work();
  const index = readFileSync(join(cwd, '.git/index')), refs = git('for-each-ref');
  const { refs: choices, selected } = await targets(exec, data);
  assert.equal(selected, undefined);
  assert.deepEqual(choices.map(r => r.ref), ['refs/heads/trunk']);
  const choice = { kind: 'branch', ...choices[0] };
  const { files, job } = await capture(exec, data, choice);
  assert.deepEqual(files.map(f => f.path), ['a', 'b']);
  assert.match(files[0].diff, /-before\n\+after/);
  assert.equal(job.history.base, root); assert.equal(job.history.target, target); assert.equal(job.history.tip, tip);
  assert.equal(git('for-each-ref'), refs);
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), index);
  write('a', 'still dirty');
  assert.ok(await current(exec, await work(), job));
  const interrupted = (cmd, args, opts) => {
    if (args.includes('for-each-ref')) throw new Error('timeout');
    return exec(cmd, args, opts);
  };
  await assert.rejects(current(interrupted, data, job), /timeout/);
  assert.ok(await current(exec, data, job));
  git('branch', '-f', 'trunk', tip);
  assert.equal(await current(exec, data, job), false);
  await assert.rejects(capture(exec, data, choice), /moved/);
  assert.equal(await patch(exec, { ...data.repo, history: job.history }, files[0], 5), files[0].diff);
  git('branch', '-D', 'trunk');
  assert.equal(await current(exec, data, job), false);
  assert.equal((await targets(exec, data, choice.ref)).missing, choice.ref);
});

function verification(exec) {
  const script = fileURLToPath(new URL('../mods/herdr-watchdesk-git/verify_fixes.py', import.meta.url));
  exec.verifyFiles = async (repo, checks) => {
    const r = exec('python3', ['-I', '-B', script, JSON.stringify(checks)], repo);
    if (r.code !== 0) throw new Error('Live file mismatch');
  };
}

const approved = job => ({ ...job, state: 'complete', findings: [{ id: 0, file: 0, decision: 'accepted' }] });

test('historical approval checks ancestry and live bytes, not just immutable commit diffs', async t => {
  const { work, root, tip, target, write, exec } = fixture(t);
  verification(exec);
  const data = await work();
  const check = async hash => {
    const { job } = await capture(exec, data, { kind: 'commit', hash });
    return verifyFixes(exec, data, approved(job), [0]);
  };
  await check(tip);
  await assert.rejects(check(root), /affected paths changed/);
  await assert.rejects(check(target), /not in this branch/);
  const { job } = await capture(exec, data, { kind: 'branch', ref: 'refs/heads/trunk', id: target });
  await verifyFixes(exec, data, approved(job), [0]);
  chmodSync(join(data.repo.cwd, 'a'), 0o755);
  await assert.rejects(verifyFixes(exec, data, approved(job), [0]), /Live file mismatch/);
  chmodSync(join(data.repo.cwd, 'a'), 0o644);
  write('a', 'other');
  assert.ok(await current(exec, data, job));
  await assert.rejects(verifyFixes(exec, data, approved(job), [0]), /Live file mismatch/);
  await assert.rejects(check(tip), /Live file mismatch/);
});

test('a staged-only finding cannot request a fix over a different unstaged version', async t => {
  const { work, write, exec, git } = fixture(t);
  verification(exec);
  write('a', 'staged'); git('add', 'a'); write('a', 'working');
  const data = await work(), { job } = await capture(exec, data);
  assert.equal(job.manifest[0].group, 'Staged');
  await assert.rejects(verifyFixes(exec, data, approved(job), [0]), /different working version/);
  const both = approved(job);
  both.findings.push({ id: 1, file: 1, decision: 'accepted' });
  await assert.rejects(verifyFixes(exec, data, both, [0, 1]), /unstaged version/);
  const unstaged = approved(job); unstaged.findings[0].file = 1;
  await verifyFixes(exec, data, unstaged, [0]);
});

test('verification freezes only approved post-images and sees uncommitted corrections to a branch review', async t => {
  const { work, git, write, target, exec, cwd } = fixture(t);
  const home = mkdtempSync(join(tmpdir(), 'wd-verify-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'mods/git'), { recursive: true });
  const script = join(home, 'mods/git/verify_fixes.py');
  copyFileSync(new URL('../mods/herdr-watchdesk-git/verify_fixes.py', import.meta.url), script);
  exec.verifyFiles = async (repo, arg, action) => {
    const result = exec('python3', ['-I', '-B', script, typeof arg === 'string' ? arg : JSON.stringify(arg), action], repo);
    if (result.code !== 0) throw new Error('Verification unavailable');
    return action === 'compare' ? JSON.parse(result.stdout) : result.stdout.trim();
  };
  const data = await work();
  const review = approved((await capture(exec, data, { kind: 'branch', ref: 'refs/heads/trunk', id: target })).job);
  const refs = git('for-each-ref'), index = readFileSync(join(cwd, '.git/index'));
  const baseline = await verifyFixes(exec, data, review, [0], true);
  const job = requested(review, [0], { id: 'req', address: 't1', at: Date.now(), baseline });
  await assert.rejects(correctionDelta(exec, data, job), /No changes/);
  write('b', 'not approved'); write('a', 'corrected');
  const delta = await correctionDelta(exec, data, job);
  assert.deepEqual(delta.files.map(f => f.path), ['a']);
  assert.match(delta.files[0].diff, /-after\n\+corrected/);
  assert.ok(!JSON.stringify(delta).includes('not approved'));
  const inline = reportBlocks(delta.files[0], [{ anchor: 'after:1', title: 'new' }, { anchor: null, title: 'file' }]);
  assert.match(inline[0].text, /\+corrected/);
  assert.equal(inline[1].finding.title, 'new');
  assert.equal(inline.at(-1).finding.title, 'file');
  write('a', 'corrected');
  assert.equal((await correctionDelta(exec, data, job)).digest, delta.digest);
  await assert.rejects(correctionDelta(exec, data, job, 1), /after completion/);
  write('a', 'DB_PASSWORD=hunter2hunter2');
  await assert.rejects(correctionDelta(exec, data, job), /sensitive/);
  rmSync(join(cwd, 'a'));
  assert.match((await correctionDelta(exec, data, job)).files[0].diff, /deleted file mode/);
  await assert.rejects(correctionDelta(exec, data, job, Date.now()), /Change time unavailable/);
  assert.equal(git('for-each-ref'), refs);
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), index);
  await exec.verifyFiles(data.repo, baseline, 'discard');
  await assert.rejects(correctionDelta(exec, data, job), /unavailable/);
});

test('specific commit resolves abbreviations, handles roots, first-parent merges and rejects non-commits', async t => {
  const { git, work, root, tip, exec } = fixture(t);
  git('merge', '--no-ff', '-qm', 'merge', 'trunk');
  const data = await work();
  const review = hash => capture(exec, data, { kind: 'commit', hash });
  const first = await review(root.slice(0, 10));
  assert.equal(first.job.history.base, null);
  assert.match(first.files[0].diff, /\+before/);
  const merged = await review(data.head);
  assert.equal(merged.job.history.base, tip);
  assert.deepEqual(merged.files.map(f => f.path), ['upstream']);
  await assert.rejects(review('--all'), /commit ID/);
  await assert.rejects(review(git('rev-parse', 'HEAD:a')), /Not a commit/);
  git('switch', '--detach', '-q', tip);
  assert.equal(await current(exec, data, merged.job), false);
  await assert.rejects(pin(exec, await work(), { kind: 'branch', ref: 'refs/heads/trunk' }), /source branch/);
});

test('review path selection includes mixed versions, ignores unrelated files and invalidates missing selections', async t => {
  const { git, work, write, exec } = fixture(t);
  write('a', 'staged'); git('add', 'a'); write('a', 'work'); write('b', 'different');
  const { files, job } = await capture(exec, await work(), { kind: 'selected', paths: ['a'] });
  assert.deepEqual(files.map(f => f.group), ['Staged', 'Unstaged']);
  write('unrelated', 'unrelated');
  assert.ok(await current(exec, await work(), job));
  git('restore', '--source=HEAD', '--staged', '--worktree', 'a');
  assert.equal(await current(exec, await work(), job), false);
  await assert.rejects(capture(exec, await work(), { kind: 'selected', paths: ['a'] }), /changed/);
});

test('target preference uses exact refs, explicit fetch updates only the chosen remote tracking ref', async t => {
  const { git, work, root, target, tip, exec } = fixture(t);
  git('remote', 'add', 'origin', '.');
  git('update-ref', 'refs/remotes/origin/trunk', root);
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
  const data = await work();
  const { selected } = await targets(exec, data);
  assert.equal(selected.id, root);
  git('config', 'watchdesk.reviewTarget', 'refs/heads/trunk');
  assert.equal((await targets(exec, data)).selected.id, target);
  assert.equal((await targets(exec, data, selected.ref)).selected.id, root);
  assert.notEqual(targetKey(data), targetKey({ ...data, branch: 'other' }));
  await fetchTarget(exec, data, selected);
  assert.equal(git('rev-parse', selected.ref), target);
  assert.equal(git('rev-parse', 'HEAD'), tip);
  assert.equal(git('branch', '--show-current'), 'feature/review');
  assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/feature'), '');
  await assert.rejects(fetchTarget(exec, data, selected), /changed/);
  const fresh = (await targets(exec, data, selected.ref)).selected;
  git('branch', '-f', 'trunk', root);
  await assert.rejects(fetchTarget(exec, data, fresh), /rejected/);
  assert.equal(git('rev-parse', selected.ref), target);
});

test('sensitive rename cannot escape through split deletion/addition or path-only selection', async t => {
  const { git, work, write, exec } = fixture(t);
  write('.env', 'DB_HOST=internal'); git('add', '.env'); git('commit', '-qm', 'fixture');
  git('mv', '.env', 'settings.txt'); write('settings.txt', 'DB_HOST=private');
  write('a', 'safe edit'); git('add', 'a', 'settings.txt');
  write('settings.txt', 'DB_HOST=private\nextra');
  await assert.rejects(capture(exec, await work(), { kind: 'selected', paths: ['settings.txt'] }), /No reviewable/);
  git('commit', '-qm', 'renamed');
  const data = await work();
  const { files, job } = await capture(exec, data, { kind: 'commit', hash: data.head });
  assert.deepEqual(files.map(f => f.path), ['a']);
  assert.deepEqual(job.skipped.sort(), ['.env', 'settings.txt']);
});

test('shallow, unrelated and non-unique branch histories never silently choose a base', async t => {
  const { git, work, root, target, exec } = fixture(t);
  const data = await work(), choice = { kind: 'branch', ref: 'refs/heads/trunk', id: target };
  const fake = (flag, stdout) => (cmd, args, opts) => {
    assert.ok(args.includes('GIT_NO_LAZY_FETCH=1'));
    return args.includes(flag) ? { code: 0, stdout } : exec(cmd, args, opts);
  };
  await assert.rejects(pin(fake('--is-shallow-repository', 'true\n'), data, choice), /Shallow/);
  await assert.rejects(pin(fake('merge-base', `${target}\n${root}\n`), data, choice), /unique/);
  const orphan = git('commit-tree', git('rev-parse', 'HEAD^{tree}'), '-m', 'unrelated');
  git('branch', '-f', 'trunk', orphan);
  await assert.rejects(pin(exec, data, { ...choice, id: orphan }), /No merge base/);
});

test('staged sensitive rename followed by another unstaged move protects the untracked path', async t => {
  const { git, work, write, exec } = fixture(t);
  write('.env', 'DB_HOST=internal'); git('add', '.env'); git('commit', '-qm', 'fixture');
  git('mv', '.env', 'a.txt');
  const { repo } = await work();
  renameSync(join(repo.cwd, 'a.txt'), join(repo.cwd, 'b.txt'));
  await assert.rejects(capture(exec, await work(), { kind: 'selected', paths: ['b.txt'] }), /No reviewable/);
});

test('sensitive rename chain with intent-to-add protects the last destination even in reverse order', async t => {
  const { git, cwd, work, write, exec } = fixture(t);
  const lines = 'DB_HOST=internal\nLINE_2=public\nLINE_3=public';
  write('.env', lines); git('add', '.env'); git('commit', '-qm', 'fixture');
  git('mv', '.env', 'a.txt');
  renameSync(join(cwd, 'a.txt'), join(cwd, 'b.txt'));
  write('b.txt', lines + '\nADDITION=here'); git('add', '-N', 'b.txt');
  const data = await work();
  data.files.reverse();
  await assert.rejects(capture(exec, data, { kind: 'selected', paths: ['b.txt'] }), /No reviewable/);
});

test('real checkpoint helper supplies five context lines and net review revisions', async t => {
  const { work, write, exec } = fixture(t);
  const home = mkdtempSync(join(tmpdir(), 'wd-scope-app-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, 'mods/git'), { recursive: true });
  const helper = join(home, 'mods/git/checkpoint.py');
  copyFileSync(new URL('../mods/herdr-watchdesk-git/checkpoint.py', import.meta.url), helper);
  exec.checkpoint = (repo, action, branch, id = '', path = '', context = 0, code = '') => {
    const r = exec('python3', ['-I', '-B', helper, action, repo.space, branch, id, path, String(context), code], repo);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  const { repo, branch } = await work();
  write('a', 'omit\n1\n2\n3\n4\n5\noriginal');
  const id = exec.checkpoint(repo, 'save', branch);
  write('a', 'omit\n1\n2\n3\n4\n5\nchanged');
  const data = await snapshot(exec, { ...repo, checkpoint: { id, branch } });
  const { files, job } = await capture(exec, data);
  assert.match(files[0].diff, /-original\n\+changed/);
  // Git may repeat the previous function name in the hunk header.
  assert.match(files[0].diff, /@@ -2,6 \+2,6 @@/);
  assert.ok(await current(exec, data, job));
  write('a', 'later');
  assert.equal(await current(exec, data, job), false);
});

test('since review is scoped to its checkpoint and rechecks net file versions', async () => {
  const repo = { cwd: '/project', space: 's', checkpoint: { id: '1'.repeat(32), branch: 'topic' } };
  const before = 'a'.repeat(40); let after = 'b'.repeat(40);
  const exec = { checkpoint: async (_, action) => action === 'list'
    ? `:100644 100644 ${before} ${after} M\0file\0` + '1\t1\tfile\0'
    : `index ${before}..${after} 100644\n@@ -1 +1 @@\n-old\n+new\n` };
  const data = await snapshot(exec, repo);
  const { job } = await capture(exec, data);
  assert.equal(job.title, 'Since review');
  assert.notEqual(reviewKey(data), reviewKey({ ...data, repo: { ...repo, checkpoint: null } }));
  after = 'c'.repeat(40);
  assert.equal(await current(exec, data, job), false);
});

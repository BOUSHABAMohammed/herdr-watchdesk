import test from 'node:test';
import assert from 'node:assert/strict';
import { describeReviewer, preferenceKey, profile, standard, updateLibrary } from '../mods/herdr-watchdesk-git/presets.js';

test('runtime identity survives saving, legacy presets default to Pi, unknown runtimes fail closed', () => {
  const p = { ...standard, runtime: 'claude', name: 'Native' };
  assert.equal(describeReviewer(profile(p)), 'Claude Code · anthropic/claude-opus-5-6 · high');
  assert.deepEqual(updateLibrary([], p.name, p), [p]);
  assert.throws(() => updateLibrary([p], p.name, p, { ...p, runtime: 'pi' }), /changed/);
  assert.throws(() => profile({ ...p, runtime: 'shell' }), /runtime/);
});

test('Claude custom IDs are explicit and cannot bypass catalog checks in other runtimes', () => {
  const manual = { ...standard, name: 'Custom Claude', runtime: 'claude', custom: true, effort: 'default' };
  assert.deepEqual(profile(manual, []), manual);
  assert.match(describeReviewer(manual), /unverified/);
  assert.deepEqual(updateLibrary([], manual.name, manual), [manual]);
  for (const change of [{ runtime: 'codex' }, { runtime: 'pi' }, { effort: 'high' }, { model: 'anthropic/opus' },
    { model: 'anthropic/claude-../bad' }, { model: 'anthropic/--model' }, { custom: false }]) {
    assert.throws(() => profile({ ...manual, ...change }, []));
  }
  const { custom: ignored, ...listed } = manual;
  assert.deepEqual(profile(listed, [{ model: listed.model, levels: ['default'] }]), listed);
});

const custom = { name: 'Boundaries', model: 'cloud/@cf/team/reviewer~1', effort: 'low', instructions: 'Check cancellation.\nLook for stale state.' };
const catalog = [{ model: custom.model, levels: ['low', 'high'] }];

test('reviewer defaults and worktree preferences never follow tab, branch or display name', () => {
  assert.equal(describeReviewer(standard), 'Pi · anthropic/claude-opus-5-6 · high');
  const scope = { repo: { cwd: '/one', tab: 'a', space: '1' }, branch: 'first' };
  const key = preferenceKey(scope);
  assert.equal(preferenceKey({ repo: { ...scope.repo, tab: 'b', space: '2' }, branch: 'second' }), key);
  assert.notEqual(preferenceKey({ repo: { ...scope.repo, cwd: '/two' } }), key);
  assert.notEqual(preferenceKey({ repo: { ...scope.repo, on: 'remote' } }), key);
});

test('catalog matches exact model and effort, without provider fallback or silent clamping', () => {
  assert.deepEqual(profile(custom, catalog), custom);
  for (const model of ['cloud/@cf/team/reviewer', 'other/@cf/team/reviewer~1', 'cloud/--flag', 'cloud/id\n']) {
    assert.throws(() => profile({ ...custom, model }, catalog));
  }
  assert.throws(() => profile({ ...custom, effort: 'max' }, catalog), /available/);
  assert.throws(() => profile({ ...custom, name: '  ' }), /name/);
  assert.throws(() => profile({ ...custom, instructions: 'x'.repeat(2001) }), /2,000/);
  assert.throws(() => profile({ ...custom, instructions: 'hidden\u202e' }));
  assert.deepEqual(profile({ ...custom, extra: 'not sent' }), custom);
});

test('saved reviewer copies survive replacement and removal; stale edits cannot clobber another view', () => {
  const library = updateLibrary([], custom.name, custom);
  const pinned = profile(library[0]);
  const stored = Object.fromEntries(Object.entries(library[0]).reverse());
  const next = updateLibrary([stored], custom.name, { ...custom, effort: 'high' }, library[0]);
  assert.equal(pinned.effort, 'low');
  assert.equal(next[0].effort, 'high');
  assert.throws(() => updateLibrary(next, custom.name, null, library[0]), /changed/);
  assert.throws(() => updateLibrary(next, custom.name, custom), /changed/);
  assert.deepEqual(updateLibrary(next, custom.name, null, next[0]), []);
  assert.deepEqual(pinned, custom);
  assert.throws(() => updateLibrary([], standard.name, standard), /different name/);
  const full = Array.from({ length: 16 }, (_, i) => ({ ...custom, name: `review-${i}` }));
  assert.throws(() => updateLibrary(full, custom.name, custom), /16 maximum/);
});

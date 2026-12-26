import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { calls, div, pane, reset } from './focus-host.mjs';

register('./focus-host.mjs', import.meta.url);
const { default: Git } = await import('../mods/herdr-watchdesk-git/main.js');
const { Commit } = await import('../mods/herdr-watchdesk-git/commit.js');
const { centerSafe, location, selectionKey } = await import('../mods/herdr-watchdesk-git/context.js');
const { centerSafe: readerSafe } = await import('../mods/herdr-watchdesk-files/reader.js');
const nodes = el => typeof el === 'object' && el ? [el, ...el.childNodes.flatMap(nodes)] : [];

function fixture(count, respond) {
  const batches = [];
  reset({ layout: { id: 'changes' }, spaces: [{ id: 's', active: true, folder: '/fixture', tabs: [] }],
    exec: async (_, argv) => {
      const [action, , paths] = JSON.parse(argv.at(-1));
      assert.equal(action, 'selectMany');
      batches.push(paths);
      return { code: 0, stdout: JSON.stringify(paths.map(p => respond?.(p) ?? { token: 'a'.repeat(64) })) };
    } });
  const files = Array.from({ length: count }, (_, i) => ({ code: '?', group: 'Untracked', path: i ? `research/${i}.md` : 'README.md' }));
  files[1] = { path: 'research/1.md', code: 'R', from: 'old.md', group: 'Staged' };
  files.push({ path: 'research/1.md', code: 'M', group: 'Unstaged' });
  const data = { repo: location(), branch: 'main', head: 'abc', files, summary: { count, add: 1, del: 0 } };
  const scroll = { scroll_to_item(index) { this.item = index; } };
  const view = Object.assign(new Git(), { data, key: JSON.stringify(location()), jobs: { render: div }, points: {}, folded: new Set(), limit: 150, scroll });
  const commit = view.commit = new Commit(view, data);
  let pending, stops = 0;
  const cx = { stop_propagation() { stops++; }, notify() {}, spawn(fn) { pending = fn(cx); } };
  const tree = () => nodes(view.render(cx));
  const find = id => tree().find(el => el.elementId === id);
  const click = id => { find(id).click(null, cx); return pending; };
  return { view, commit, tree, click, find, batches, stops: () => stops };
}

test('only both verified close bindings allow a center preview; stock and conflicting shortcuts keep terminals visible', () => {
  const stock = [{ keys: 'cmd-w', action: 'tab.close', section: 'global' }, { keys: 'cmd-shift-w', action: 'pane.close', section: 'global' }];
  const tab = { keys: 'cmd-w', action: 'herdr-watchdesk.close-tab', section: 'layout:fixture' };
  const closePane = { keys: 'cmd-shift-w', action: 'herdr-watchdesk.close-pane', section: 'layout:fixture' };
  const cx = { focus_handle: () => ({ focus() {} }), notify() {} };
  for (const overrides of [[], [tab], [closePane], [tab, { ...closePane, section: 'layout:other' }],
    [tab, closePane, { ...stock[0], keys: 'ctrl-w' }], [tab, closePane, { ...stock[0], section: 'terminal' }], [tab, closePane, { ...stock[1], section: 'mod:herdr-watchdesk-git' }],
    [tab, closePane, { ...stock[1], section: 'mod:herdr-watchdesk-files' }]]) {
    const { view } = fixture(2);
    pane.bindings = [...stock, ...overrides];
    pane.shared = { layout: 'fixture' };
    assert.equal(centerSafe(), false);
    assert.equal(readerSafe(), false);
    view.open(view.data.files[0], cx);
    assert.equal(view.side.choice().file.path, 'README.md');
    assert.equal(pane.shared[selectionKey], undefined);
    view.side.expand();
    assert.equal(calls.length, 0);
    view.side.closePreview(cx);
    assert.equal(view.side, null);
  }
  const { view } = fixture(2);
  pane.shared = { layout: 'fixture' };
  pane.bindings = [...stock, tab, closePane, { ...stock[0], section: 'layout:other' },
    { ...stock[0], section: 'mod:other', action: 'overlay.close' }];
  view.open(view.data.files[0], cx);
  assert.equal(readerSafe(), true);
  assert.equal(pane.shared[selectionKey].file.path, 'README.md');
  assert.deepEqual(calls.at(-1), ['layout.select', { stack: 'review-stack', child: 'review-preview' }]);
});

test('removing a close binding retires a saved center preview and keeps its editor draft', async () => {
  const { default: Preview } = await import('../mods/herdr-watchdesk-git/preview.js');
  const { view } = fixture(3);
  pane.layout = { children: [{ id: 'review-stack', active: 'review-preview' }] };
  const selection = { ...view.data, file: view.data.files[0] };
  pane.shared = { layout: 'fixture', [selectionKey]: selection };
  const preview = Object.assign(new Preview(), { selection, version: 'old', expanded: new Set(), pending: new Map(),
    editor: { input: { value: () => 'still typing' } } });
  const pending = preview.pendingKey();
  assert.equal(preview.protectCenter(), false);
  assert.equal(pane.shared[pending].text, 'still typing');
  assert.equal(pane.shared[selectionKey], null);
  assert.deepEqual(calls.at(-1), ['layout.select', { stack: 'review-stack', child: 'main' }]);
});

test('Git totals distinguish unavailable counts, measured zeroes and partial coverage', () => {
  const { view, find, tree } = fixture(3);
  const totals = () => nodes(find('git-summary')).map(el => el.text).filter(s => /^[+−]\d/.test(s));
  assert.ok(tree().some(el => el.hint === 'Staged + Unstaged · old.md → research/1.md'));
  const [file, binary] = view.data.files;
  view.data.files = [file, binary];
  binary.stats = { binary: true };
  view.data.summary = { count: 2, add: 0, del: 0 };
  assert.deepEqual(totals(), []);
  assert.match(find('git-summary').hint, /No line counts/);
  assert.ok(tree().some(el => el.text === 'Binary'));
  assert.ok(tree().some(el => el.hint === 'Untracked · README.md'));
  assert.ok(tree().some(el => el.scrollTarget === 'git-rows' && el.scrollMode === 'always'));
  binary.stats = { add: 0, del: 0 };
  assert.deepEqual(totals(), ['+0', '−0']);
  assert.match(find('git-summary').hint, /excluded/);
  file.stats = { add: 3, del: 1 };
  view.data.summary = { count: 2, add: 3, del: 1 };
  assert.deepEqual(totals(), ['+3', '−1']);
  assert.doesNotMatch(find('git-summary').hint, /excluded/);
});

test('review tools scroll independently and confirmation starts with its own scroll position', () => {
  const { view, tree, find } = fixture(3);
  for (const id of ['review-tools', 'review-choose', 'review-confirm']) {
    if (id === 'review-choose') view.jobs.picker = {};
    if (id === 'review-confirm') view.jobs.prepared = {};
    assert.equal(find(id).scrollY, true);
    assert.ok(tree().some(el => el.scrollTarget === id && el.scrollMode === 'always'));
    assert.equal(find('git-rows').scrollY, true);
  }
});

test('Git distinguishes an empty tree, missing worktree, loading, failure and checkpoint error', () => {
  const { view, tree } = fixture(2);
  const text = () => tree().map(el => el.text).filter(Boolean).join(' ');
  view.data.files = []; view.data.summary.count = 0;
  assert.match(text(), /Working tree clean/);
  view.points.error = 'Missing checkpoint'; view.data.repo.checkpoint = { id: 'a' };
  view.points.render = () => div().child(view.points.error);
  assert.doesNotMatch(text(), /clean|No changes since review/);
  view.data = null; view.outside = true;
  assert.match(text(), /Not a Git worktree/);
  view.request = {};
  assert.match(text(), /Reading Git/);
  view.request = null; view.error = 'permission denied';
  assert.match(text(), /Git refresh failed permission denied/);
  assert.doesNotMatch(text(), /Not a Git worktree|clean/);
});

test('select all covers folded, mixed, renamed and paginated paths once, without auto-selecting later arrivals', async () => {
  const { view, commit, tree, click, find, batches, stops } = fixture(168);
  view.folded.add('research');
  commit.confirm = { target: { remote: 'x', ref: 'refs/heads/main' } };
  await click('bulk:research');
  assert.equal(stops(), 1);
  assert.equal(view.folded.has('research'), true);
  assert.equal(commit.selected.size, 167);
  assert.deepEqual(batches.map(b => b.length), [167]);
  assert.deepEqual(commit.selected.get('research/1.md').paths, ['old.md', 'research/1.md']);
  assert.equal(commit.confirm, null);
  assert.equal(find('bulk:').text, '◩');
  assert.ok(tree().some(el => el.text === '167 selected · 167 not shown · main'));
  await click('bulk:');
  assert.deepEqual(batches.at(-1), [['README.md']]);
  assert.equal(find('bulk:').text, '☑');
  await click('bulk:');
  assert.equal(commit.selected.size, 0);
  assert.equal(batches.length, 2);
  await click('bulk:');
  view.data.files.push({ path: 'new', group: 'Untracked', code: '?' });
  assert.equal(find('bulk:').text, '◩');
  assert.equal(commit.selected.has('new'), false);
  await click('clear-commit-selection');
  assert.equal(commit.selected.size, 0);
});

test('folder controls cover all paths, preserve checked files and do not make Git requests', async () => {
  const { view, click, find, tree, batches, commit } = fixture(168);
  view.data.files.push({ path: 'research/deep/x', group: 'Untracked', code: '?' });
  assert.equal(find('fold-all').accessible, 'Fold all folders');
  assert.equal(find('unfold-all').accessible, 'Unfold all folders');
  assert.equal(Object.hasOwn(find('unfold-all'), 'click'), false);
  assert.ok(find('more'));
  await click('bulk:');
  const selected = [...commit.selected];
  const calls = batches.length;
  await click('fold-all');
  assert.equal(view.scroll.item, 0);
  assert.deepEqual([...view.folded], ['research', 'research/deep']);
  assert.equal(Object.hasOwn(find('fold-all'), 'click'), false);
  assert.equal(find('check:README.md').text, '☑');
  assert.equal(find('check:research/1.md'), undefined);
  assert.equal(find('bulk:research/deep').text, '☑');
  assert.ok(tree().some(el => el.text === '169 selected · 168 not shown · main'));
  await click('research/deep');
  assert.ok(find('fold-all').click && find('unfold-all').click);
  assert.equal(find('check:research/deep/x').text, '☑');
  await click('unfold-all');
  assert.equal(view.folded.size, 0);
  assert.equal(find('check:research/1.md').text, '☑');
  assert.ok(find('more'));
  assert.deepEqual([...commit.selected], selected);
  assert.equal(batches.length, calls);
});

test('folding bounds even an all-heading page, keeps new folders open and works without commit controls', async () => {
  const { view, click, find } = fixture(2);
  view.commit = null;
  view.data.files = view.data.files.slice(0, 1);
  assert.equal(find('fold-all'), undefined);
  assert.equal(find('unfold-all'), undefined);
  const file = path => ({ path, group: 'Untracked', code: '?' });
  view.data.files = Array.from({ length: 400 }, (_, i) => file(`dir${String(i).padStart(3, '0')}/a`));
  await click('fold-all');
  assert.equal(view.folded.size, 400);
  assert.ok(find('dir149'));
  assert.equal(find('dir150'), undefined);
  await click('more');
  assert.ok(find('dir150'));
  view.data.files.push(file('another/added'));
  assert.ok(find(JSON.stringify(['Untracked', 'another/added'])));
  assert.ok(find('fold-all').click && find('unfold-all').click);
  await click('unfold-all');
  assert.equal(view.limit, 300);
  assert.ok(find(JSON.stringify(['Untracked', 'dir150/a'])));
});

test('a second click cancels a pending batch; a late read cannot replace or unlock a newer selection', async () => {
  const { commit, click, find, tree } = fixture(310);
  const calls = [];
  pane.exec = (_, argv) => new Promise((resolve, reject) => {
    const [, , paths] = JSON.parse(argv.at(-1));
    calls.push({ paths, reject, finish: () => resolve({ code: 0, stdout: JSON.stringify(paths.map(() => ({ token: 'b'.repeat(64) }))) }) });
  });
  commit.selected.set('README.md', { paths: ['README.md'], token: 'a'.repeat(64) });
  const first = click('bulk:research');
  assert.match(find('bulk:research').hint, /Cancel selection/);
  assert.equal(calls[0].paths.length, 300);
  click('bulk:research');
  assert.equal(commit.busy, null);
  assert.deepEqual([...commit.selected.keys()], ['README.md']);
  const second = click('bulk:');
  assert.equal(calls.length, 1);
  assert.ok(tree().some(el => el.text === 'Waiting for previous check…'));
  calls[0].reject(new Error('old failure')); await first;
  assert.equal(commit.notice, null);
  assert.equal(calls.length, 2);
  assert.equal(commit.busy.id, '');
  assert.equal(commit.selected.size, 1);
  click('clear-commit-selection');
  assert.equal(commit.busy, null);
  assert.equal(commit.selected.size, 0);
  calls[1].finish(); await second;
  assert.equal(commit.selected.size, 0);
  assert.equal(calls.length, 2);
});

test('large selections publish once and deselect locally without another Git request', async () => {
  const { commit, click, find, batches } = fixture(305);
  const pending = click('bulk:');
  assert.equal(find('bulk:').text, '…');
  assert.equal(commit.selected.size, 0);
  assert.ok(find('clear-commit-selection').click);
  await pending;
  assert.equal(commit.selected.size, 305);
  await click('bulk:');
  assert.equal(commit.selected.size, 0);
  assert.deepEqual(batches.map(b => b.length), [300, 5]);
});

test('missing upstream leaves local commits enabled and blocks even direct push submission', async () => {
  const { commit, click, find, tree, batches } = fixture(2);
  await click('bulk:');
  commit.input.set_value('local only');
  assert.ok(tree().some(el => typeof el.text === 'string' && el.text.includes('No upstream')));
  assert.equal(Object.hasOwn(find('Commit and Push'), 'click'), false);
  assert.equal(Object.hasOwn(find('Commit'), 'click'), true);
  commit.submit(true, { spawn: assert.fail });
  assert.equal(batches.length, 1);
});

test('a confirmed pre-write rejection keeps the selection and does not claim an unknown outcome', async () => {
  const { view, commit, click } = fixture(2);
  await click('bulk:');
  view.sync = () => {};
  commit.input.set_value('local');
  pane.exec = async () => ({ code: 1, stdout: 'watchdesk:before-write\n', stderr: 'Selected files changed.' });
  await click('Commit');
  assert.match(commit.notice, /Selected files changed/);
  assert.ok(!commit.uncertain);
  assert.equal(commit.selected.size, 2);
});

test('a known local commit only proceeds to push with positive tree verification', async () => {
  for (const verified of [false, true]) {
    const { view, commit, click, find } = fixture(2);
    await click('bulk:');
    view.data.upstream = 'origin/main';
    view.sync = () => {};
    commit.input.set_value('example');
    const actions = [], head = 'b'.repeat(40);
    pane.exec = async (_, argv) => {
      const [action] = JSON.parse(argv.at(-1));
      actions.push(action);
      const result = action === 'destination' ? { remote: 'origin', ref: 'refs/heads/main', urlId: 'a'.repeat(64) }
        : action === 'commit' ? { head, verified } : 'Pushed';
      return { code: 0, stdout: JSON.stringify(result) };
    };
    await click('Commit and Push');
    await click('Confirm commit & push');
    assert.deepEqual(actions, verified ? ['destination', 'commit', 'push'] : ['destination', 'commit']);
    assert.equal(commit.scope.head, head);
    assert.equal(commit.input.value(), '');
    assert.equal(commit.selected.size, 0);
    assert.ok(!commit.uncertain);
    if (!verified) {
      assert.match(commit.pushHold, /Committed .* locally.*Not pushed/);
      const reloaded = new Commit(view, { ...view.data, head });
      assert.equal(reloaded.pushHold, commit.pushHold);
      const stale = commit.pushHold;
      pane.shared[commit.holdKey] = 'c'.repeat(40);
      commit.acknowledgeHold(stale, { notify() {} });
      assert.match(commit.pushHold, /cccccccc/);
      view.data.head = head;
      commit.input.set_value('next');
      commit.selected.set('another', {});
      commit.submit(true, { spawn: assert.fail });
      assert.equal(Object.hasOwn(find('Commit and Push'), 'click'), false);
      await click('I reviewed the commit');
      assert.equal(Object.hasOwn(find('Commit and Push'), 'click'), true);
    }
  }
});

test('lost or malformed commit receipts block retries and never start a push', async () => {
  for (const result of [new Error('host timeout'), { code: -1, stdout: '', stderr: 'stopped' },
    { code: 0, stdout: 'null' }, { code: 0, stdout: JSON.stringify('b'.repeat(40)) },
    { code: 0, stdout: JSON.stringify({ head: 'b'.repeat(40), verified: 'false' }) }, { code: 0, stdout: 'truncated' }]) {
    const { view, commit, click, find } = fixture(2);
    await click('bulk:');
    view.data.upstream = 'origin/main';
    view.sync = () => {};
    commit.input.set_value('example');
    const actions = [];
    pane.exec = async (_, argv) => {
      const [action] = JSON.parse(argv.at(-1));
      actions.push(action);
      if (action === 'destination') return { code: 0, stdout: JSON.stringify({ remote: 'origin', ref: 'refs/heads/main', urlId: 'a'.repeat(64) }) };
      if (result instanceof Error) throw result;
      return result;
    };
    await click('Commit and Push');
    await click('Confirm commit & push');
    assert.deepEqual(actions, ['destination', 'commit']);
    assert.match(commit.uncertain, /outcome unknown/);
    assert.equal(commit.input.value(), 'example');
    assert.equal(commit.selected.size, 0);
    commit.selected.set('a', {});
    commit.submit(false, { spawn: assert.fail });
    assert.equal(Object.hasOwn(find('Commit'), 'click'), false);
    await click('I checked Git');
    assert.equal(Object.hasOwn(find('Commit'), 'click'), true);
  }
});

test('bulk failures stay unchecked and late results cannot cross HEAD changes', async () => {
  const { view, commit, click, batches } = fixture(68, p => p[0] === 'README.md' ? { error: 'invalid path' } : null);
  await click('bulk:');
  assert.equal(batches.length, 1);
  assert.equal(commit.selected.size, 67);
  assert.match(commit.notice, /1 skipped.*README.md/);
  assert.equal(commit.selected.has('README.md'), false);
  await click('bulk:research');
  const pending = click('bulk:');
  view.data.head = 'different';
  await pending;
  assert.equal(commit.selected.size, 0);
  assert.equal(commit.busy, null);
});

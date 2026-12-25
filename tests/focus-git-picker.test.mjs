import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { div, reset } from './focus-host.mjs';

register('./focus-host.mjs', import.meta.url);
const { ScopePicker } = await import('../mods/herdr-watchdesk-git/scopes.js');
const { default: ReviewDialog } = await import('../mods/herdr-watchdesk-git/dialog.js');
const { bucket } = await import('../mods/herdr-watchdesk-git/comments.js');
const scope = { repo: { cwd: '/fixture', space: 's' }, branch: 'test' };
const nodes = el => typeof el === 'object' && el ? [el, ...el.childNodes.flatMap(nodes)] : [];

function scrollArea(tree, id) {
  const all = nodes(tree);
  const area = all.find(el => el.elementId === id);
  assert.equal(area.scrollY, true);
  assert.ok(area.maxHeight > 0);
  assert.equal(all.find(el => el.scrollTarget === id).scrollMode, 'always');
  return area;
}

test('diff navigation uses Home and End only outside editors and without command modifiers', async () => {
  const { default: Preview } = await import('../mods/herdr-watchdesk-git/preview.js');
  reset({});
  const moves = [];
  const view = Object.assign(new Preview(), { rows: [{ kind: 'note', text: 'sample' }], split: false,
    model: { lastNumber: 1 }, draftKey: '[[],[]]', jobStamp: undefined, selection: { ...scope, file: { path: 'a.js' } },
    scroll: { scroll_to_item: n => moves.push(n), scroll_to_bottom: () => moves.push('end') } });
  const cx = { stop_propagation() {}, notify() {} };
  const root = view.render(cx);
  root.keydown({ key: 'home' }, cx);
  root.keydown({ key: 'end' }, cx);
  root.keydown({ key: 'end', modifiers: { control: true } }, cx);
  root.keydown({ key: 'n', modifiers: { platform: true } }, cx);
  view.editor = {};
  root.keydown({ key: 'home' }, cx);
  assert.deepEqual(moves, [0, 'end']);
  view.cancel = () => moves.push('cancel');
  root.keydown({ key: 'escape', modifiers: { alt: true } }, cx);
  assert.equal(moves.at(-1), 'cancel');
});

for (const dialog of [false, true]) test(`${dialog ? 'expanded' : 'normal'} inline editor separates field, card and code on a flat theme`, async () => {
  const { diffList } = await import('../mods/herdr-watchdesk-git/render.js');
  reset({});
  const t = { background: '#17191d', surface: '#17191d', raised: '#2a2d31', accent: '#9bb8df' };
  const view = { dialog, width: dialog ? 1460 : 948, split: true, model: { lastNumber: 87 }, rows: [],
    scroll: { offset: () => ({ y: 0 }) }, range: { side: 'before', start: 84, end: 87, kind: 'line' },
    editor: { at: 0, input: { value: () => '' } } };
  const tree = nodes(diffList(view, t));
  const card = tree.find(el => el.childNodes.some(child => child.text === 'Old lines 84–87 · Local draft'));
  assert.ok(card);
  assert.notEqual(card.fillColor, t.background, 'draft card blends into code');
  assert.equal(card.childNodes[1].borderWidth, 1, 'missing field outline');
  assert.notEqual(card.childNodes[1].fillColor, card.fillColor);
  assert.equal(card.childNodes[1].borderColor, t.accent);
});

test('side diff starts unified without changing the shared center and expanded preference', async () => {
  const { default: Preview } = await import('../mods/herdr-watchdesk-git/preview.js');
  reset({ shared: { 'watchdesk.git.split': true } });
  const side = Object.assign(new Preview(), { back() {}, split: false });
  const center = new Preview(), expanded = Object.assign(new Preview(), { dialog: true });
  assert.equal(side.preferredSplit(), false);
  assert.equal(center.preferredSplit(), true);
  side.toggleMode({ notify() {} });
  assert.equal(side.preferredSplit(), true);
  side.split = true;
  side.toggleMode({ notify() {} });
  assert.equal(expanded.preferredSplit(), true);
  expanded.split = true;
  expanded.toggleMode({ notify() {} });
  assert.equal(center.preferredSplit(), false);
});

test('expanded diff docks real finding buttons, preserves decisions locally and rejects stale clicks', async () => {
  const { default: Preview } = await import('../mods/herdr-watchdesk-git/preview.js');
  const { findingControls } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const { reviewKey } = await import('../mods/herdr-watchdesk-git/independent.js');
  const job = { state: 'complete', token: 'b'.repeat(32), findings: [0, 1].map(id => ({ id, file: 0, title: `Issue ${id}`, severity: 'high' })) };
  const key = reviewKey(scope), shared = { [key]: job };
  reset({ shared });
  const view = Object.assign(new Preview(), { selection: scope, dialog: true, reviewToken: job.token,
    rows: job.findings.map(finding => ({ finding })), scroll: { scroll_to_item() {} } });
  const cx = { notify() {}, stop_propagation() {} };
  view.inspect(job.findings[0], cx);
  const control = label => nodes(findingControls(view, {})).find(el => el.text === label);
  const accept = control('Accept');
  assert.equal(accept.borderWidth, 1);
  assert.match(accept.childNodes[0].asset, /icons\/check.svg$/);
  assert.equal(Object.hasOwn(accept, 'keydown'), false, 'native activation must not have a second keyboard handler');
  accept.click({ click_count: 1 }, cx);
  assert.equal(shared[key].findings[0].decision, 'accepted');
  assert.equal(shared[key].attempt, undefined);
  assert.equal(control('Undo acceptance').elementId, accept.elementId);
  assert.equal(control('✕').elementId, 'hide-finding');
  control('Next undecided').click({}, cx);
  assert.equal(view.inspected.id, 1);
  const stale = control('Accept');
  shared[key].outdated = true;
  stale.click({}, cx);
  assert.equal(shared[key].findings[1].decision, undefined);
  assert.equal(control('Accept'), undefined);
});

test('finding navigation isolates the scroll position of each detail body', async () => {
  const { findingView } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const job = { token: 'token', state: 'complete', manifest: [{ path: 'x.js', group: 'Unstaged' }],
    findings: [0, 1].map(id => ({ id, file: 0, title: 'Issue', severity: 'high', detail: 'long '.repeat(200) })) };
  reset({ shared: { review: job } });
  const body = id => nodes(findingView({ finding: { key: 'review', token: job.token, id } }, {}))
    .find(el => String(el.elementId).startsWith('finding-body')).elementId;
  assert.notEqual(body(0), body(1));
});

test('decision navigation skips requests and stops for stale or uncertain reviews', async () => {
  const { undecided } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const job = { state: 'complete', findings: [{ id: 0, request: {} }, { id: 1, decision: 'accepted' }, { id: 2 }] };
  assert.deepEqual(undecided(job), [{ id: 2 }]);
  for (const key of ['outdated', 'attempt', 'verification']) assert.deepEqual(undecided({ ...job, [key]: true }), []);
});

test('review onboarding explains consent, clean worktrees and empty branch searches', async () => {
  const { Jobs } = await import('../mods/herdr-watchdesk-git/jobs.js');
  reset({});
  const data = { ...scope, files: [], head: 'abc', summary: { count: 0 } };
  const jobs = new Jobs(); jobs.reset();
  const picker = jobs.picker = new ScopePicker(data);
  const labels = () => nodes(jobs.render({ data, jobs, points: {} }, {})).map(el => el.text).filter(Boolean).join(' ');
  assert.match(labels(), /Read-only review/);
  assert.match(labels(), /Choose Branch or Commit/);
  picker.mode = 'selected';
  assert.match(labels(), /No changed files/);
  picker.mode = 'branch'; picker.branches = { refs: [] }; picker.search.set_value('missing');
  assert.match(labels(), /No matching branches/);
  assert.doesNotMatch(labels(), /Check scope/);
});

test('selected files retain the scroll target and reach the last path after More files', () => {
  reset({});
  const files = Array.from({ length: 75 }, (_, i) => ({ path: `src/${i}.js` }));
  const picker = new ScopePicker(scope);
  picker.mode = 'selected';
  const render = () => picker.render({ data: { ...scope, files }, jobs: {} }, {},
    (title, fn) => div().child(title).on_click(() => fn({ notify() {} })));
  const more = scrollArea(render(), 'review-paths').childNodes.at(-1);
  assert.equal(more.text, 'More files');
  more.click();
  scrollArea(render(), 'review-paths').childNodes.at(-1).click(null, { notify() {} });
  assert.deepEqual(picker.choice().paths, ['src/74.js']);
});

test('outdated reviews stay readable mid-triage but otherwise live under Git details', async () => {
  const { Jobs } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const { reviewKey } = await import('../mods/herdr-watchdesk-git/independent.js');
  const job = { token: 'a'.repeat(32), state: 'complete', title: 'Commit abc1234', history: { title: 'Commit abc1234' },
    reviewer: { runtime: 'pi', model: 'example/model', effort: 'high' }, manifest: [{ path: 'index.js' }], skipped: [],
    findings: [{ id: 0, file: 0, severity: 'high', title: 'Review me' }] };
  reset({ shared: { [reviewKey(scope)]: job } });
  const jobs = new Jobs(); jobs.reset();
  const view = { data: scope, details: false };
  const tree = () => nodes(jobs.render(view, {}));
  const toggle = () => tree().find(e => e.elementId === 'last-review').click(null, { notify() {} });
  const labels = () => tree().map(e => e.text).filter(s => typeof s === 'string');
  const before = JSON.stringify(job);
  assert.match(tree().find(el => el.text === 'AI review…').hint, /claude-opus-5-6/);
  assert.deepEqual(labels(), ['AI review…', '› 1 finding']);
  toggle();
  assert.ok(labels().includes('Browse comparison'));
  assert.ok(labels().includes('Next undecided'));
  assert.ok(labels().includes('1 open · 0 accepted · 0 dismissed'));
  assert.ok(labels().includes(job.title));
  assert.ok(labels().some(s => s.includes('Review me')));
  assert.equal(JSON.stringify(job), before);
  job.outdated = true;
  assert.ok(labels().includes('⌄ Last review · Outdated'));
  assert.ok(labels().includes('Source or target changed. Start a new review.'));
  assert.ok(labels().includes(job.title));
  assert.ok(!labels().some(s => ['Browse comparison', 'Diff', 'Next undecided'].includes(s)));
  toggle();
  assert.deepEqual(labels(), ['AI review…']);
  view.details = true;
  assert.ok(labels().includes('1 finding · 1 undecided'));
  toggle();
  assert.ok(labels().includes(job.title));
  job.token = 'b'.repeat(32);
  assert.ok(!labels().includes(job.title));
  job.findings[0].decision = 'accepted';
  assert.ok(labels().includes('1 finding · 1 accepted but unsent'));
  view.details = false;
  assert.deepEqual(labels(), ['AI review…']);
  job.outdated = false;
  assert.ok(labels().includes('Preview fixes… · 1'));
  job.findings[0].request = {};
  assert.deepEqual(labels(), ['AI review…', '› 1 finding']);
  job.outdated = true;
  assert.deepEqual(labels(), ['AI review…']);
  view.details = true;
  assert.ok(labels().includes('1 finding · 1 fix requested'));
  view.details = false;
  job.attempt = { address: 't1' };
  assert.ok(labels().includes('Check delivery'));
  delete job.attempt;
  job.verification = { state: 'waiting' };
  assert.ok(labels().includes('Waiting for the requested Pi run…'));
  delete job.verification;
  job.findings = [];
  job.outdated = false;
  assert.deepEqual(labels(), ['AI review…', '› 0 findings']);
  job.skipped = ['.env'];
  assert.deepEqual(labels(), ['AI review…', '› Partial · 0']);
  job.outdated = true;
  assert.deepEqual(labels(), ['AI review…']);
  job.state = 'running';
  assert.ok(labels().includes('Cancel'));
  job.state = 'failed'; job.error = 'No verdict';
  assert.ok(labels().includes('No verdict'));
});

test('replacing an outdated review warns only about outstanding decisions', async () => {
  const { Jobs } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const { reviewKey } = await import('../mods/herdr-watchdesk-git/independent.js');
  const job = { state: 'complete', outdated: true, findings: [{}, { decision: 'accepted' },
    { decision: 'accepted', request: {} }, { decision: 'dismissed' }] };
  reset({ shared: { [reviewKey(scope)]: job } });
  const jobs = new Jobs();
  jobs.prepared = { files: [], job: { title: 'Working changes', selected: true, skipped: [] },
    reviewer: { runtime: 'pi', model: 'example/model', effort: 'high' } };
  const warning = () => nodes(jobs.render({ data: scope }, {})).find(el => String(el.text).startsWith('Replaces '))?.text;
  assert.equal(warning(), 'Replaces last review: 1 undecided, 1 accepted but unsent.');
  job.findings.splice(0, 2);
  assert.equal(warning(), undefined);
  job.outdated = false;
  assert.equal(warning(), 'Replaces the current findings and decisions.');
});

test('Check scope keeps a visible scroll thumb through the last included and excluded files', async () => {
  reset({});
  const { Jobs } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const jobs = new Jobs(), title = 'Commit 123456789abc · first parent';
  const files = Array.from({ length: 5 }, (_, i) => ({ group: title, path: `mods/git/source-${i}.js`, diff: '+ value' }));
  jobs.prepared = { files, job: { title, history: { tip: '123456789abc' }, skipped: ['.env'] },
    reviewer: { runtime: 'pi', model: 'example/model', effort: 'high' } };
  const tree = jobs.render({ data: { ...scope, summary: { count: 0 } } }, {});
  const list = scrollArea(tree, 'scope-list');
  assert.equal(list.childNodes.length, 6);
  assert.equal(list.childNodes[4].hint, 'mods/git/source-4.js');
  assert.equal(list.childNodes[5].hint, 'Excluded · .env');
  assert.ok(nodes(list).some(e => e.text === 'source-4.js'));
  assert.ok(nodes(list).some(e => e.text === '.env'));
  assert.equal(nodes(tree).filter(e => e.text === title).length, 1);
  assert.ok(nodes(tree).some(e => e.text === 'Start review · 5 diffs'));
});

test('report budget reserves UTF-8 bytes for the full sidebar metadata', async () => {
  const { reportBudget } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const job = { manifest: [{ path: 'répertoire/🎉.js' }] };
  const reviewer = { model: 'example' }, origin = { tab: 't' };
  assert.equal(reportBudget(job, reviewer, origin), 768 * 1024 - Buffer.byteLength(JSON.stringify({ ...job, reviewer, origin })));
});

test('101-file confirmation pages paths and previews without narrowing the review', async () => {
  reset({});
  const { Jobs } = await import('../mods/herdr-watchdesk-git/jobs.js');
  const { reviewBatches } = await import('../mods/herdr-watchdesk-git/independent.js');
  const jobs = new Jobs(), cx = { notify() {}, stop_propagation() {} };
  const data = { ...scope, summary: { count: 0 } };
  jobs.picker = new ScopePicker(data);
  jobs.picker.mode = 'branch';
  const history = { title: 'Branch', tip: 'abcdef' };
  const files = Array.from({ length: 101 }, (_, i) => ({ path: `src/${i}`, group: history.title, diff: '+'.repeat(24000) }));
  const requests = reviewBatches(files);
  assert.equal(requests.length, 26);
  jobs.prepared = { files, requests, scope: { history, paths: files.map(f => f.path) },
    job: { title: history.title, history, skipped: ['.env'], batchCount: requests.length },
    reviewer: { runtime: 'pi', model: 'example/model', effort: 'high' } };
  const render = () => jobs.render({ data, jobs }, {});
  const click = text => nodes(render()).find(el => el.text === text).click(null, cx);
  assert.equal(scrollArea(render(), 'scope-list').childNodes.length, 100);
  click('Next page');
  assert.equal(scrollArea(render(), 'scope-list').childNodes.length, 2);
  click('Next batch');
  assert.ok(nodes(render()).some(el => el.text === 'Preview batch 2'));
  assert.ok(nodes(render()).some(el => el.text === 'Start review · 101 diffs'));
  click('Choose files…');
  assert.equal(jobs.picker.choice().subset.paths.length, 101);
});

test('oversized branch file picker scrolls, filters, and only checks explicit selections', () => {
  reset({});
  const picker = new ScopePicker(scope), cx = { notify() {} };
  picker.mode = 'branch';
  picker.target = { ref: 'refs/remotes/origin/main', id: 'a'.repeat(40) };
  const history = { title: 'Against origin/main', target: picker.target.id };
  const paths = Array.from({ length: 76 }, (_, i) => `src/feature-${i}.js`);
  picker.narrow({ history, paths }, picker.choice());
  const render = () => picker.render({ data: scope, jobs: {} }, {}, (label, fn) => div().child(label).on_click(() => fn(cx)));
  const button = name => nodes(render()).find(el => el.text === name);
  assert.equal(picker.choice().subset.paths.length, 76);
  button('Clear').click();
  button('Select all').click();
  assert.deepEqual(picker.choice().subset.paths, paths);
  picker.filter.set_value('feature-2'); picker.filter.fire('change', cx);
  button('Deselect matches').click();
  assert.equal(picker.choice().subset.paths.length, 65);
  picker.filter.set_value(''); picker.filter.fire('change', cx);
  button('Clear').click();
  assert.equal(button('Check scope'), undefined);
  button('More files').click();
  scrollArea(render(), 'history-paths').childNodes.at(-1).click(null, cx);
  picker.filter.set_value('feature-20.'); picker.filter.fire('change', cx);
  button('Select matches').click();
  assert.ok(button('Check scope'));
  assert.deepEqual(picker.choice(), { kind: 'branch', ...picker.target, subset: { history, paths: [paths[75], paths[20]] } });
  button('Clear').click();
  assert.equal(button('Check scope'), undefined);
  button('Back').click();
  assert.equal(picker.choice().subset, undefined);
});

test('close and refresh icons have accessible labels and disabled actions cannot fire', async () => {
  const { button, closeButton, iconButton } = await import('../mods/herdr-watchdesk-git/ui.js');
  let count = 0;
  const close = closeButton(() => count++, {});
  assert.equal(close.text, '✕');
  assert.equal(close.hint, 'Close (Esc)');
  assert.equal(close.accessible, close.hint);
  close.click();
  assert.equal(count, 1);
  assert.equal(iconButton('refresh', '↻', () => {}, {}, 'Refresh Git').accessible, 'Refresh Git');
  assert.equal(Object.hasOwn(button('commit', 'Commit', () => count++, {}, { enabled: false }), 'click'), false);
});

test('Commit opens a scrollable list, filters messages, pins the clicked ID and detects HEAD changes', async () => {
  const ids = Array.from({ length: 14 }, (_, i) => i.toString(16).padStart(40, 'a'));
  const data = { ...scope, head: ids[0], files: [] };
  reset({ exec: () => ({ code: 0, stdout: ids.map((id, i) => [id, '2026-02-01', 'Dev', `Change ${i}`, ''].join('\0')).join('') }) });
  const picker = new ScopePicker(data);
  let loading;
  const cx = { notify() {}, spawn(fn) { loading = fn(cx); } };
  const render = () => picker.render({ data, jobs: {} }, {}, (label, fn) => div().child(label).on_click(() => fn(cx)));
  const button = name => nodes(render()).find(el => el.text === name);
  button('Commit').click(null, cx);
  await loading;
  assert.equal(scrollArea(render(), 'review-commits').childNodes.length, 14);
  assert.equal(button('Check scope'), undefined);
  picker.hash.set_value('change 13'); picker.hash.fire('change', cx);
  const list = scrollArea(render(), 'review-commits');
  assert.equal(list.childNodes.length, 1);
  list.childNodes[0].click(null, cx);
  assert.deepEqual(picker.choice(), { kind: 'commit', hash: ids.at(-1) });
  assert.ok(button('Check scope'));
  picker.hash.set_value('1234567'); picker.hash.fire('change', cx);
  assert.equal(button('Check scope'), undefined);
  button('Use ID 1234567').click();
  assert.equal(picker.choice().hash, '1234567');
  data.head = 'f'.repeat(40);
  assert.equal(button('Check scope'), undefined);
  assert.ok(button('Reload commits'));
});

test('recipient choices have a persistent scrollbar and expanded instructions have a visible border', () => {
  const state = { drafts: [{ id: '1', file: { path: 'a.js' }, anchor: { kind: 'file' }, text: 'Why?' }] };
  reset({ shared: { [bucket(scope)]: state } });
  const choices = Array.from({ length: 12 }, (_, i) => ({ address: `t${i}`, label: `Task ${i}` }));
  const dialog = Object.assign(new ReviewDialog(), { scope, state, more: true, route: { choices },
    resolve() {}, checked: { stale: [] }, input: { value: () => '' } });
  const tree = dialog.summary({ muted: '#aaa' }, {});
  assert.equal(scrollArea(tree, 'task-choices').childNodes.length, choices.length);
  assert.ok(nodes(tree).some(el => el.borderWidth === 1 && el.borderColor === '#aaa'));
});

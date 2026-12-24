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

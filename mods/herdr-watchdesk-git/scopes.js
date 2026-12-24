import { div } from 'gpui-kit';
import { Input, InputState, h_flex, v_flex } from 'gpui-base';
import { shared } from 'herdr';
import { exec, label } from './context.js';
import { fetchTarget, nameOf, targetKey, targets } from './comparisons.js';
import { reviewKey } from './independent.js';

const row = () => h_flex().items_center().flex_wrap().gap(4);
const note = text => div().whitespace_normal().child(text);
const input = state => Input.new(state).w_full().h(30).px(6).rounded(5);
const list = id => v_flex().id(id).max_h(140).overflow_y_scrollbar().gap(2);

export class ScopePicker {
  constructor(data) {
    this.key = reviewKey(data);
    this.mode = data.repo.checkpoint ? 'since' : 'work';
    this.paths = new Set();
    this.search = InputState.new({ placeholder: 'Search branches' });
    this.hash = InputState.new({ placeholder: 'Commit ID' });
    this.search.on('change', (_, cx) => { this.limit = 60; cx.notify(); });
    this.hash.on('change', (_, cx) => cx.notify());
    this.limit = 60;
  }

  load(data, cx, fetch = null) {
    if (this.loading) return;
    const ref = this.target?.ref ?? shared(targetKey(data));
    this.loading = true;
    this.error = this.target = this.branches = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (fetch) await fetchTarget(exec, data, fetch);
        this.branches = await targets(exec, data, ref);
        this.target = this.branches.selected;
      } catch (error) { this.error = String(error); }
      finally { this.loading = false; cx.notify(); }
    });
  }

  choice() {
    if (this.mode === 'branch') return { kind: 'branch', ...this.target };
    if (this.mode === 'commit') return { kind: 'commit', hash: this.hash.value().trim() };
    if (this.mode === 'selected') return { kind: 'selected', paths: [...this.paths] };
    return { kind: this.mode };
  }

  render(view, t, action) {
    const { data, jobs, points } = view;
    const box = v_flex().gap(5), mode = this.mode;
    const change = kind => cx => {
      jobs.error = null;
      this.mode = kind;
      if (kind === 'branch' && !this.branches) this.load(data, cx);
      cx.notify();
    };
    const toggle = cx => { jobs.reset(); points.change(view, 'toggle', cx); };
    const option = (id, name, checked, fn) => div().id(id).flex_none().px(4).py(4).rounded(4).cursor_pointer()
      .tooltip(name).hover(s => s.bg(t.hover)).on_click((_, cx) => fn(cx))
      .child(div().truncate().text_color(checked ? t.accent : t.foreground).child(`${checked ? '✓' : '○'} ${name}`));
    let ready = true;
    if (data.repo.checkpoint) {
      box.child(note('Since review · net changes since your saved checkpoint.'))
        .child(row().child(action('Switch to All changes', toggle, t)));
    } else {
      const tabs = row();
      for (const [key, name] of [['work', 'Uncommitted'], ['selected', 'Selected files'], ['branch', 'Branch'], ['commit', 'Commit'], ['since', 'Since review']]) {
        tabs.child(action(name, change(key), t, mode === key));
      }
      box.child(tabs);
      if (mode === 'since') {
        ready = false;
        if (points.point) box.child(row().child(action('Show changes since checkpoint', toggle, t)));
        else box.child(note('No previous checkpoint. Save one with an uncommitted review or from the Git ••• menu.'));
      }
      if (mode === 'selected') {
        const paths = [...new Set(data.files.map(f => f.path))];
        const present = new Set(paths);
        const missing = [...this.paths].filter(p => !present.has(p));
        ready = this.paths.size > 0 && !missing.length;
        if (missing.length) box.child(note('Some selected paths are no longer changed.'))
          .child(row().child(action(`Remove ${missing.length} missing`, cx => {
            for (const p of missing) this.paths.delete(p);
            jobs.error = null; cx.notify();
          }, t)));
        box.child(note(`${this.paths.size} selected for review only · includes both versions`))
          .child(list('review-paths').children(paths.slice(0, this.limit).map((path, i) => option('path-' + i, label(path), this.paths.has(path), cx => {
            if (this.paths.has(path)) this.paths.delete(path); else this.paths.add(path);
            cx.notify();
          }))).when(paths.length > this.limit, el => el.child(action('More files', cx => { this.limit += 60; cx.notify(); }, t))));
      }
      if (mode === 'branch') {
        ready = Boolean(this.target);
        if (this.loading) box.child('Updating branches…');
        else {
          const q = this.search.value().toLowerCase();
          const refs = this.branches?.refs.filter(r => nameOf(r.ref).toLowerCase().includes(q)) ?? [];
          box.child(input(this.search).bg(t.raised)).child(list('review-branches').children(refs.slice(0, this.limit).map((r, i) =>
            option('ref-' + i, nameOf(r.ref), this.target?.ref === r.ref, cx => { this.target = r; jobs.error = null; cx.notify(); })))
            .when(refs.length > this.limit, el => el.child(action('More branches', cx => { this.limit += 60; cx.notify(); }, t))));
          if (this.error) box.child(note(this.error));
          if (this.target) box.child(note(`${data.branch} → ${nameOf(this.target.ref)} · ${this.target.id.slice(0, 8)}`));
          else box.child(note(this.branches?.missing ? `Missing: ${this.branches.missing}. Choose another branch.` : 'Choose a target branch.'));
          box.child(row().child(action('Reload', cx => this.load(data, cx), t))
            .when(Boolean(this.target?.remote), el => el.child(action('Fetch target', cx => this.load(data, cx, this.target), t))));
        }
      }
      if (mode === 'commit') {
        ready = Boolean(this.hash.value().trim());
        box.child(input(this.hash).bg(t.raised)).child(note('Merge commits use the first parent.'));
      }
      if (mode === 'work' && !data.files.length) { ready = false; box.child('No uncommitted changes.'); }
    }
    return box.child(row().child(action('Cancel', cx => { jobs.reset(); cx.notify(); }, t))
      .when(ready, el => el.child(action('Check scope', cx => jobs.start(view, cx), t, true))));
  }
}

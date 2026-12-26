import { div } from 'gpui-kit';
import { Input, InputState, h_flex, v_flex } from 'gpui-base';
import { shared } from 'herdr';
import { exec, label } from './context.js';
import { fetchTarget, nameOf, recentCommits, targetKey, targets } from './comparisons.js';
import { reviewKey } from './independent.js';
import { pickerList } from './picker-list.js';
import { button, note } from './ui.js';

const row = () => h_flex().items_center().flex_wrap().gap(4);
const input = state => Input.new(state).w_full().h(30).px(6).rounded(5);

export class ScopePicker {
  constructor(data) {
    this.key = reviewKey(data);
    this.mode = data.repo.checkpoint ? 'since' : 'work';
    this.paths = new Set();
    this.filter = InputState.new({ placeholder: 'Filter by file or folder' });
    this.filter.on('change', (_, cx) => { this.limit = 60; cx.notify(); });
    this.search = InputState.new({ placeholder: 'Search branches' });
    this.hash = InputState.new({ placeholder: 'Search loaded commits or paste ID' });
    this.search.on('change', (_, cx) => { this.limit = 60; cx.notify(); });
    this.hash.on('change', (_, cx) => { this.commit = null; cx.notify(); });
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

  loadCommits(data, cx, append = false) {
    if (append && (this.commits?.head !== data.head || this.commits.loading)) return;
    if (!append) {
      this.commit = null;
      this.commits = { head: data.head, rows: [] };
    }
    const page = this.commits;
    page.loading = true;
    page.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const { rows, more } = await recentCommits(exec, data, page.rows.length);
        page.rows.push(...rows);
        page.more = more;
      } catch (error) { page.error = String(error); }
      finally { page.loading = false; if (page === this.commits) cx.notify(); }
    });
  }

  commitList(box, data, jobs, t, action) {
    const page = this.commits, query = this.hash.value().trim().toLowerCase();
    const moved = page?.head !== data.head;
    const reload = cx => { jobs.error = null; this.loadCommits(data, cx); };
    const select = item => cx => { this.commit = item; jobs.error = null; cx.notify(); };
    box.child(input(this.hash).bg(t.raised));
    if (moved) {
      box.child(note('HEAD changed. Reload to choose a commit.')).child(row().child(action('Reload commits', reload, t)));
      return false;
    }
    const matches = page.rows.filter(c => `${c.id} ${c.subject} ${c.author} ${c.date}`.toLowerCase().includes(query));
    const rows = matches.map(c => {
      const selected = c.id === this.commit?.id;
      const detail = `${c.id.slice(0, 10)} · ${c.date} · ${c.author}`;
      return v_flex().id('commit-' + c.id).flex_none().min_w(0).px(5).py(4).rounded(4).cursor_pointer()
        .bg(selected ? t.selected : t.surface).hover(s => s.bg(t.hover)).tooltip(`${c.subject}\n${detail}`)
        .on_click((_, cx) => select(c)(cx))
        .child(div().truncate().text_color(selected ? t.accent : t.foreground).child(`${selected ? '◉' : '○'} ${c.subject}`))
        .child(div().truncate().text_size(11).text_color(t.muted).child(detail));
    });
    if (rows.length) box.child(pickerList('review-commits', 175, rows));
    else if (!page.loading && !page.error) box.child(note(page.rows.length ? 'No matches in loaded commits.' : 'No commits on this branch yet.'));
    if (page.error) box.child(note(page.error));
    if (page.loading) box.child(note('Loading commits…'));
    const controls = row();
    if (/^[a-f0-9]{7,64}$/.test(query) && !matches.some(c => c.id === query)) {
      controls.child(action('Use ID ' + query.slice(0, 10), select({ id: query }), t));
    }
    if (!page.loading) {
      if (page.more) controls.child(action('Load older', cx => this.loadCommits(data, cx, true), t));
      controls.child(action('Reload commits', reload, t));
    }
    box.child(controls);
    if (this.commit) box.child(note(`Selected ${this.commit.id.slice(0, 12)} · first parent or empty tree`));
    return Boolean(this.commit);
  }

  narrow(scope, choice) {
    this.subset = { ...scope, choice, selected: new Set(choice.subset?.paths ?? scope.paths) };
    this.filter.set_value('');
    this.limit = 60;
  }

  choice() {
    if (this.subset) {
      const { choice, history, selected } = this.subset;
      return { ...choice, subset: { history, paths: [...selected] } };
    }
    if (this.mode === 'branch') return { kind: 'branch', ...this.target };
    if (this.mode === 'commit') return { kind: 'commit', hash: this.commit?.id ?? '' };
    if (this.mode === 'selected') return { kind: 'selected', paths: [...this.paths] };
    return { kind: this.mode };
  }

  render(view, t, action) {
    const { data, jobs, points } = view;
    const box = v_flex().gap(5), mode = this.mode;
    const change = kind => cx => {
      jobs.error = null;
      this.mode = kind;
      if (kind === 'commit' && this.commits?.head !== data.head) this.loadCommits(data, cx);
      if (kind === 'branch' && !this.branches) this.load(data, cx);
      cx.notify();
    };
    const toggle = cx => { jobs.reset(); points.change(view, 'toggle', cx); };
    const option = (id, name, checked, fn) => div().id(id).flex_none().px(4).py(4).rounded(4).cursor_pointer()
      .tooltip(name).hover(s => s.bg(t.hover)).on_click((_, cx) => fn(cx))
      .child(div().truncate().text_color(checked ? t.accent : t.foreground).child(`${this.subset || mode === 'selected' ? (checked ? '☑' : '☐') : (checked ? '◉' : '○')} ${name}`));
    const list = (id, items, renderItem, more) => {
      const rows = items.slice(0, this.limit).map(renderItem);
      if (items.length > this.limit) rows.push(action(more, cx => { this.limit += 60; cx.notify(); }, t).flex_none());
      return pickerList(id, 140, rows);
    };
    const fileList = (id, paths, selected, caption) => {
      const query = this.filter.value().trim().toLowerCase();
      const matches = paths.filter(p => p.toLowerCase().includes(query));
      const update = cx => { jobs.error = null; cx.notify(); };
      return box.child(note(caption))
        .child(input(this.filter).bg(t.raised))
        .child(row().child(`${selected.size} of ${paths.length} selected`)
          .when(matches.some(p => !selected.has(p)), el => el.child(action(query ? 'Select matches' : 'Select all', cx => { for (const path of matches) selected.add(path); update(cx); }, t)))
          .when(!!query && matches.some(p => selected.has(p)), el => el.child(action('Deselect matches', cx => { for (const path of matches) selected.delete(path); update(cx); }, t)))
          .when(selected.size > 0, el => el.child(action('Clear', cx => { selected.clear(); update(cx); }, t))))
        .child(matches.length ? list(id, matches, (path, i) => option(id + i, label(path), selected.has(path), cx => {
          if (selected.has(path)) selected.delete(path); else selected.add(path);
          update(cx);
        }), 'More files') : note('No matching files.'));
    };
    if (this.subset) {
      const { history, paths, selected } = this.subset;
      return fileList('history-paths', paths, selected, history.title)
        .child(row().child(action('Back', cx => { this.subset = null; this.filter.set_value(''); jobs.error = null; cx.notify(); }, t))
          .child(div().flex_1()).when(selected.size > 0, el => el.child(action('Check scope', cx => jobs.start(view, cx), t, true))));
    }
    let ready = true;
    if (data.repo.checkpoint) {
      box.child(note('Since review · net changes since your saved checkpoint.'))
        .child(row().child(action('Switch to All changes', toggle, t)));
    } else {
      const tabs = row().gap(2).p(2).rounded(6).bg(t.raised);
      for (const [key, name] of [['work', 'Uncommitted'], ['selected', 'Selected files'], ['branch', 'Branch'], ['commit', 'Commit'], ['since', 'Since review']]) {
        tabs.child(button(name, name, change(key), t, { kind: 'segment', selected: mode === key }));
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
        const entries = data.files.filter(f => this.paths.has(f.path)).length;
        ready = entries > 0 && entries <= 60 && !missing.length;
        if (entries > 60) box.child(note('Live review supports 60 change entries. Narrow the selection or review a branch or commit.'));
        if (missing.length) box.child(note('Some selected paths are no longer changed.'))
          .child(row().child(action(`Remove ${missing.length} missing`, cx => {
            for (const p of missing) this.paths.delete(p);
            jobs.error = null; cx.notify();
          }, t)));
        if (!paths.length) box.child(note('No changed files. Choose Branch or Commit to review history.'));
        else fileList('review-paths', paths, this.paths, 'Review only · includes both versions');
      }
      if (mode === 'branch') {
        box.child(note('Combined changes from all commits since the common ancestor.'));
        ready = Boolean(this.target);
        if (this.loading) box.child('Updating branches…');
        else {
          const q = this.search.value().toLowerCase();
          const refs = this.branches?.refs.filter(r => nameOf(r.ref).toLowerCase().includes(q)) ?? [];
          box.child(input(this.search).bg(t.raised));
          if (refs.length) box.child(list('review-branches', refs, (r, i) =>
            option('ref-' + i, nameOf(r.ref), this.target?.ref === r.ref, cx => { this.target = r; jobs.error = null; cx.notify(); }), 'More branches'));
          else if (!this.error) box.child(note(q ? 'No matching branches. Clear the search to see all targets.' : 'No comparison branches available.'));
          if (this.error) box.child(note(this.error));
          if (this.target) box.child(note(`${data.branch} → ${nameOf(this.target.ref)} · ${this.target.id.slice(0, 8)}`));
          else box.child(note(this.branches?.missing ? `Missing: ${this.branches.missing}. Choose another branch.` : 'Choose a target branch.'));
          box.child(row().child(action('Reload', cx => this.load(data, cx), t))
            .when(Boolean(this.target?.remote), el => el.child(action('Fetch target', cx => this.load(data, cx, this.target), t))));
        }
      }
      if (mode === 'commit') ready = this.commitList(box, data, jobs, t, action);
      if (mode === 'work' && !data.files.length) {
        ready = false;
        box.child(note(data.head === '(initial)' ? 'No changes or commits yet.' : 'No uncommitted changes. Choose Branch or Commit to review history.'));
      }
    }
    return box.child(row().child(action('Cancel', cx => { jobs.reset(); cx.notify(); }, t))
      .child(div().flex_1()).when(ready, el => el.child(action('Check scope', cx => jobs.start(view, cx), t, true))));
  }
}

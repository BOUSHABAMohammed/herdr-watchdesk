import { View, div, svg } from 'gpui-kit';
import { h_flex, v_flex, Scrollbar, ScrollHandle } from 'gpui-base';
import { agents, checking, nextCommand, props, run, setShared, shared, theme } from 'herdr';
import { Checkpoints } from './checkpoints.js';
import { folders, snapshot } from './git.js';
import { centerSafe, exec, label, location, selectionKey, visible } from './context.js';
import Preview from './preview.js';
import ReviewDialog, { openReview, readReview } from './dialog.js';
import { sameFile } from './comments.js';
import { checkMarks, fileKey, marksKey, orderedFiles } from './review.js';
import { Commit, commitFiles, writable } from './commit.js';
import { button, divider, iconButton, note, section } from './ui.js';
import { Jobs, findingView, outgoingView } from './jobs.js';
import { reviewKey } from './independent.js';
import { ReviewerSettings } from './reviewer-settings.js';
import { openReplies, pollReplies, readReplies, ReplyDialog } from './reply-ui.js';
import { FixDialog } from './fix-dialog.js';

const green = '#54b886', red = '#e57b81';
const page = 150;

function panelStatus(view, t) {
  const { data, request, error, outside } = view;
  if (data && (error || data.files.length || view.points.error)) return error ? note(error).text_color(red) : null;
  let title, detail;
  if (data) {
    title = data.repo.checkpoint ? 'No changes since review' : 'Working tree clean';
    if (!data.repo.checkpoint && data.repo.on == null && data.head && data.head !== '(initial)' && !view.jobs.picker)
      detail = 'Use AI review to compare branches or inspect a commit.';
  } else if (request) title = 'Reading Git…';
  else if (error) { title = 'Git refresh failed'; detail = error; }
  else if (outside) { title = 'Not a Git worktree'; detail = 'Open a folder inside a Git repository.'; }
  else title = 'Open a project to see changes';
  return v_flex().p(10).gap(5).rounded(6).bg(t.raised)
    .child(note(title).text_color(error ? red : t.foreground))
    .when(Boolean(detail), el => el.child(section(detail, t)));
}

export default class Git extends View {
  init(args, cx) {
    if (props()?.replies) { this.settings = new ReplyDialog(); return this.settings.init(cx); }
    if (props()?.fixDialog) { this.preview = new FixDialog(); return this.preview.init(cx); }
    if (props()?.reviewerSettings) { this.settings = new ReviewerSettings(); return this.settings.init(cx); }
    if (props()?.outgoing) { this.outgoing = props(); return; }
    if (props()?.finding) { this.finding = props(); return; }
    if (props()?.preview || props()?.reviewDialog) {
      this.preview = props().reviewDialog ? new ReviewDialog() : new Preview();
      return this.preview.init(args, cx);
    }
    this.jobs = new Jobs();
    this.points = new Checkpoints();
    this.commits = new Map();
    this.scroll = ScrollHandle.new();
    this.folded = new Set();
    this.limit = page;
    if (checking()) return;
    this.sync(cx);
    cx.timer.every(4000, cx => this.sync(cx, true));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === 'refresh') this.sync(cx, true);
        if (command === 'review' && this.data && visible()) openReview(this.data);
        if (command === 'first' && this.data?.files.length) this.open(this.data.files[0], cx);
      }
    });
  }

  async close() { this.settings?.close?.(); this.dismissSide(); await this.preview?.close(); }

  dismissSide() {
    if (!this.side) return;
    this.side.stash();
    this.side.editor = this.side.key = this.side.selection = null;
    this.side = null;
  }

  sync(cx, force = false) {
    const target = visible() ? location() : null;
    const key = JSON.stringify(target);
    if (key !== this.key) {
      this.dismissSide();
      this.key = key;
      this.points.reset();
      this.jobs.reset();
      this.commit = null;
      this.details = false;
      this.data = this.error = this.request = null;
      this.outside = false;
      this.folded.clear();
      this.limit = page;
      this.cursor = 0;
      this.scroll.scroll_to_item(0);
    } else if (!force) return;
    if (!target || this.request || this.commit?.busy === true || this.commit?.busy?.total) return;
    const request = this.request = {};
    cx.spawn(async cx => {
      try {
        const work = await snapshot(exec, target);
        if (request !== this.request) return;
        const data = await this.points.resolve(work, () => request === this.request);
        if (request !== this.request) return;
        if (data) {
          data.files = orderedFiles(data.files);
          if (data.summary && this.folded.size) {
            const present = new Set(data.files.map(f => f.path.slice(0, f.path.lastIndexOf('/') + 1)));
            for (const dir of this.folded) if (!present.has(dir + '/')) this.folded.delete(dir);
          }
          data.repo.agent = agents().find(a => a.space === target.space && a.tab === target.tab && a.focused)?.address;
        }
        if (!writable(data)) this.commit = null;
        else {
          const id = JSON.stringify([data.repo.space, data.repo.cwd, data.branch]);
          if (!this.commits.has(id)) this.commits.set(id, new Commit(this, data));
          this.commit = this.commits.get(id);
        }
        if (this.commit && !this.commit.busy) {
          if (this.commit.scope.head !== data.head) {
            this.commit.scope.head = data.head;
            this.commit.selected.clear();
            this.commit.confirm = null;
          }
          for (const path of this.commit.selected.keys()) if (!data.files.some(f => f.path === path)) {
            this.commit.selected.delete(path);
            this.commit.confirm = null;
          }
        }
        this.data = data;
        cx.spawn(async cx => this.jobs.poll(data, cx));
        if (data) cx.spawn(async cx => pollReplies(data, cx));
        this.outside = !data;
        this.error = null;
        if (data?.files.length) {
          cx.notify();
          const marks = shared(marksKey) ?? {};
          const result = await checkMarks(exec, data, marks, this.cursor);
          if (request !== this.request) return;
          this.cursor = result.cursor;
          if (result.stale.length) {
            const current = { ...shared(marksKey) };
            for (const key of result.stale) if (current[key] === marks[key]) delete current[key];
            setShared(marksKey, current);
          }
        }
      } catch (e) {
        if (request !== this.request) return;
        this.data = null;
        this.error = String(e);
      } finally {
        if (request === this.request) {
          this.request = null;
          cx.notify();
        }
      }
    });
  }

  open(file, cx, findingId = null, job = null) {
    if (this.side || !visible() || this.key !== JSON.stringify(location()) || !this.data) return;
    if (job && shared(reviewKey(this.data))?.token !== job.token) return;
    if (!(job?.history ? job.manifest : this.data.files).includes(file)) return;
    const { branch, head } = this.data;
    const repo = job?.history ? { ...this.data.repo, history: job.history } : this.data.repo;
    try {
      const choice = { repo, branch, head, file, findingId, at: Date.now() };
      if (!centerSafe()) {
        // Keep the real terminal in view. No shared selection or Review tab:
        // neither a native close command nor a restored stack can target a hidden task.
        const side = new Preview();
        side.localChoice = choice;
        side.pending = this.sidePending ??= new Map();
        side.back = event => { this.dismissSide(); event.notify(); };
        side.initPreview(cx);
        this.side = side;
        cx.notify();
        return;
      }
      // Only selection metadata crosses views. Never persist patch contents.
      setShared(selectionKey, choice);
      run('layout.select', { stack: 'review-stack', child: 'review-preview' });
    } catch (e) { this.error = String(e); cx.notify(); }
  }

  setFolderFolds(dirs, cx) {
    this.folded = new Set(dirs);
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  folderControls(dirs, t) {
    const control = (id, tip, fold) => button(id, svg(`mods/herdr-watchdesk-git/${id}.svg`).size(16),
      cx => this.setFolderFolds(fold ? dirs : [], cx), t,
      { kind: 'ghost', tip, enabled: dirs.some(dir => this.folded.has(dir) !== fold) }).w(24).h(24).px(0);
    return h_flex().flex_none().gap(2)
      .child(control('fold-all', 'Fold all folders', true))
      .child(control('unfold-all', 'Unfold all folders', false));
  }

  heading(id, entries, t) {
    return h_flex().id(id).h(29).flex_none().px(8).gap(6).items_center().rounded(5)
      .text_color(t.muted).cursor_pointer().hover(s => s.bg(t.hover))
      .on_click((_, cx) => {
        if (this.folded.has(id)) this.folded.delete(id); else this.folded.add(id);
        cx.notify();
      }).when(Boolean(this.commit), el => el.child(this.commit.bulk(id, entries, t)))
      .child(this.folded.has(id) ? '›' : '⌄')
      .child(div().flex_1().min_w(0).truncate().child(label(id)))
      .child(div().text_color(t.muted).child(String(entries.length)));
  }

  row(versions, selected, marks, drafts, t) {
    const file = versions.find(f => f.code === 'R') ?? versions[0], mixed = versions.length > 1;
    const count = drafts.filter(d => versions.some(f => sameFile(d.file, f))).length;
    const reviewed = versions.filter(f => marks[fileKey(this.data, f)]).length;
    const { code, path, stats, from } = file;
    const name = label(path.slice(path.lastIndexOf('/') + 1));
    const repo = this.data.repo;
    const active = selected?.repo?.cwd === repo.cwd && selected.repo.on === repo.on
      && selected.repo.space === repo.space && selected.repo.tab === repo.tab
      && versions.some(f => sameFile(f, selected.file));
    const color = code === 'D' || code === 'U' ? red : code === 'A' || code === '?' ? green : t.accent;
    return h_flex().id(JSON.stringify([file.group, path])).h(28).flex_none().items_center().gap(7).px(8).rounded(5)
      .cursor_pointer()
      .tooltip(`${versions.map(f => f.group).join(' + ')} · ${label(from ? `${from} → ${path}` : path)}`)
      .when(active, el => el.bg(t.selected))
      .hover(s => s.bg(t.hover)).on_click((_, cx) => this.open(versions.at(-1), cx))
      .when(Boolean(this.commit), el => el.child(this.commit.checkbox(file, t)))
      .child(div().w(14).text_color(color).child(code))
      .child(div().flex_1().min_w(0).truncate().child(from ? `${label(from)} → ${name}` : name))
      .when(mixed, el => el.children(versions.map(f => div().id('version-' + f.group).text_size(11).px(3).py(4).rounded(3)
        .bg(active && sameFile(f, selected.file) ? t.hover : t.raised).cursor_pointer()
        .on_click((_, cx) => { cx.stop_propagation(); this.open(f, cx); }).child(f.group))))
      .when(count > 0, el => el.child(div().text_color(t.accent).child(`✎ ${count}`)))
      .when(!mixed && Boolean(stats?.binary), el => el.child(div().text_color(t.muted).child('Binary')))
      .when(!mixed && stats?.add != null, el => el.child(div().text_color(green).child(`+${stats.add}`))
        .child(div().text_color(red).child(`−${stats.del}`)))
      .when(reviewed > 0, el => el.child(div().text_color(green).text_size(12)
        .tooltip(`${reviewed} of ${versions.length} changes reviewed`)
        .child(reviewed === versions.length ? '✓' : `${reviewed}/${versions.length}`)));
  }

  rows(t, drafts, files) {
    const rows = [], selected = shared(selectionKey), marks = shared(marksKey) ?? {};
    const paths = new Map();
    for (const file of this.data.files) {
      if (!paths.has(file.path)) paths.set(file.path, []);
      paths.get(file.path).push(file);
    }
    const groups = folders(files);
    const dirs = groups.map(([dir]) => dir).filter(Boolean);
    // Bound headings separately so folded groups don't consume the file budget.
    let remaining = this.limit, headings = 0, shown = 0, more = false;
    for (const [dir, entries] of groups) {
      if (remaining <= 0 || (dir && headings >= this.limit)) { more = true; break; }
      if (dir) { rows.push(this.heading(dir, entries, t)); headings++; }
      if (this.folded.has(dir)) continue;
      const pageEntries = entries.slice(0, remaining);
      if (entries.length > remaining) more = true;
      remaining -= pageEntries.length;
      for (const first of pageEntries) {
        if (this.commit?.selected.has(first.path)) shown++;
        rows.push(this.row(paths.get(first.path), selected, marks, drafts, t));
      }
    }
    if (more) rows.push(div().id('more').p(8).text_color(t.accent)
      .on_click((_, cx) => { this.limit += page; cx.notify(); })
      .child(headings < dirs.length && headings >= this.limit ? `Show more folders · ${headings} of ${dirs.length}`
        : `Show more · ${this.limit - remaining} of ${paths.size} files visible`));
    return { rows, dirs, hidden: (this.commit?.selected.size ?? 0) - shown };
  }

  reviewTools(t) {
    const content = this.jobs.render(this, t).flex_none();
    const id = this.jobs.prepared ? 'review-confirm' : this.jobs.picker ? 'review-choose' : 'review-tools';
    return v_flex().relative().min_h(0)
      .child(v_flex().id(id).min_h(0).overflow_y_scroll().pr(10).child(content))
      .child(Scrollbar.vertical(id).mode('always').absolute().inset_0());
  }

  render(cx) {
    if (this.settings) return this.settings.render(theme());
    if (this.outgoing) return outgoingView(this.outgoing, theme());
    if (this.finding) return findingView(this.finding, theme(), (id, cx) => {
      this.finding = { ...this.finding, finding: { ...this.finding.finding, id } };
      cx.notify();
    });
    if (this.preview) return this.preview.render(cx);
    if (this.side && this.key === JSON.stringify(location())) return this.side.render(cx);
    if (!checking()) this.sync(cx);
    const t = theme(), data = this.data, summary = data?.summary;
    const drafts = data ? readReview(data).drafts : [];
    const conversations = data ? readReplies(data) : [];
    const files = data ? commitFiles(data.files) : [];
    const list = data && this.rows(t, drafts, files);
    const since = Boolean(data?.repo.checkpoint);
    const marks = shared(marksKey) ?? {};
    const reviewed = data?.files.filter(f => marks[fileKey(data, f)]).length ?? 0;
    const status = panelStatus(this, t);
    const counted = data?.files.filter(f => f.stats?.add != null).length ?? 0;
    const totals = since ? 'Net edits since the checkpoint.' : 'Staged and unstaged edits are counted separately.';
    const coverage = counted === data?.files.length ? '' : ' Files without line counts are excluded.';
    return v_flex().size_full().min_w(0).p(8).gap(5).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(32).items_center().px(8).gap(8).child('Git')
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(data?.branch ?? ''))
        .when(Boolean(data), el => el.child(iconButton('git-details', '•••', cx => {
          this.details = !this.details;
          if (!this.details && shared(reviewKey(data))?.outdated) this.jobs.expanded = null;
          cx.notify();
        }, t, 'Worktree, checkpoints and last review')))
        .child(iconButton('refresh', '↻', cx => this.sync(cx, true), t, 'Refresh Git')))
      .child(divider(t))
      .when(Boolean(data && this.details), el => el.child(div().px(8).truncate().text_size(12).text_color(t.muted)
        .child(label((data.repo.on ? data.repo.on + ':' : '') + data.repo.cwd))))
      .when(Boolean(data && data.repo.on == null && (this.details || since || this.points.error)), el => el.child(this.points.render(this, t)))
      .when(Boolean(data?.summary && data.repo.on == null), el => el.child(this.reviewTools(t)))
      .when(Boolean(summary?.count), el => el.child(divider(t)).child(h_flex().id('git-summary').h(32).px(8).gap(8).items_center()
        .tooltip(counted ? totals + coverage : 'No line counts available. Untracked and binary files normally have none.')
        .when(Boolean(this.commit), el => el.child(this.commit.bulk('', files, t)))
        .child(div().flex_1().min_w(0).truncate().child(`${summary.count} ${summary.count === 1 ? 'file' : 'files'}`))
        .when(counted > 0, bar => bar.child(div().text_color(green).child(`+${summary.add}`))
          .child(div().text_color(red).child(`−${summary.del}`)))
        .when(list.dirs.length > 0, bar => bar.child(this.folderControls(list.dirs, t)))))
      .when(Boolean(data?.files.length), el => el.child(h_flex().px(8).gap(8).flex_wrap().text_size(12)
        .when(Boolean(this.commit), bar => bar.child(div().text_color(t.muted).child(`${this.commit.selected.size} selected to commit`)))
        .child(div().text_color(reviewed ? green : t.muted).child(`${reviewed}/${data.files.length} changes reviewed`))))
      .when(Boolean(status), el => el.child(status))
      .when(Boolean(data), el => el.child(v_flex().relative().flex_1().min_h(list.rows.length ? 60 : 0)
        .child(v_flex().id('git-rows').flex_1().min_h(0).pr(12).overflow_y_scroll().track_scroll(this.scroll).children(list.rows))
        .when(list.rows.length > 0, box => box.child(Scrollbar.vertical('git-rows').mode('always').absolute().inset_0()))))
      .when(conversations.length + drafts.length > 0, el => el.child(divider(t)))
      .when(conversations.length > 0, el => el.child(button('review-replies',
        `Conversations · ${conversations.length}${conversations.some(r => r.state === 'waiting') ? ' · Waiting…' : ''}`,
        () => openReplies(data), t, { icon: 'chat' })))
      .when(drafts.length > 0, el => el.child(button('review-drafts', `Drafts · ${drafts.length}`, () => openReview(data), t, { icon: 'save' })))
      .when(Boolean(data && this.commit), el => el.child(divider(t)).child(this.commit.render(t, list.hidden)));
  }
}

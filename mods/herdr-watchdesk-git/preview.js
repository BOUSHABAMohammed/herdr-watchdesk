import { View, div } from 'gpui-kit';
import { button, closeButton } from './ui.js';
import { pickerList } from './picker-list.js';
import { h_flex, v_flex, TextareaState, VirtualListScrollHandle } from 'gpui-base';
import { checking, closeOverlay, layout, nextCommand, openOverlay, props, run, setShared, shared, theme } from 'herdr';
import { patch, snapshot } from './git.js';
import { centerSafe, exec, label, location, selectionKey } from './context.js';
import { displayRows, parsePatch } from './diff.js';
import { diffList } from './render.js';
import { findingControls, inspectFinding } from './jobs.js';
import { inlineRows } from './replies.js';
import { openReplies, readReplies } from './reply-ui.js';
import { selectLines } from './lines.js';
import { attachFindings, reviewKey } from './independent.js';
import { annotate, bucket, lineAnchor, sameFile, updateDraft } from './comments.js';
import { compose, draftOrigin, editDraft, openReview, readReview } from './dialog.js';
import { adjacent, changeMark, fileKey, marksKey, revision } from './review.js';

const modeKey = 'watchdesk.git.split';

function showingReview(node) {
  return node?.id === 'review-stack' ? node.active === 'review-preview' : node?.children?.some(showingReview);
}

export default class Preview extends View {
  choice() { return this.localChoice ?? shared(selectionKey); }

  initPreview(cx) {
    this.handle = cx.focus_handle();
    this.scroll = VirtualListScrollHandle.new();
    this.pending ??= new Map(); // Fallback if mod storage is full.
    this.dialog = Boolean(props()?.overlay);
    this.handle.focus();
    this.split = this.preferredSplit();
    if (!checking()) this.load(cx);
  }

  init(_, cx) {
    this.initPreview(cx);
    if (this.dialog || checking()) return;
    // keys.json can change without a view redraw. Retire stale Review tabs too.
    cx.timer.every(500, () => { if (this.selection) this.protectCenter(); });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === 'resume') {
          this.covered = false;
          this.handle.focus();
          this.load(cx);
          this.restore(cx);
        }
        if (this.covered) continue;
        if (command === 'focus') this.handle.focus();
        if (command === 'expand') this.expand();
        if (command === 'inspect') this.keyboard = this.handle.is_focused() ? 'Preview' : 'Elsewhere';
        if (this.editor && command !== 'inspect') continue;
        if (command === 'toggle-view') this.toggleMode(cx);
        if (command === 'reviewed') this.mark(cx);
        if (command === 'comment' && this.version) this.comment(this.rows.find(row => ['+', '-', 'pair'].includes(row.kind)));
        if (command === 'next' || command === 'previous') this.move(command === 'next' ? 1 : -1, cx);
        if (command === 'context') {
          const fold = this.rows?.find(row => row.kind === 'fold');
          if (fold) this.fold(fold.id, cx);
        }
        cx.notify();
      }
    });
  }

  protectCenter() {
    if (this.back || centerSafe()) return true;
    if (showingReview(layout())) run('layout.select', { stack: 'review-stack', child: 'main' });
    this.stash();
    this.editor = this.key = this.selection = null;
    if (shared(selectionKey)) setShared(selectionKey, null);
    return false;
  }

  async close() {
    this.stash();
    if (this.dialog) run('herdr-watchdesk-git.resume');
  }

  expand() {
    if (this.back || !centerSafe() || !this.selection || !this.model || this.editor) return;
    let top = 0, offset = this.scroll.offset().y;
    const sizes = this.paint?.sizes ?? [];
    while (top < sizes.length && offset >= sizes[top]) offset -= sizes[top++];
    openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', width: 0.94, height: 0.9,
      props: { preview: true, selection: this.selection, text: this.text, expanded: [...this.expanded],
        top, inspected: this.inspected } });
    // Only the visible preview owns a pending editor during expanded navigation.
    this.covered = true;
  }

  closePreview(cx) {
    if (!this.stash()) return;
    if (this.back) return this.back(cx);
    if (this.dialog) closeOverlay(props().overlay);
    else {
      if (shared(selectionKey)?.at === this.selection?.at) setShared(selectionKey, null);
      run('layout.select', { stack: 'review-stack', child: 'main' });
    }
  }

  rebuild() {
    const drafts = this.selection.repo.history ? [] : readReview(this.selection).drafts;
    const replies = this.selection.repo.history ? [] : readReplies(this.selection);
    this.draftKey = JSON.stringify([drafts, replies]);
    const local = drafts.filter(d => sameFile(d.file, this.selection.file) && d.head === this.selection.head);
    const job = shared(reviewKey(this.selection));
    this.jobStamp = JSON.stringify(job);
    this.reviewToken = job?.token;
    if (this.inspected?.token !== this.reviewToken || job?.outdated) this.inspected = null;
    local.push(...inlineRows(replies, this.selection, this.version));
    this.rows = attachFindings(annotate(displayRows(this.model.rows, this.split, this.expanded), local, this.version), job, this.selection, this.version);
  }

  inspect(finding, cx) {
    if (this.back) return inspectFinding(this.selection, finding);
    const index = this.rows.findIndex(row => row.finding?.id === finding.id);
    if (index < 0 || !this.reviewToken) return;
    this.inspected = { token: this.reviewToken, id: finding.id };
    this.scroll.scroll_to_item(index, 'center');
    cx.notify();
  }

  begin(index, side, cx) {
    if (this.editor || !this.version || !this.selection || this.selection.repo.history) return;
    this.drag = { index, side };
    this.extend(index, cx);
  }

  extend(index, cx) {
    if (!this.drag || this.drag.last === index) return;
    this.drag.last = index;
    this.range = selectLines(this.rows, this.drag.index, index, this.drag.side);
    cx.notify();
  }

  finish(index, cx) {
    if (!this.drag) return;
    this.extend(index, cx);
    this.drag = null;
    if (this.range) this.inline(null, cx);
  }

  edit(draft, cx) {
    if (draft.reply) return openReplies(this.selection, draft.reply.id, this.dialog ? props().overlay : null);
    if (this.editor) return;
    if (draft.anchor.kind !== 'line') return editDraft(this.selection, draft);
    this.range = draft.anchor;
    this.inline(draft, cx);
  }

  pendingKey(version = this.version) {
    const { group, from, path } = this.selection.file;
    return 'watchdesk.git.inline.v1:' + JSON.stringify([bucket(this.selection), group, from, path, version]);
  }

  stash() {
    if (!this.editor) return true;
    const { input, original } = this.editor;
    const key = this.pendingKey();
    const state = { text: input.value(), original, origin: this.editor.origin, range: this.range, expanded: [...this.expanded] };
    try {
      setShared(key, state);
      const index = this.pendingKey(null);
      const versions = shared(index) ?? [];
      if (!versions.includes(this.version)) setShared(index, [...versions, this.version]);
      this.pending.delete(key);
    } catch {
      this.pending.set(key, state);
      this.editor.error = 'Could not keep this text. Choose Save draft or Cancel before leaving.';
      return false;
    }
    return true;
  }

  restore(cx) {
    if (!this.version || this.editor || this.covered || this.selection.repo.history) return;
    const key = this.pendingKey();
    const pending = this.pending.get(key) ?? shared(key);
    if (!pending) return;
    this.range = pending.range;
    this.expanded = new Set(pending.expanded);
    this.rebuild();
    this.inline(pending.original, cx, pending.text, pending.origin ?? null);
  }

  inline(original, cx, text = original?.text ?? '', origin = original ? original.origin : draftOrigin(this.selection.repo, cx)) {
    const { side, end } = this.range;
    const at = this.rows.findIndex(row => row[side]?.number === end) + 1;
    if (!at) { this.range = null; if (original) editDraft(this.selection, original); return; }
    const input = TextareaState.new({ rows: 3, value: text, placeholder: 'Ask a question or request a change…' });
    input.on('change', (_, cx) => cx.notify());
    const editor = this.editor = { input, original, at, origin };
    cx.notify();
    cx.timer.after(30, () => {
      if (this.editor !== editor) return;
      this.scroll.scroll_to_item(at, 'center');
      input.focus();
      const follow = cx => {
        if (this.editor !== editor) return;
        const y = this.scroll.offset().y;
        if (editor.y !== y) { editor.y = y; cx.notify(); }
        cx.timer.after(32, follow);
      };
      cx.timer.after(32, follow);
    });
  }

  cancel(cx) {
    if (this.editor) {
      const key = this.pendingKey();
      this.pending.delete(key);
      if (shared(key)) setShared(key, null);
      const index = this.pendingKey(null);
      if (shared(index)) setShared(index, shared(index).filter(v => v !== this.version));
    }
    this.editor = this.range = this.drag = null;
    this.handle.focus();
    cx.notify();
  }

  saveInline(cx, remove = false) {
    const { original, input } = this.editor;
    const { head, file } = this.selection;
    const draft = original ?? { id: `${Date.now()}-${Math.random()}`, head, file, origin: this.editor.origin, version: this.version };
    try {
      const next = remove ? null : { ...draft, anchor: this.range, text: input.value().trim() };
      setShared(bucket(this.selection), updateDraft(readReview(this.selection), original, next));
      this.cancel(cx);
    } catch (e) { this.editor.error = String(e); cx.notify(); }
  }

  comment(row) {
    if (!this.version || this.selection.repo.history) return;
    const anchors = [];
    for (const side of ['after', 'before']) {
      if (!row?.[side]) continue;
      const anchor = lineAnchor(row, side);
      const lines = this.model.rows.filter(r => r[side]?.number >= anchor.start && r[side].number < anchor.start + 50);
      anchors.push({ anchor, limit: lines.at(-1)[side].number, quote: row[side].text.slice(0, 300) });
    }
    if (row && row.kind !== ' ') anchors.push({ anchor: { ...anchors[0].anchor, kind: 'hunk' }, quote: anchors[0].quote });
    anchors.push({ anchor: { kind: 'file' } });
    compose(this.selection, this.version, anchors);
  }

  fold(id, cx) {
    if (this.expanded.has(id)) this.expanded.delete(id); else this.expanded.add(id);
    this.rebuild();
    cx.notify();
  }

  preferredSplit() {
    // The side panel starts unified. The Review tab and its expanded overlay share a preference.
    return this.back ? Boolean(this.sideSplit) : Boolean(shared(modeKey));
  }

  toggleMode(cx) {
    if (this.editor || this.drag) return;
    if (this.back) this.sideSplit = !this.split;
    else setShared(modeKey, !this.split);
    cx.notify();
  }

  display(text, cx) {
    if (!text) { this.message = 'No patch available. Refresh Git and select the file again.'; return; }
    this.model = parsePatch(text, this.selection.file);
    this.text = text.slice(0, 1000001);
    this.version = !this.model.truncated && !this.model.binary && this.selection.file.group !== 'Conflicts'
      ? revision(text) : null;
    this.rebuild();
    this.message = this.model.truncated ? 'Large patch · partial preview only' : null;
    this.restore(cx);
    if (this.selection.findingId != null && !this.editor && !this.dialog) {
      const index = this.rows.findIndex(row => row.finding?.id === this.selection.findingId);
      if (index >= 0) {
        if (!this.back) this.inspected = { token: this.reviewToken, id: this.selection.findingId };
        this.scroll.scroll_to_item(index, 'center');
      }
      else this.message = 'Finding no longer matches this diff. Check the review status.';
    }
  }

  load(cx) {
    const choice = this.choice();
    const here = location();
    const selection = choice && here && choice.repo.space === here.space && choice.repo.tab === here.tab ? choice : null;
    const key = JSON.stringify(selection);
    if (key === this.key) return;
    this.key = key;
    this.stash();
    this.editor = this.range = this.drag = this.paint = this.inspected = null;
    this.selection = selection;
    this.model = this.text = this.rows = this.version = null;
    this.busy = false;
    this.expanded = new Set();
    this.scroll.scroll_to_item(0);
    this.message = 'Select a file in Git to preview its changes.';
    if (!selection) return;
    if (this.dialog && props().selection.at === selection.at) {
      this.expanded = new Set(props().expanded);
      this.inspected = props().inspected;
      this.display(props().text, cx);
      this.scroll.scroll_to_item(props().top);
      return;
    }
    this.message = 'Loading changes…';
    cx.spawn(async cx => {
      try {
        const text = await patch(exec, selection.repo, selection.file);
        if (this.key === key) this.display(text, cx);
      } catch (e) {
        if (this.key === key) this.message = String(e);
      }
      cx.notify();
    });
  }

  move(direction, cx) {
    const item = this.selection;
    if (!item || this.busy || this.editor) return;
    this.busy = true;
    cx.spawn(async cx => {
      try {
        const data = await snapshot(exec, item.repo);
        if (item !== this.selection || this.choice()?.at !== item.at) return;
        const file = adjacent(data, item, direction);
        if (!file) this.message = 'No other change in this comparison. Choose a file in Git.';
        else {
          const next = { ...item, file, findingId: null, at: Date.now() };
          if (this.back) this.localChoice = next;
          else setShared(selectionKey, next);
        }
      } catch (e) { if (item === this.selection) this.message = String(e); }
      finally { if (item === this.selection) this.busy = false; cx.notify(); }
    });
  }

  mark(cx) {
    const item = this.selection, version = this.version;
    if (!version || !item || item.repo.history || this.busy) return;
    const id = fileKey(item, item.file);
    const marks = shared(marksKey) ?? {};
    if (marks[id] === version) {
      setShared(marksKey, changeMark(marks, id, null));
      return;
    }
    this.busy = true;
    cx.spawn(async cx => {
      try {
        const current = revision(await patch(exec, item.repo, item.file, 0));
        if (item !== this.selection || this.choice()?.at !== item.at) return;
        if (current !== version) this.message = 'Changed since opening. Reselect the file before marking it reviewed.';
        else {
          setShared(marksKey, changeMark(shared(marksKey) ?? {}, id, version));
          this.message = null;
        }
      } catch (e) { if (item === this.selection) this.message = String(e); }
      finally { if (item === this.selection) this.busy = false; cx.notify(); }
    });
  }

  render(cx) {
    const t = theme();
    if (!checking() && !this.back && !this.dialog && !this.protectCenter()) return div();
    if (!checking() && !this.covered) this.load(cx);
    if (!this.editor && !this.drag && this.split !== this.preferredSplit()) {
      this.split = this.preferredSplit();
      if (this.model) this.rebuild();
    }
    const item = this.selection;
    const history = item?.repo.history;
    const drafts = item && !history ? readReview(item).drafts : [];
    const replies = item && !history ? readReplies(item) : [];
    if (this.model && !this.editor && !this.drag && (JSON.stringify([drafts, replies]) !== this.draftKey ||
        JSON.stringify(shared(reviewKey(item))) !== this.jobStamp)) this.rebuild();
    const index = item && !history && this.version && !this.editor && this.pendingKey(null);
    const outdated = index ? (shared(index) ?? []).filter(v => v !== this.version).map(version => {
      const key = this.pendingKey(version);
      return { key, version, text: shared(key)?.text };
    }).filter(row => row.text) : [];
    const marked = this.version && shared(marksKey)?.[fileKey(item, item.file)] === this.version;
    const action = (title, click, tip = title, { id = title, ...options } = {}) =>
      button(id, title, (cx, event) => click(event, cx), t, { tip, ...options });
    const mode = (title, split) => action(title, (_, cx) => {
      if (this.split !== split) this.toggleMode(cx);
    }, `${title} diff`, { selected: this.split === split });
    return v_flex().size_full().bg(t.background).text_color(t.foreground).text_size(12.5)
      .track_focus(this.handle).on_mouse_down('left', () => { if (!this.editor) this.handle.focus(); })
      .on_key_down((e, cx) => {
        if (this.editor && e.key !== 'escape') return;
        // Keep modified keys out of the hidden terminal without treating them as plain shortcuts.
        cx.stop_propagation();
        if (e.key !== 'escape' && (e.modifiers?.platform || e.modifiers?.control || e.modifiers?.alt)) return;
        if (this.editor || this.drag) return this.cancel(cx);
        if (this.rows?.length && (e.key === 'home' || e.key === 'end')) {
          if (e.key === 'home') this.scroll.scroll_to_item(0);
          else this.scroll.scroll_to_bottom();
          return cx.notify();
        }
        if (e.key === 'escape') this.closePreview(cx);
        if (!this.dialog && e.key === 'e') this.expand();
        if (e.key === 'n' || e.key === 'p') this.move(e.key === 'n' ? 1 : -1, cx);
      })
      .child(h_flex().px(10).py(7).gap(6).items_center().bg(t.surface)
        .child(div().id('diff-title').flex_1().min_w(0).truncate()
          .when(Boolean(item), el => el.tooltip(`${label(item.file.path)} · Home / End: first / last line`))
          .child(item ? `${item.branch} · ${item.file.group} / ${label(item.file.path)}` : 'Review'))
        .when(!this.back && item?.file.stats?.add != null, bar => bar
          .child(div().text_color('#52be8a').child(`+${item.file.stats.add}`))
          .child(div().text_color('#e67c85').child(`−${item.file.stats.del}`)))
        .when(Boolean(this.keyboard), bar => bar.child('Keyboard: ' + this.keyboard))
        .when(!this.dialog && !this.back && Boolean(this.model) && !this.editor, bar => bar.child(action('Expand', () => this.expand(), 'Expand (E)')))
        .child(this.dialog || this.back ? action('Back', (_, cx) => this.closePreview(cx), 'Return (Escape)') : closeButton(() => this.closePreview(), t)))
      .when(Boolean(this.back), el => el.child(div().px(10).pb(5).text_size(12).whitespace_normal().text_color(t.muted)
        .child('Side preview · Esc to return. Close shortcuts may close the terminal.')
        .tooltip('Use Watchdesk’s layout close shortcuts to enable the center Review tab.')))
      .when(Boolean(item && !this.editor), el => el.child(h_flex().px(10).pb(7).gap(5).items_center().flex_wrap().bg(t.surface)
        .child(action('‹', (_, cx) => this.move(-1, cx), 'Previous change (P)'))
        .child(action('›', (_, cx) => this.move(1, cx), 'Next change (N)'))
        .when(Boolean(this.model && !this.model.binary), bar => this.back
          ? bar.child(action(this.split ? 'Unified' : 'Split', (_, cx) => this.toggleMode(cx), undefined, { id: 'diff-mode' }))
          : bar.child(mode('Unified', false)).child(mode('Split', true)))
        .when(Boolean(history), bar => bar.child(div().text_color(t.muted).child(shared(reviewKey(item))?.outdated ? 'Outdated · pinned diff' : 'Pinned diff · read only')))
        .when(Boolean(this.version && !history), bar => bar.child(action('File comment', () => this.comment(), 'Comment on this file, or click a line for inline feedback')))
        .child(div().flex_1())
        .when(replies.length > 0, bar => bar.child(action('Conversations', () => openReplies(item, null, this.dialog ? props().overlay : null))))
        .when(drafts.length > 0, bar => bar.child(action(`Drafts · ${drafts.length}`, () => openReview(item, this.dialog ? props().overlay : null), undefined, { id: 'diff-drafts' })))
        .when(Boolean(this.version && !history), bar => bar.child(action(marked ? 'Reviewed' : 'Mark reviewed', (_, cx) => this.mark(cx),
          marked ? 'Remove review mark' : 'Mark this version reviewed', { id: 'mark-reviewed', selected: Boolean(marked) })))))
      .when(Boolean(this.split && this.rows?.length && !this.back), el => el.child(h_flex().bg(t.raised).text_color(t.muted).text_size(12)
        .child(div().flex_1().px(10).py(4).border_r(1).border_color(t.border).child('Before'))
        .child(div().flex_1().px(10).py(4).child('After'))))
      .when(outdated.length > 0, el => el.child(pickerList('older-comments', 94,
        outdated.map(({ key, version, text }, i) => h_flex().flex_none().items_center().gap(6).px(10)
          .child(div().flex_1().truncate().child(`Older diff · ${label(text)}`))
          .child(action(`Copy #${i + 1}`, (_, cx) => cx.write_to_clipboard(text), 'Copy and select new lines to re-anchor'))
          .child(action(`Discard #${i + 1}`, (_, cx) => {
            if (shared(key)?.text !== text || version === this.version) return;
            setShared(key, null);
            setShared(index, (shared(index) ?? []).filter(v => v !== version));
            cx.notify();
          }))), 4)))
      .when(Boolean(this.message), el => el.child(div().p(10).text_color(t.muted).child(this.message)))
      .when(Boolean(this.rows?.length), el => el.child(diffList(this, t)))
      .when(Boolean(this.inspected && !this.editor && this.rows?.length), el => el.child(findingControls(this, t)));
  }
}

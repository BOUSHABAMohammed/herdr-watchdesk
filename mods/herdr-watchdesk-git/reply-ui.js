import { div } from 'gpui-kit';
import { h_flex, v_flex, Textarea, TextareaState } from 'gpui-base';
import { agents, closeOverlay, openOverlay, props, run, setShared, shared, terminals } from 'herdr';
import { exec, label, location } from './context.js';
import { bucket, describe, updateDraft, validateDrafts } from './comments.js';
import { readReview } from './dialog.js';
import { endpoint, followUp, replyKey, replySummary, resultFor } from './replies.js';

export const readReplies = scope => shared(replyKey(scope)) ?? [];
export function openReplies({ repo, branch, head }, id = null, overlay = null) {
  openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true, width: 640, height: 0.78,
    props: { replies: { repo, branch, head }, id, previewOverlay: overlay } });
}

const checking = new Set();
export async function pollReplies(scope, cx) {
  if (!scope || scope.repo.on != null) return;
  const key = replyKey(scope);
  if (checking.has(key)) return;
  checking.add(key);
  try {
    for (const row of readReplies(scope).filter(r => r.state === 'waiting')) {
      const target = endpoint(row, agents(), terminals());
      let result;
      if (target) {
        try { result = await exec.pi(scope.repo, target, 'reply', row.id); }
        catch { if (Date.now() - row.at < 30 * 60000) continue; }
      }
      const update = resultFor(row, result);
      if (update === row) continue;
      // Re-read after IPC: never resurrect removed replies or overwrite a newer state.
      const latest = readReplies(scope);
      if (!latest.some(r => r.id === row.id && r.entry === row.entry && r.state === 'waiting')) continue;
      setShared(key, latest.map(r => r.id === row.id ? update : r));
      cx.notify();
    }
  } finally { checking.delete(key); }
}

const line = () => h_flex().items_center().flex_wrap().gap(6);
const note = text => div().whitespace_normal().flex_none().child(text);
export class ReplyDialog {
  init(cx) {
    this.options = props();
    this.scope = this.options.replies;
    this.id = this.options.id;
    this.text = TextareaState.new({ rows: 3, placeholder: 'Reply to this comment…' });
    this.check(cx);
    cx.timer.every(2000, cx => {
      const row = readReplies(this.scope).find(r => r.id === this.id);
      if (row?.state === 'answered' && this.checked !== row.id) this.check(cx);
      cx.notify();
    });
  }

  check(cx) {
    const row = readReplies(this.scope).find(r => r.id === this.id);
    this.checked = row?.id;
    this.stale = null;
    if (row?.state !== 'answered') { this.checked = null; return; }
    cx.spawn(async cx => {
      const comments = row.comments.map((c, id) => ({ ...c, id }));
      try {
        const result = await validateDrafts(exec, this.scope, comments);
        if (this.id === row.id) this.stale = result.stale;
      } catch { if (this.id === row.id) this.stale = comments.map(c => c.id); }
      cx.notify();
    });
  }

  dismiss() { this.closed = true; closeOverlay(this.options.overlay); }
  focus(row, cx) {
    cx.spawn(async cx => {
      try {
        const agent = () => endpoint(row, agents().filter(a => a.space === this.scope.repo.space), terminals());
        const target = agent();
        if (!target) throw new Error();
        const { binding } = await exec.pi(this.scope.repo, target, 'probe');
        if (this.closed || !agent() || location()?.space !== this.scope.repo.space ||
            JSON.stringify(JSON.parse(binding).slice(0, 2)) !== row.origin.conversation) throw new Error();
        this.dismiss();
        if (this.options.previewOverlay) closeOverlay(this.options.previewOverlay);
        run('layout.select', { stack: 'review-stack', child: 'main' });
        run('pane.focus', { pane: row.pane });
      } catch { this.error = 'Original Pi conversation unavailable. Check the task manually.'; cx.notify(); }
    });
  }

  close() { this.closed = true; }
  save(row, cx) {
    if (this.saving) return;
    this.saving = true;
    const index = this.comment, text = this.text.value();
    cx.spawn(async cx => {
      try {
        const { stale } = await validateDrafts(exec, this.scope, [{ ...row.comments[index], id: 'follow' }]);
        if (this.closed || index !== this.comment || this.text.value() !== text) return;
        if (stale.length) throw new Error('The diff changed. Copy your text and select new lines.');
        const current = readReplies(this.scope).find(r => r.id === row.id);
        if (!current || current.final !== row.final) throw new Error('Conversation changed. Reopen it.');
        const draft = followUp(current, current.comments[index], `${Date.now()}-${Math.random()}`, text, this.change);
        setShared(bucket(this.scope), updateDraft(readReview(this.scope), null, draft));
        this.dismiss();
      } catch (error) { this.error = error.message; }
      finally { this.saving = false; cx.notify(); }
    });
  }

  render(t) {
    const rows = readReplies(this.scope), row = rows.find(r => r.id === this.id);
    const button = (id, text, fn, primary = false) => div().id(id).rounded(5).px(8).py(6).cursor_pointer()
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
      .hover(s => s.opacity(0.8)).on_click((_, cx) => fn(cx)).child(text);
    const body = v_flex().size_full().p(14).gap(10).bg(t.surface).text_color(t.foreground).text_size(13)
      .child(line().child(row?.label ?? 'Review conversations').child(div().flex_1())
        .child(button('close', 'Close', () => this.dismiss())));
    const list = v_flex().id('reply-list').flex_1().min_h(0).overflow_y_scrollbar().gap(8);
    if (!row) return body.child(list.children(rows.map(r => v_flex().flex_none().gap(4)
      .child(line().child(button(r.id, r.label, cx => { this.id = r.id; this.check(cx); cx.notify(); }))
        .child(r.resolved ? 'Resolved' : r.state === 'answered' ? 'Answered' : 'In Pi'))
      .child(note(`${label(r.comments[0].file.path)} · ${r.comments[0].text.slice(0, 100)}`)))));
    const editing = this.comment != null;
    const select = (id, cx) => { this.id = id; this.error = null; this.confirm = false; this.check(cx); cx.notify(); };
    if (!editing) body.child(line().child(button('all', 'All conversations', cx => select(null, cx)))
      .when(rows.some(r => r.id === row.parent), el => el.child(button('parent', 'Previous reply', cx => select(row.parent, cx))))
      .child(button('focus', 'Open original Pi', cx => this.focus(row, cx))));
    row.comments.forEach((c, i) => {
      list.child(note(`${label(c.file.path)} · ${describe(c.anchor)}`).text_color(t.muted)).child(note(c.text));
      if (editing || row.resolved || row.state !== 'answered') return;
      if (!this.stale) return list.child(note('Checking original lines…'));
      if (this.stale.includes(i)) return list.child(note('Older diff · select current lines for a new comment or use the original Pi.'));
      list.child(line().children(['Reply', 'Request change'].map((name, j) =>
        button(`${i}-${j}`, name, cx => { this.comment = i; this.change = Boolean(j); this.confirm = false; cx.notify(); }))));
    });
    if (row.note) list.child(note('Instructions: ' + row.note));
    list.child(note(row.comments.length > 1 ? 'Pi · one answer for the whole batch' : 'Pi').text_color(t.accent))
      .child(note(row.answer ?? replySummary(row)));
    body.child(list);
    if (this.error) body.child(note(this.error));
    if (editing) return body.child(note(`${this.change ? 'Request change' : 'Question'} · ${label(row.comments[this.comment].file.path)} · saved for review, not sent`))
      .child(Textarea.new(this.text).w_full().p(8).rounded(6).bg(t.background))
      .child(line().child(button('cancel', 'Cancel', cx => { this.comment = null; this.text.set_value(''); cx.notify(); }))
        .child(button('save', 'Save draft', cx => this.save(row, cx), true)));
    return body.child(line().when(row.state !== 'waiting', el => el.child(button('resolve', row.resolved ? 'Reopen' : 'Resolve', cx => {
      setShared(replyKey(this.scope), readReplies(this.scope).map(r => r.id === row.id ? { ...r, resolved: !r.resolved } : r)); cx.notify();
    }))).child(button('remove', this.confirm ? 'Confirm remove local copy' : 'Remove…', cx => {
      if (!this.confirm) { this.confirm = true; cx.notify(); return; }
      setShared(replyKey(this.scope), readReplies(this.scope).filter(r => r.id !== row.id)); this.dismiss();
    })));
  }
}

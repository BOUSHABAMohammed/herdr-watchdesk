import { View, div } from 'gpui-kit';
import { h_flex, v_flex, Textarea, TextareaState } from 'gpui-base';
import { agents, closeOverlay, hc, openOverlay, props, run, setShared, shared, terminals, theme } from 'herdr';
import { bucket, describe, formatReview, updateDraft, validateDrafts } from './comments.js';
import { canRecover, deliver, handoffs, recipients, renew, resolveTargets, sendProblem } from './delivery.js';
import { exec, label, location } from './context.js';
import { pickerList } from './picker-list.js';

import { canMirror, replyKey, submitted } from './replies.js';
import { agentLabel, threadKey, threads } from './threads.js';
import { agentStamp, recipientStamp, reviewOrigin, sameRecipient } from './fixes.js';

export function draftOrigin(repo, cx) {
  const list = agents().filter(a => a.tab === repo.tab && a.space === repo.space && a.app !== 'watchdesk-review');
  const a = repo.agent ? list.find(a => a.address === repo.agent) : list.length === 1 ? list[0] : null;
  if (!a) return null;
  const terms = terminals(), t = terms.find(t => t.address === a.address);
  const origin = { agent: a.address, tab: a.tab, stamp: agentStamp(t), label: agentLabel(a, t) };
  if (a.app === 'pi') cx.spawn(async () => {
    const verified = await reviewOrigin(exec, repo, list, terms);
    if (verified.conversation) origin.conversation = verified.conversation;
  });
  return origin;
}

export const readReview = scope => shared(bucket(scope)) ?? { drafts: [] };
const write = (scope, state) => setShared(bucket(scope), state);
const button = (id, text, fn, t, primary = false) => div().id(id).px(9).py(6).rounded(6).cursor_pointer()
  .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
  .hover(s => s.opacity(0.8)).on_click((_, cx) => fn(cx)).child(text);
const bar = () => h_flex().items_center().gap(6).flex_wrap();
const spacer = () => div().flex_1();
const wrap = text => div().whitespace_normal().child(text);
const open = (scope, extra) => openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true,
  width: 600, height: extra.compose ? 320 : 420, props: { reviewDialog: true, scope, ...extra } });
export const openReview = ({ repo, head, branch }, previewOverlay = null) => open({ repo, head, branch }, { previewOverlay });
export const editDraft = (scope, draft) => open(scope, { compose: true, original: draft });
export const compose = (scope, version, anchors) => open(scope, { compose: true, version, anchors, draftId: `${Date.now()}-${Math.random()}` });

export default class ReviewDialog extends View {
  init(_, cx) {
    this.options = props();
    this.scope = this.options.scope;
    this.state = readReview(this.scope);
    this.anchor = this.options.original?.anchor ?? this.options.anchors?.[0]?.anchor;
    this.input = TextareaState.new({ rows: this.options.compose ? 4 : 2, value: this.options.original?.text ?? '',
      placeholder: this.options.compose ? 'Ask a question or request a change…' : 'Additional instructions' });
    this.input.on('change', (_, cx) => cx.notify());
    if (this.options.compose) {
      if (!this.options.original) this.origin = draftOrigin(this.scope.repo, cx);
      return this.input.focus();
    }
    cx.timer.every(15000, cx => {
      const attempt = readReview(this.scope).attempt;
      if (attempt && this.busy) renew({ read: () => readReview(this.scope), write: state => write(this.scope, state) }, attempt.id);
      cx.notify();
    });
    this.check(cx);
  }

  async close() { this.closed = true; }
  dismiss() { this.closed = true; closeOverlay(this.options.overlay); }
  targets() {
    const list = agents(), terms = terminals();
    const idle = recipients(this.scope, list, terms);
    return this.target?.binding ? [...idle, ...handoffs(this.scope, list, terms)] : idle;
  }

  resolve(cx) {
    const list = agents(), terms = terminals();
    const key = JSON.stringify(list.filter(a => a.space === this.scope.repo.space).map(a => {
      const t = terms.find(t => t.address === a.address);
      return [a.address, agentLabel(a, t), a.status, a.tab, a.pane, a.seq, a.since, t?.turn, t?.foreground, t?.created_ms, t?.report?.session, t?.status, t?.report?.state, t?.labels?.['herdr.seen']];
    }));
    if (this.routingKey === key || this.busy || this.sent) return;
    const request = this.request = {};
    this.routingKey = key;
    this.route = this.target = null;
    cx.spawn(async cx => {
      const origin = this.batch[0].origin;
      const route = await resolveTargets(exec, this.scope, list, terms, origin?.agent);
      if (this.closed || this.request !== request || this.routingKey !== key || this.busy) return;
      this.route = origin?.agent ? sameRecipient(route, origin, terms) : { ...route, target: null, reason: 'Which task should receive this comment?' };
      this.target = this.route.target;
      cx.notify();
    });
  }

  check(cx) {
    const state = this.state = readReview(this.scope);
    this.checked = this.error = this.routingKey = null;
    if (!state.drafts.length) return;
    const groups = threads(state.drafts);
    this.request = null;
    const previous = this.batch?.[0];
    this.batch = groups.find(g => g.some(d => d.id === this.selected)) ??
      (previous && groups.find(g => threadKey(g[0]) === threadKey(previous))) ?? groups[0];
    if (previous && !this.batch.some(d => d.id === previous.id) && threadKey(this.batch[0]) !== threadKey(previous)) {
      this.notes ??= new Map();
      this.notes.set(threadKey(previous), this.input.value());
      this.input.set_value(this.notes.get(threadKey(this.batch[0])) ?? '');
    }
    this.selected = this.batch[0].id;
    this.choose = false;
    if (!state.attempt) this.resolve(cx);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await validateDrafts(exec, this.scope, this.batch);
        if (this.state === state) this.checked = result;
      } catch (e) { if (this.state === state) this.error = String(e); }
      cx.notify();
    });
  }

  save(remove, cx) {
    if (this.closed) return;
    try {
      const { original, version, draftId } = this.options;
      const draft = original ?? { id: draftId, version, origin: this.origin, head: this.scope.head, file: this.scope.file };
      const next = remove ? null : { ...draft, anchor: this.anchor, text: this.input.value().trim() };
      write(this.scope, updateDraft(readReview(this.scope), original, next));
      this.dismiss();
    } catch (e) { this.error = String(e); cx.notify(); }
  }

  composer(t) {
    const { original, anchors } = this.options;
    const file = original?.file ?? this.scope.file;
    return v_flex().gap(10).size_full()
      .child(wrap(`${label(file.path)} · ${describe(this.anchor)}`))
      .when(anchors?.length > 1, el => el.child(bar().children(anchors.map(({ anchor }, i) => button('anchor-' + i, describe(anchor), cx => {
        this.anchor = anchor; cx.notify();
      }, t, anchor === this.anchor)))))
      .child(Textarea.new(this.input).w_full().p(8).rounded(6).bg(t.background))
      .child(spacer()).child(bar()
        .when(Boolean(original), el => el.child(button('delete', 'Delete', cx => this.save(true, cx), t)))
        .child(spacer()).child(button('cancel', 'Cancel', () => this.dismiss(), t))
        .child(button('save', 'Save draft', cx => this.save(false, cx), t, true)));
  }

  copyAndFocus(text, target, cx) {
    if (this.busy || this.closed || !target?.manual || this.target !== target) return;
    try {
      if (location()?.space !== this.scope.repo.space || JSON.stringify(readReview(this.scope)) !== JSON.stringify(this.state) ||
          ![...handoffs(this.scope, agents(), terminals()), ...this.targets()].some(a => a.identity === target.identity)) {
        throw new Error('Task or drafts changed. Recheck before copying.');
      }
      cx.write_to_clipboard(text);
      this.dismiss();
      if (this.options.previewOverlay) closeOverlay(this.options.previewOverlay);
      run('layout.select', { stack: 'review-stack', child: 'main' });
      run('pane.focus', { pane: target.pane });
    } catch (e) { this.error = String(e); cx.notify(); }
  }

  send(text, target, cx) {
    if (this.busy || this.closed || !target || this.target !== target) return;
    const note = this.input.value();
    const key = replyKey(this.scope);
    const inline = Boolean(target.binding && target.replies && !this.terminalOnly && canMirror(shared(key) ?? []));
    const origin = recipientStamp(target, terminals());
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ok = await deliver({ exec, send: hc, targets: () => this.targets(),
          active: () => !this.closed && this.target === target && this.input.value() === note && location()?.space === this.scope.repo.space,
          read: () => readReview(this.scope), write: state => write(this.scope, state),
          submitted: (attempt, receipt, drafts) => {
            const record = submitted(attempt, receipt, { ...target, inline }, origin, drafts, note);
            const rows = shared(key) ?? [];
            if (!record || !canMirror(rows)) return;
            setShared(key, [record, ...rows]);
            this.mirrored = true;
          },
        }, this.scope, this.state, { ...target, inline }, text, note, this.batch[0]);
        if (ok) this.sent = target.label;
      } catch (e) { this.error = String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  summary(t, cx) {
    const state = readReview(this.scope), { attempt } = state;
    const groups = threads(state.drafts);
    const drafts = groups.find(g => g.some(d => d.id === this.selected)) ?? groups[0] ?? [];
    const box = v_flex().size_full().gap(9).child(bar().child(this.sent ? 'Review submitted' : `Review · ${drafts.length} ${drafts.length === 1 ? 'comment' : 'comments'}`)
      .child(spacer()).when(!this.busy, el => el.child(button('close', 'Close', () => this.dismiss(), t))));
    if (this.sent) return box.child(wrap(`Submitted to ${this.sent}. ${this.mirrored ? 'Check the diff or Conversations for the reply.' : 'Read the answer in the original task.'} ${state.drafts.length ? 'Other comments remain saved.' : ''}`));
    if (!drafts.length) return box.child(wrap('No saved comments. Click or drag over lines to comment.'));
    if (this.busy || (attempt && !canRecover(attempt))) return box.child(wrap(attempt
      ? `Delivery to ${attempt.label || attempt.address} pending. Do not resend. After an interruption, wait two minutes before checking recovery.`
      : 'Rechecking code and agent before sending…'));
    if (attempt) return box.child(wrap(`May have been sent to ${attempt.label || attempt.address}. Check that conversation before retrying.`))
      .child(button('clear', 'I checked · unlock drafts', cx => {
        const latest = readReview(this.scope);
        if (latest.attempt?.id === attempt.id && canRecover(latest.attempt)) write(this.scope, { drafts: latest.drafts });
        this.check(cx);
      }, t));
    const changed = JSON.stringify(state) !== JSON.stringify(this.state);
    if (!changed) this.resolve(cx);
    const verified = !changed && this.checked;
    const text = formatReview(this.scope, drafts, verified?.quotes ?? {}, this.input.value());
    const target = this.target, choices = this.route?.choices ?? [];
    const followUp = Boolean(drafts[0].parent);
    const mirror = target?.binding && target.replies && canMirror(shared(replyKey(this.scope)) ?? []);
    const problem = followUp && !target && this.route ? (this.route.busy ? this.route.reason : 'Original conversation unavailable. Recheck or use the original terminal.') : !verified ? (changed || this.error ? 'Recheck drafts before sending.' : 'Checking code…')
      : verified.stale.length ? 'Outdated comments: remove and re-anchor before sending.'
      : sendProblem(text) || (!target && (this.route?.reason || 'Checking agents…'));
    return box.child(v_flex().id('summary').flex_1().min_h(0).gap(6).overflow_y_scrollbar()
      .when(groups.length > 1, el => el.child(bar().children(groups.map((g, i) => button('thread-' + i,
        `${g[0].origin?.label || 'Unassigned'} · ${i + 1} (${g.length})`, cx => {
          if (g === drafts) return;
          this.selected = g[0].id; this.check(cx);
        }, t, g === drafts)))))
      .children(drafts.map(d => h_flex().items_center().gap(6).child(v_flex().flex_1().min_w(0)
        .child(div().text_color(t.muted).truncate().child(`${verified?.stale.includes(d.id) ? 'Outdated · ' : ''}${label(d.file.path)} · ${describe(d.anchor)}`))
        .child(wrap(d.text))).child(button(d.id, 'Edit', () => editDraft(this.scope, d), t))))
      .when(followUp, el => el.child(wrap('Includes excerpts of the previous exchange. Use Preview to inspect.')))
      .child(bar().child(button('note', this.more ? 'Hide instructions' : '+ Instructions', cx => { this.more = !this.more; cx.notify(); }, t))
        .child(button('preview', this.show ? 'Hide preview' : 'Preview', cx => { this.show = !this.show; cx.notify(); }, t)))
      .when(Boolean(this.more || this.input.value()), el => el.child(Textarea.new(this.input).w_full().flex_none().p(8).rounded(6).border_1().border_color(t.muted).bg(t.raised)))
      .when(Boolean(this.show), el => el.child(wrap(text))))
      .when(Boolean(problem), el => el.child(wrap(problem)))
      .when(Boolean(target || drafts[0].origin?.label), el => el.child(wrap(target ? `To: ${target.label}` : `Original task: ${drafts[0].origin.label}`)))
      .when(Boolean(!problem && mirror), el => el.child(bar()
        .child(button('mirror', this.terminalOnly ? 'Terminal only' : 'Terminal + inline', cx => { this.terminalOnly = !this.terminalOnly; cx.notify(); }, t))
        .child(this.terminalOnly ? 'No local reply copy' : 'Saves comments and verified reply locally in plain text.')))
      .when(Boolean(!problem && !mirror && !target?.manual), el => el.child(wrap('Replies stay in the original terminal.')))
      .when(Boolean(!problem && target?.manual), el => el.child(wrap(
        target.pi ? `${target.label} · Pi bridge unavailable. Run /reload in Pi, then Recheck, or copy the review and paste it yourself.`
          : `${target.label} finished its turn. Check the agent prompt, then press ⌘V and Return. Drafts stay saved.`)))
      .when(Boolean(!followUp && !changed && !target && (this.choose || !drafts[0].origin?.agent)), el => el.child(pickerList('task-choices', 110, choices.map(a => button('to-' + a.address, a.label, cx => {
        if (this.busy || this.closed || !this.route?.choices.includes(a) || JSON.stringify(readReview(this.scope)) !== JSON.stringify(state)) return;
        const terms = terminals();
        if (![...recipients(this.scope, agents(), terms), ...handoffs(this.scope, agents(), terms)].some(t => t.identity === a.identity)) return this.check(cx);
        if (a.manual) { this.target = a; this.choose = false; cx.notify(); return; }
        const origin = { ...recipientStamp(a, terms), label: a.label, batch: drafts[0].id };
        write(this.scope, { drafts: state.drafts.map(d => drafts.includes(d) ? { ...d, origin } : d) });
        this.check(cx);
      }, t).flex_none()), 3)))
      .child(bar().child(button('copy', 'Copy', cx => {
        try { cx.write_to_clipboard(text); } catch (e) { this.error = String(e); }
        cx.notify();
      }, t)).child(spacer())
        .when(Boolean(!followUp && !target && drafts[0].origin?.agent && choices.length), el => el.child(button('change', 'Reassign…', cx => { this.choose = !this.choose; cx.notify(); }, t)))
        .when(Boolean(problem || target?.manual || this.error), el => el.child(button('check', 'Recheck', cx => this.check(cx), t)))
        .when(!problem && target?.manual, el => el.child(button('handoff', `Copy & go to ${target.name}`, cx => this.copyAndFocus(text, target, cx), t, true)))
        .when(!problem && !target?.manual, el => el.child(button('send', `Send to ${target.name}`, cx => this.send(text, target, cx), t, true))));
  }

  render(cx) {
    const t = theme();
    return v_flex().size_full().p(16).gap(8).bg(t.surface).text_size(13).text_color(t.foreground)
      .when(Boolean(this.error), el => el.child(wrap(this.error)))
      .child(this.options.compose ? this.composer(t) : this.summary(t, cx));
  }
}

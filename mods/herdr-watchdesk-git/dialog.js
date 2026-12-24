import { View, div } from 'gpui-kit';
import { h_flex, v_flex, Textarea, TextareaState } from 'gpui-base';
import { agents, closeOverlay, hc, openOverlay, props, run, setShared, shared, terminals, theme } from 'herdr';
import { bucket, describe, formatReview, updateDraft, validateDrafts } from './comments.js';
import { canRecover, deliver, handoffs, recipients, renew, resolveTargets, sendProblem } from './delivery.js';
import { exec, label, location } from './context.js';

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
    if (this.options.compose) return this.input.focus();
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
      return [a.address, a.status, a.tab, a.pane, a.seq, a.since, t?.turn, t?.foreground, t?.created_ms, t?.report?.session, t?.status, t?.report?.state, t?.labels?.['herdr.seen']];
    }));
    if (this.routingKey === key || this.busy || this.sent) return;
    this.routingKey = key;
    this.route = this.target = null;
    cx.spawn(async cx => {
      const route = await resolveTargets(exec, this.scope, list, terms, this.pinned);
      if (this.closed || this.routingKey !== key) return;
      this.route = route;
      this.pinned = route.preferred;
      this.target = route.target;
      cx.notify();
    });
  }

  check(cx) {
    const state = this.state = readReview(this.scope);
    this.checked = this.error = this.routingKey = null;
    if (!state.drafts.length) return;
    if (!state.attempt) this.resolve(cx);
    cx.notify();
    cx.spawn(async cx => {
      try {
        const result = await validateDrafts(exec, this.scope, state.drafts);
        if (this.state === state) this.checked = result;
      } catch (e) { if (this.state === state) this.error = String(e); }
      cx.notify();
    });
  }

  save(remove, cx) {
    if (this.closed) return;
    try {
      const { original, version, draftId } = this.options;
      const draft = original ?? { id: draftId, version, head: this.scope.head, file: this.scope.file };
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
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ok = await deliver({ exec, send: hc, targets: () => this.targets(),
          active: () => !this.closed && this.target === target && this.input.value() === note && location()?.space === this.scope.repo.space,
          read: () => readReview(this.scope), write: state => write(this.scope, state),
        }, this.scope, this.state, target, text, note);
        if (ok) this.sent = target.label;
      } catch (e) { this.error = String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  summary(t, cx) {
    const state = readReview(this.scope), { drafts, attempt } = state;
    const box = v_flex().size_full().gap(9).child(bar().child(`Review · ${drafts.length} ${drafts.length === 1 ? 'comment' : 'comments'}`)
      .child(spacer()).when(!this.busy, el => el.child(button('close', 'Close', () => this.dismiss(), t))));
    if (this.sent) return box.child(wrap(`Sent to ${this.sent}.`));
    if (!drafts.length) return box.child(wrap('No saved comments. Click or drag over lines to comment.'));
    if (this.busy || (attempt && !canRecover(attempt))) return box.child(wrap(attempt
      ? `Delivery to ${attempt.address} pending. Do not resend. After an interruption, wait two minutes before checking recovery.`
      : 'Rechecking code and agent before sending…'));
    if (attempt) return box.child(wrap(`May have been sent to ${attempt.address}. Check that conversation before retrying.`))
      .child(button('clear', 'I checked · unlock drafts', cx => {
        const latest = readReview(this.scope);
        if (latest.attempt?.id === attempt.id && canRecover(latest.attempt)) write(this.scope, { drafts: latest.drafts });
        this.check(cx);
      }, t));
    this.resolve(cx);
    const changed = JSON.stringify(state) !== JSON.stringify(this.state);
    const verified = !changed && this.checked;
    const text = formatReview(this.scope, drafts, verified?.quotes ?? {}, this.input.value());
    const target = this.target, choices = this.route?.choices ?? [];
    const problem = !verified ? (changed || this.error ? 'Recheck drafts before sending.' : 'Checking code…')
      : verified.stale.length ? 'Outdated comments: remove and re-anchor before sending.'
      : sendProblem(text) || (!target && (this.route?.reason || 'Checking agents…'));
    return box.child(v_flex().id('summary').flex_1().min_h(0).gap(6).overflow_y_scrollbar()
      .children(drafts.map(d => h_flex().items_center().gap(6).child(v_flex().flex_1().min_w(0)
        .child(div().text_color(t.muted).truncate().child(`${verified?.stale.includes(d.id) ? 'Outdated · ' : ''}${label(d.file.path)} · ${describe(d.anchor)}`))
        .child(wrap(d.text))).child(button(d.id, 'Edit', () => editDraft(this.scope, d), t))))
      .child(bar().child(button('note', this.more ? 'Hide instructions' : '+ Instructions', cx => { this.more = !this.more; cx.notify(); }, t))
        .child(button('preview', this.show ? 'Hide preview' : 'Preview', cx => { this.show = !this.show; cx.notify(); }, t)))
      .when(Boolean(this.more || this.input.value()), el => el.child(Textarea.new(this.input).w_full().p(8).rounded(6).bg(t.background)))
      .when(Boolean(this.show), el => el.child(wrap(text))))
      .when(Boolean(problem), el => el.child(wrap(problem)))
      .when(Boolean(!problem && target?.manual), el => el.child(wrap(
        target.pi ? `${target.label} · Pi bridge unavailable. Run /reload in Pi, then Recheck, or copy the review and paste it yourself.`
          : `${target.label} finished its turn. Check the agent prompt, then press ⌘V and Return. Drafts stay saved.`)))
      .when(Boolean(!target || this.choose), el => el.child(bar().children(choices.map(a => button('to-' + a.address, a.label, cx => {
        this.target = a; this.pinned = a.address; this.choose = false; cx.notify();
      }, t, target === a)))))
      .child(bar().child(button('copy', 'Copy', cx => {
        try { cx.write_to_clipboard(text); } catch (e) { this.error = String(e); }
        cx.notify();
      }, t)).child(spacer())
        .when(Boolean(target && choices.length > 1), el => el.child(button('change', 'Change agent', cx => { this.choose = !this.choose; cx.notify(); }, t)))
        .when(Boolean(problem || target?.manual || this.error), el => el.child(button('check', 'Recheck', cx => this.check(cx), t)))
        .when(!problem && target?.manual, el => el.child(button('handoff', `Copy & go to ${target.name}`, cx => this.copyAndFocus(text, target, cx), t, true)))
        .when(!problem && !target?.manual, el => el.child(button('send', `Send to ${target.label}`, cx => this.send(text, target, cx), t, true))));
  }

  render(cx) {
    const t = theme();
    return v_flex().size_full().p(16).gap(8).bg(t.surface).text_size(13).text_color(t.foreground)
      .when(Boolean(this.error), el => el.child(wrap(this.error)))
      .child(this.options.compose ? this.composer(t) : this.summary(t, cx));
  }
}

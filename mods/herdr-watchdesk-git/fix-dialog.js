import { div } from 'gpui-kit';
import { describeReviewer } from './presets.js';
import { h_flex, v_flex } from 'gpui-base';
import { agents, closeOverlay, hc, openOverlay, props, setShared, shared, terminals, theme } from 'herdr';
import { exec, location } from './context.js';
import { reviewKey } from './independent.js';
import { accepted, fixMessage, recipientStamp, requested, sameRecipient, sendFixes, verifyFixes, visibleText } from './fixes.js';
import { canRecover, handoffs, recipients, renew, resolveTargets, sendProblem } from './delivery.js';

const row = () => h_flex().items_center().gap(6).flex_wrap();
const wrap = text => div().whitespace_normal().child(text);
const button = (id, title, fn, t, primary = false) => div().id(id).rounded(5).px(8).py(5).cursor_pointer()
  .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
  .hover(s => s.opacity(0.8)).on_click((_, cx) => fn(cx)).child(title);

export function openFixes(data, job) {
  const scope = { repo: { ...data.repo, tab: job.origin?.tab ?? data.repo.tab, agent: job.origin?.agent ?? null }, branch: data.branch };
  openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true, width: 650, height: 0.85,
    props: { fixDialog: { scope, token: job.token } } });
}

export class FixDialog {
  init(cx) {
    const { scope, token } = props().fixDialog;
    this.scope = scope;
    this.key = reviewKey(scope);
    this.token = token;
    this.location = JSON.stringify(location());
    this.job = shared(this.key);
    if (this.job?.token !== token) return;
    this.ids = accepted(this.job).map(f => f.id);
    this.verify = this.job.reusable ? 'auto' : null;
    cx.timer.every(15000, cx => {
      const pending = shared(this.key)?.attempt;
      if (pending && this.busy) renew(this.store(), pending.id);
      cx.notify();
    });
    if (!this.job.attempt && !this.job.outdated && this.ids.length) this.check(cx);
  }

  store() {
    return { read: () => shared(this.key), write: next => setShared(this.key, next) };
  }

  async close() { this.closed = true; }

  check(cx) {
    if (this.busy || this.closed) return;
    const generation = this.generation = {};
    this.ready = this.error = this.route = this.target = null;
    cx.notify();
    if (!this.ids.length) return;
    const ids = [...this.ids];
    cx.spawn(async cx => {
      try {
        const [route] = await Promise.all([
          resolveTargets(exec, this.scope, agents(), terminals(), this.pinned),
          verifyFixes(exec, this.scope, this.job, ids),
        ]);
        if (this.closed || this.generation !== generation) return;
        this.route = sameRecipient(route, this.intended ?? this.job.origin, terminals());
        this.pinned = route.preferred;
        this.target = this.route.target;
        if (this.target) this.intended = recipientStamp(this.target, terminals());
        this.ready = true;
      } catch (e) { if (this.generation === generation) this.error = String(e); }
      cx.notify();
    });
  }

  send(target, text, cx) {
    if (!this.ready || this.busy || this.closed || this.target !== target || this.sent) return;
    const ids = [...this.ids];
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const ok = await sendFixes({ ...this.store(), exec, send: hc,
          active: () => !this.closed && this.target === target && JSON.stringify(location()) === this.location,
          targets: () => [...recipients(this.scope, agents(), terminals()), ...handoffs(this.scope, agents(), terminals())],
        }, this.scope, this.job, ids, target, text, this.verify);
        if (ok) this.sent = target.label;
      } catch (e) { this.error = String(e); this.ready = false; }
      finally { this.busy = false; cx.notify(); }
    });
  }

  recover(attempt, delivered) {
    const job = shared(this.key);
    if (this.busy || this.closed || job?.token !== this.token || job.attempt?.id !== attempt.id || !canRecover(job.attempt)) return;
    const { attempt: pending, ...rest } = job;
    setShared(this.key, delivered ? requested(rest, pending.ids, pending) : rest);
    if (!delivered && pending.baseline) exec.verifyFiles(this.scope.repo, pending.baseline, 'discard').catch(() => {});
    closeOverlay(props().overlay);
  }

  render() {
    const t = theme(), latest = shared(this.key);
    const box = v_flex().size_full().gap(9).p(16).bg(t.surface).text_size(13).text_color(t.foreground)
      .child(row().child('Request fixes').child(div().flex_1())
        .when(!this.busy, el => el.child(button('close', 'Close', () => closeOverlay(props().overlay), t))));
    if (this.sent) return box.child(wrap(`Delivered to ${this.sent}. This confirms receipt, not completion.`));
    if (latest?.token !== this.token) return box.child('Review replaced.');
    const attempt = latest.attempt;
    if (this.busy || (attempt && !canRecover(attempt))) return box.child(wrap(attempt
      ? `Delivery pending to ${attempt.address}. Do not resend. After an interruption wait two minutes before checking.`
      : 'Checking live files and recipient…'));
    if (attempt) return box.child(wrap(`Delivery uncertain. Check ${attempt.address} for findings ${attempt.ids.map(i => '#' + (i + 1)).join(', ')}. Nothing will be retried automatically.`))
      .child(row().child(button('received', 'I verified receipt', () => this.recover(attempt, true), t))
        .child(button('unlock', 'I verified no receipt · unlock', () => this.recover(attempt, false), t)));
    if (latest.outdated || JSON.stringify(latest) !== JSON.stringify(this.job) || JSON.stringify(location()) !== this.location) {
      return box.child(wrap('Review, decisions or workspace changed. Close and reopen from Git.'));
    }
    const target = this.target, choices = this.route?.choices ?? [];
    const text = this.ids.length ? fixMessage(this.job, this.ids) : '';
    const problem = !text ? 'Choose at least one accepted finding.' : this.error || sendProblem(text)?.replace('Use Copy instead.', 'Select fewer findings.') ||
      (!this.ready ? 'Checking files and recipient…' : !target ? this.route.reason : target.manual ? 'Direct delivery unavailable. Check the agent or reload the Pi companion, then Recheck.' : null);
    return box.child(wrap('Only checked findings authorize edits. Review the exact outgoing message below.'))
      .child(row().children(accepted(this.job).map(f => {
        const on = this.ids.includes(f.id);
        return button('issue-' + f.id, `${on ? '☑' : '☐'} #${f.id + 1}`, cx => {
          if (this.busy) return;
          this.ids = on ? this.ids.filter(id => id !== f.id) : [...this.ids, f.id];
          this.check(cx);
        }, t, on);
      })))
      .child(v_flex().id('fix-message').flex_1().min_h(0).overflow_y_scrollbar().p(8).bg(t.background).child(wrap(text)))
      .when(Boolean(this.job.reusable), el => el.child(row().child('Verification').children(
        [['auto', 'Once after Pi finishes'], ['manual', 'Manual'], [null, 'Off']].map(([mode, name]) =>
          button('verify-' + mode, name, cx => { this.verify = mode; cx.notify(); }, t, this.verify === mode)))))
      .when(Boolean(this.verify), el => el.child(wrap(`Caches full approved files locally (unencrypted, may contain secrets). ${this.verify === 'auto' && target?.pi ? 'One paid check sends changes and context from those paths, including other writers’ edits, plus approved findings' : 'Verify now will preview changes before sending'} to ${describeReviewer(this.job.reviewer)}.`)))
      .when(Boolean(target), el => el.child(wrap(`To: ${visibleText(target.label)}`)))
      .when(Boolean(problem), el => el.child(wrap(problem)))
      .when(!target || choices.length > 1, el => el.child(row().children(choices.map(a => button('recipient-' + a.address, visibleText(a.label), cx => {
        this.target = a; this.pinned = a.address; this.intended = recipientStamp(a, terminals()); cx.notify();
      }, t, a === target)))))
      .child(row().child(button('check', 'Recheck', cx => this.check(cx), t)).child(div().flex_1())
        .when(!problem, el => el.child(button('send', `Send ${this.ids.length} ${this.ids.length === 1 ? 'fix' : 'fixes'} to ${target.name}`, cx => this.send(target, text, cx), t, true))));
  }
}

import { div } from 'gpui-kit';
import { v_flex, h_flex } from 'gpui-base';
import { agents, appHome, closeOverlay, openOverlay, panes, props, readTextFile, run, setShared, shared, terminals, writeTextFile } from 'herdr';
import { accepted, reviewerPane, reviewOrigin, visibleText } from './fixes.js';
import { openFixes } from './fix-dialog.js';
import { Verification } from './verification-ui.js';
import { reportBlocks } from './verification.js';
import { capture, current, pathKey, reviewKey } from './independent.js';
import { exec, label, location, visible } from './context.js';
import { targetKey } from './comparisons.js';
import { ScopePicker } from './scopes.js';
import { profile, describeReviewer } from './presets.js';
import { reviewerFor, settings } from './reviewer-settings.js';
import { savePoint, savedPoint } from './checkpoints.js';

const script = () => `${appHome()}/mods/herdr-watchdesk-git/review_task.py`;
const directory = token => `${appHome()}/cache/watchdesk-independent/${token}`;
const valid = id => /^[a-f0-9]{32}$/.test(id);
const taskName = id => `Review · ${id.slice(0, 8)}`;
const action = (name, fn, t, primary = false) => div().id(name).rounded(5).px(8).py(5).cursor_pointer()
  .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground)
  .hover(s => s.opacity(0.8)).on_click((_, cx) => fn(cx)).child(name);
const line = () => h_flex().items_center().gap(5).flex_wrap();
const wrap = s => div().whitespace_normal().child(s);
const colors = { high: '#ee7777', medium: '#e2a05b', low: '#82aaff' };
const verificationError = 'Could not verify the review snapshot. Refresh Git.';
const pending = job => ['starting', 'running'].includes(job?.state);

async function control(data, command, ...args) {
  const r = await exec('/usr/bin/python3', ['-I', '-B', script(), command, ...args], { cwd: data.repo.cwd, on: null, timeout: 5000 });
  if (r.code !== 0) throw new Error('Review cache unavailable.');
  return r.stdout.trim();
}

const taskFor = (job, space) => reviewerPane(job, space, panes(), terminals(), script());
function discuss(job, space, overlay, parent) {
  const task = taskFor(job, space);
  if (!task || location()?.space !== space) return;
  if (overlay) closeOverlay(overlay);
  if (parent) closeOverlay(parent);
  run('layout.select', { stack: 'review-stack', child: 'main' });
  run('tab.select', { id: task.tab });
  run('pane.focus', { pane: task.pane });
}

export function inspectFinding(data, finding) {
  const key = reviewKey(data), job = shared(key);
  if (!job || job.findings?.[finding.id]?.title !== finding.title) return;
  openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true, width: 560, height: 340,
    props: { finding: { key, token: job.token, id: finding.id, space: data.repo.space, parent: props()?.overlay } } });
}

export function outgoingView({ outgoing, overlay, issues, report }, t) {
  return v_flex().size_full().p(14).gap(8).bg(t.surface).text_color(t.foreground).text_size(13)
    .child(line().child(report ? 'Verification · approved paths only' : 'Outgoing changes · frozen snapshot').child(div().flex_1())
      .child(action('Close', () => closeOverlay(overlay), t)))
    .child(v_flex().id('outgoing').flex_1().min_h(0).overflow_y_scrollbar().gap(10)
      .children((issues ?? []).map(issue => {
        const d = report?.decisions.find(row => row.number === issue.number);
        return wrap(visibleText(`#${issue.number} · ${issue.path} · ${issue.location} · ${issue.title}\n${d ? d.status + ': ' + d.detail : issue.detail}`));
      }))
      .children(outgoing.map((f, i) => v_flex().flex_none().gap(5)
        .child(wrap(`${i} · ${f.group} · ${f.path}`).text_color(t.accent))
        .children((report ? reportBlocks(f, report.findings.filter(item => item.file === i)) : [{ text: f.diff }]).map(({ text, finding }) =>
          finding ? wrap(visibleText(`New #${finding.id + 1} · ${finding.severity} · ${finding.title}\n${finding.detail}`)).bg(t.raised).p(8)
            : wrap(text).font_family('Menlo').text_size(12))))));
}

export function findingView({ finding: { key, token, id, space, parent }, overlay }, t) {
  const job = shared(key), f = job?.token === token && job.findings?.[id];
  const close = () => closeOverlay(overlay);
  const box = v_flex().size_full().p(16).gap(10).bg(t.surface).text_color(t.foreground).text_size(13);
  if (!f) return box.child('Review replaced.').child(action('Close', close, t));
  const file = job.manifest[f.file];
  const verdict = job.verification?.state === 'complete' && job.verification.decisions.find(d => d.number === id + 1);
  const decide = decision => () => {
    const latest = shared(key);
    if (latest?.token !== token || latest.outdated || latest.attempt || latest.findings[id]?.request) return;
    const findings = latest.findings.map(row => row.id === id ? { ...row, decision } : row);
    setShared(key, { ...latest, findings });
    close();
  };
  return box.child(wrap(visibleText(`${label(file.path)} · ${file.group} · ${f.unplaced ? 'Line could not be matched' : f.anchor || 'Whole file'}`)))
    .child(wrap(visibleText(`${f.severity.toUpperCase()} · ${f.title}`)).text_color(colors[f.severity]))
    .child(v_flex().id('finding-body').flex_1().min_h(0).overflow_y_scrollbar().child(wrap(visibleText(f.detail))))
    .when(Boolean(taskFor(job, space)), el => el.child(line().child(action(`Discuss #${id + 1}`, () => discuss(job, space, overlay, parent), t))
      .child(wrap(`Ask about #${id + 1} in the reviewer task.`))))
    .child(wrap(verdict ? `Verification · ${verdict.status}` : f.request ? `Fix requested · ${f.request.address}. No current verdict.` : job.outdated ? 'Outdated snapshot' : 'Decisions are local. Nothing is sent or edited.').text_color(t.muted))
    .child(line().child(action('Close', close, t)).child(div().flex_1())
      .when(!job.outdated && !job.attempt && !f.request, el => el.child(action(f.decision === 'dismissed' ? 'Undo dismissal' : 'Dismiss', decide(f.decision === 'dismissed' ? null : 'dismissed'), t))
        .child(action(f.decision === 'accepted' ? 'Undo acceptance' : 'Accept', decide(f.decision === 'accepted' ? null : 'accepted'), t, true))));
}

export class Jobs {
  reset() {
    this.picker = this.prepared = this.error = this.checking = null; this.save = this.show = false;
    this.verifier = new Verification(control, directory, script, taskFor);
  }

  async poll(data, cx) {
    if (!data || data.repo.on != null || !data.summary) return;
    const key = reviewKey(data), job = shared(key);
    if (!valid(job?.token) || this.checking || job.attempt || job.state === 'failed') return;
    if (job.verification) await this.verifier.poll(data, job, cx);
    if (job.outdated || this.checking) return;
    const check = this.checking = {};
    try {
      let update = {};
      if (pending(job)) {
        const raw = await readTextFile(`${directory(job.token)}/result.json`);
        const result = raw && JSON.parse(raw);
        if (result?.state === 'complete' && Array.isArray(result.findings)) {
          update = { state: 'complete', digest: result.digest, findings: result.findings, reusable: result.reusable === true };
        } else if (result?.state === 'failed' || (!result && Date.now() - job.at > 30000)) {
          update = { state: 'failed', error: result?.error || 'Review interrupted or incomplete. Check the reviewer task.' };
        } else if (result?.state === 'running') {
          // Wall time advances during system sleep. The live helper owns its monotonic deadline.
          if (await control(data, 'alive', job.token) === 'missing') {
            update = { state: 'failed', error: 'Reviewer stopped. No verdict.' };
          } else update.state = 'running';
        }
      }
      if ((update.state || job.state) === 'complete') {
        update.outdated = !await current(exec, data, job);
      }
      if (this.checking !== check) return;
      if (this.error === verificationError) { this.error = null; cx.notify(); }
      const latest = shared(key);
      if (job.token === latest?.token && !latest.attempt && Object.keys(update).some(k => latest[k] !== update[k])) {
        setShared(key, { ...latest, ...update });
        if (update.findings) this.show = true;
        cx.notify();
      }
    } catch { if (this.checking === check) { this.error = verificationError; cx.notify(); } }
    finally { if (this.checking === check) this.checking = null; }
  }

  cancel(data, job, cx) {
    if (!pending(job) || !valid(job.token)) return;
    cx.spawn(async cx => {
      try {
        await control(data, 'cancel', job.token);
        await this.poll(data, cx);
      } catch { this.error = 'Could not cancel. Check the reviewer task.'; cx.notify(); }
    });
  }

  start(view, cx) {
    const data = view.data;
    if (this.busy || !data || !visible() || view.key !== JSON.stringify(location())) return;
    const key = reviewKey(data), prior = shared(key);
    if (pending(prior) || prior?.attempt || prior?.verification) return;
    const picker = this.picker;
    if (!picker || picker.key !== key) return;
    const active = () => this.picker === picker && visible() && view.key === JSON.stringify(location()) && view.data &&
      reviewKey(view.data) === key && JSON.stringify(shared(key)) === JSON.stringify(prior);
    this.busy = true;
    this.error = null;
    const prepared = this.prepared;
    this.prepared = null;
    cx.notify();
    cx.spawn(async cx => {
      let token;
      try {
        const reviewer = profile(reviewerFor(data));
        const snapshot = prepared || await capture(exec, data, picker.choice());
        if (!active()) return;
        if (!prepared) {
          const origin = await reviewOrigin(exec, data.repo, agents(), terminals());
          if (active()) this.prepared = { ...snapshot, reviewer, origin };
          return;
        }
        if (JSON.stringify(reviewer) !== JSON.stringify(snapshot.reviewer)) throw new Error('Reviewer changed. Check the scope again.');
        if (!await current(exec, data, snapshot.job)) throw new Error('Changes moved. Capture a fresh review.');
        if (!active()) return;
        if (prepared && this.save && !snapshot.job.history && !snapshot.job.selected && !data.repo.checkpoint) {
          this.save = false;
          await savePoint(data, false);
          if (!active()) return;
          if (!await current(exec, data, snapshot.job)) throw new Error('Changes moved. Checkpoint saved but review not started.');
        }
        if (!active()) return;
        token = await control(data, 'prepare');
        if (!valid(token)) throw new Error('Could not prepare the review.');
        await writeTextFile(`${directory(token)}/input.json`, JSON.stringify({ files: snapshot.files, reviewer }), null);
        if (!active()) return;
        if (JSON.stringify(profile(reviewerFor(data))) !== JSON.stringify(reviewer)) throw new Error('Reviewer changed. Check the scope again.');
        const job = { ...snapshot.job, origin: snapshot.origin, reviewer: { model: reviewer.model, effort: reviewer.effort, instructions: reviewer.instructions }, at: Date.now(), token, state: 'starting', findings: [] };
        setShared(key, job);
        try {
          run('tab.new', { name: taskName(token), space: data.repo.space, focus: false, folder: directory(token),
            argv: ['/usr/bin/python3', '-I', '-B', script(), 'run', token] });
        } catch (error) { setShared(key, prior ?? null); throw error; }
        token = null;
        this.picker = null;
        this.show = false;
        if (job.history?.ref) setShared(targetKey(data), job.history.ref);
        if (prior && valid(prior.token)) await control(data, 'discard', prior.token).catch(() => {});
      } catch (e) { this.error = String(e); }
      finally {
        if (valid(token)) await control(data, 'discard', token).catch(() => {});
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(view, t) {
    const data = view.data, job = shared(reviewKey(data));
    const box = v_flex().px(7).gap(5).text_size(12);
    if (this.picker && this.picker.key !== reviewKey(data)) this.reset();
    if (job?.attempt) return box.child(wrap(`Check fix delivery to ${job.attempt.address} before continuing.`))
      .child(line().child(action('Check delivery', () => openFixes(data, job), t)));
    if (this.busy) return box.child('Checking comparison…');
    if (this.error) box.child(wrap(this.error));
    if (this.prepared) {
      const { files, job: plan, reviewer } = this.prepared;
      const size = files.reduce((sum, f) => sum + f.diff.length, 0);
      box.child(wrap(plan.title));
      if (plan.history) {
        const h = plan.history;
        box.child(wrap(`${h.base?.slice(0, 10) ?? 'Empty tree'} → ${h.tip.slice(0, 10)} · ${data.summary.count} uncommitted files excluded`));
      } else if (!plan.selected && !data.repo.checkpoint && !savedPoint(data)) {
        box.child(line().child(action(`${this.save ? '☑' : '☐'} Save review checkpoint`, cx => { this.save = !this.save; cx.notify(); }, t)));
        if (this.save) box.child(wrap('Caches all changed and untracked files locally, including excluded files and possible secrets.'));
      }
      box.child(wrap(describeReviewer(reviewer)).text_color(t.accent));
      if (reviewer.instructions) box.child(v_flex().id('review-instructions').max_h(78).overflow_y_scrollbar()
        .child(wrap('Instructions: ' + reviewer.instructions)));
      return box.child(wrap(`Send ${files.length} ${files.length === 1 ? 'diff' : 'diffs'} · ${size.toLocaleString()} chars?`))
        .child(wrap(plan.history ? 'Committed diff and context only. Check for secrets. No tools.' : 'May include untracked text and context. Check for secrets. No tools.'))
        .child(v_flex().id('scope-list').max_h(100).overflow_y_scrollbar()
          .children(files.map(f => wrap(`${f.group} · ${label(f.path)}`)))
          .children(plan.skipped.map(path => wrap(`Excluded · ${label(path)}`).text_color(t.muted))))
        .when(Boolean(job), el => el.child(wrap('Replaces the current findings and decisions.')))
        .child(line().child(action('Preview', () => openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true,
          width: 0.85, height: 0.85, props: { outgoing: files.map(({ group, path, diff }) => ({ group, path, diff })) } }), t))
          .child(action('Back', cx => { this.save = false; this.prepared = null; cx.notify(); }, t))
          .child(action('Start review', cx => this.start(view, cx), t, true)));
    }
    if (job?.verification) {
      box.child(this.verifier.render(data, job, t, action));
      const owner = taskFor(job, data.repo.space) ? job : { token: job.verification.run };
      if (owner.token && taskFor(owner, data.repo.space)) box.child(line().child(action('Open reviewer', () => discuss(owner, data.repo.space), t)));
      return box;
    }
    if (!pending(job) && this.picker) return box.child(wrap(describeReviewer(reviewerFor(data))))
      .child(line().child(action('Change reviewer…', () => settings(data), t))).child(this.picker.render(view, t, action));
    if (!pending(job)) box.child(line().child(action(job ? 'New review…' : 'AI review…', cx => {
      this.reset(); this.picker = new ScopePicker(data); cx.notify();
    }, t)).child(action('Reviewer…', () => settings(data), t)));
    if (job?.reviewer) box.child(wrap(describeReviewer(job.reviewer)).text_color(t.muted));
    if (!job) return box;
    const task = taskFor(job, data.repo.space);
    if (pending(job)) box.child(line().child('Reviewing frozen changes…').child(action('Cancel', cx => this.cancel(data, job, cx), t)));
    if (job.state === 'failed') box.child(wrap(job.error));
    if (task) box.child(line().child(action('Open reviewer', () => discuss(job, data.repo.space), t)));
    if (job.state !== 'complete') return box;
    const count = job.findings.length, approved = accepted(job).length, sent = job.findings.filter(f => f.request).length;
    if (approved && !job.outdated) box.child(line().child(action(`Send fixes… · ${approved}`, () => openFixes(data, job), t, true)));
    if (sent) box.child(wrap(`${sent} requested · not yet verified`));
    if (job.title) box.child(wrap(job.title));
    if (job.history && job.outdated) box.child(wrap('Source or target changed. Start a new review.'));
    const summary = job.outdated ? 'Outdated review' : `${count} ${count === 1 ? 'finding' : 'findings'} · ${job.manifest.length} ${job.manifest.length === 1 ? 'diff' : 'diffs'}`;
    return box.child(line().child(action(`${this.show ? '⌄' : '›'} ${summary}`, cx => { this.show = !this.show; cx.notify(); }, t))
      .when(Boolean(job.skipped.length), el => el.child(`${job.skipped.length} excluded`)))
      .when(this.show && !!job.history && !job.outdated, el => el.child(line().child(action('Browse comparison', cx => view.open(job.manifest[0], cx, null, job), t))))
      .when(this.show && !!count, el => el.child(v_flex().id('findings').max_h(156).overflow_y_scrollbar().gap(3)
        .children(job.findings.map(f => {
          const item = job.manifest[f.file];
          const file = job.history ? item : data.files.find(entry => pathKey(entry) === pathKey(item));
          return h_flex().id('result-' + f.id).items_center().gap(4).px(4).py(5).rounded(5).hover(s => s.bg(t.hover))
            .child(div().flex_1().min_w(0).truncate().cursor_pointer().tooltip(label(item.path) + ' · ' + f.title)
              .text_color(f.decision ? t.muted : colors[f.severity]).on_click(() => inspectFinding(data, f))
              .child(`#${f.id + 1} ${f.request ? 'requested' : f.decision ?? f.severity} · ${visibleText(f.title)}`))
            .when(Boolean(file && !job.outdated), row => row.child(action('Diff', cx => view.open(file, cx, f.id, job), t).id('diff-' + f.id)));
        }))));
  }
}

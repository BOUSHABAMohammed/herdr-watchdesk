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
import { button, closeButton, iconButton, note as wrap, section } from './ui.js';
import { pickerList } from './picker-list.js';
import { profile, describeReviewer } from './presets.js';
import { reviewerFor, settings } from './reviewer-settings.js';
import { savePoint, savedPoint } from './checkpoints.js';

const script = () => `${appHome()}/mods/herdr-watchdesk-git/review_task.py`;
const directory = token => `${appHome()}/cache/watchdesk-independent/${token}`;
const valid = id => /^[a-f0-9]{32}$/.test(id);
const taskName = id => `Review · ${id.slice(0, 8)}`;
const action = (name, fn, t, primary = false, icon) => button(name, name, fn, t, { kind: primary ? 'primary' : 'secondary', icon });
const line = () => h_flex().items_center().gap(5).flex_wrap();

function scopeRow(id, path, group, t, excluded = false, reason = 'excluded') {
  const full = label(path), split = full.lastIndexOf('/') + 1;
  const hint = group ? `${group} · ${full}` : full;
  return h_flex().id(id).flex_none().h(24).px(4).min_w(0).items_center().gap(6).tooltip(hint).accessibility_label(hint)
    .when(Boolean(group && !excluded), el => el.child(section(group, t).flex_none()))
    .child(div().min_w(0).truncate().text_color(excluded ? t.muted : t.foreground).child(full.slice(split)))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.muted).child(full.slice(0, split)))
    .when(excluded, el => el.child(section(reason, t).flex_none()));
}
const colors = { high: '#ee7777', medium: '#e2a05b', low: '#82aaff' };
const verificationError = 'Could not verify the review snapshot. Refresh Git.';
// Leave room in Herdr's 1 MiB value for job state, decisions and verification.
export function reportBudget(job, reviewer, origin) {
  const json = JSON.stringify({ ...job, reviewer, origin });
  const bytes = encodeURIComponent(json).replace(/%../g, '.').length;
  return 768 * 1024 - bytes;
}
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
      .child(closeButton(() => closeOverlay(overlay), t)))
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

// A stale snapshot can still contain decisions worth preserving, but none are actionable.
function outstanding(job) {
  const open = job.findings.filter(f => !f.decision && !f.request).length;
  const unsent = accepted(job).length;
  return [open && `${open} undecided`, unsent && `${unsent} accepted but unsent`].filter(Boolean).join(', ');
}

function replacementWarning(job) {
  if (!job) return '';
  if (!job.outdated || job.state !== 'complete') return 'Replaces the current findings and decisions.';
  const remaining = outstanding(job);
  return remaining ? `Replaces last review: ${remaining}.` : '';
}

export function undecided(job) {
  if (job.state !== 'complete' || job.outdated || job.attempt || job.verification) return [];
  return job.findings.filter(f => !f.decision && !f.request);
}

function decisionButtons(key, job, f, t, finish) {
  const row = line();
  if (job.outdated || job.attempt || f.request) return row;
  const decide = decision => cx => {
    const latest = shared(key);
    if (!latest || latest.token !== job.token || latest.outdated || latest.attempt || latest.findings[f.id]?.request) return;
    const findings = latest.findings.map(item => item.id === f.id ? { ...item, decision } : item);
    setShared(key, { ...latest, findings });
    finish(cx);
  };
  return row.child(button('finding-dismiss', f.decision === 'dismissed' ? 'Undo dismissal' : 'Dismiss',
    decide(f.decision === 'dismissed' ? null : 'dismissed'), t))
    .child(button('finding-accept', f.decision === 'accepted' ? 'Undo acceptance' : 'Accept',
      decide(f.decision === 'accepted' ? null : 'accepted'), t, { kind: 'primary' }));
}

// Virtual rows cannot own handlers. Dock real controls outside the scrolling list.
export function findingControls(view, t) {
  const data = view.selection, key = reviewKey(data), job = shared(key);
  const f = job?.findings?.[view.inspected?.id];
  if (!f || job.token !== view.inspected.token || job.outdated || !view.rows.some(row => row.finding?.id === f.id)) return div();
  const space = data.repo.space;
  const open = undecided(job).filter(other => other.file === f.file && other.id !== f.id);
  const next = open.find(other => other.id > f.id) ?? open[0];
  return v_flex().flex_none().p(10).gap(6).bg(t.surface).border_t(1).border_color(t.border)
    .child(line().child(div().flex_1().min_w(0).truncate().text_color(colors[f.severity])
      .child(visibleText(`#${f.id + 1} · ${f.request ? 'requested' : f.decision ?? f.severity} · ${f.title}`)))
      .child(iconButton('hide-finding', '✕', cx => { view.inspected = null; cx.notify(); }, t, 'Hide finding controls')))
    .child(line().child(decisionButtons(key, job, f, t, cx => cx.notify()))
      .child(action('Details', () => inspectFinding(data, f), t, false, 'preview'))
      .when(Boolean(taskFor(job, space)), el => el.child(action('Discuss with reviewer', () => discuss(job, space, props()?.overlay), t, false, 'chat')))
      .when(Boolean(next), el => el.child(action('Next undecided', cx => view.inspect(next, cx), t))))
    .child(section('Decisions are local. Use Preview fixes in Git to request edits.', t));
}

export function findingView({ finding: { key, token, id, space, parent }, overlay }, t, navigate) {
  const job = shared(key), f = job?.token === token && job.findings?.[id];
  const close = () => closeOverlay(overlay);
  const box = v_flex().size_full().p(16).gap(10).bg(t.surface).text_color(t.foreground).text_size(13);
  box.child(line().child(f ? `Finding #${id + 1}` : 'Review replaced.').child(div().flex_1()).child(closeButton(close, t)));
  if (!f) return box;
  const file = job.manifest[f.file];
  const open = undecided(job);
  const next = open.find(row => row.id > id) ?? open.find(row => row.id < id);
  const verdict = job.verification?.state === 'complete' && job.verification.decisions.find(d => d.number === id + 1);
  return box.child(wrap(visibleText(`${label(file.path)} · ${file.group} · ${f.unplaced ? 'Line could not be matched' : f.anchor || 'Whole file'}`)))
    .child(wrap(visibleText(`${f.severity.toUpperCase()} · ${f.title}`)).text_color(colors[f.severity]))
    .child(v_flex().id('finding-body-' + id).flex_1().min_h(0).overflow_y_scrollbar().child(wrap(visibleText(f.detail))))
    .when(!job.outdated && Boolean(taskFor(job, space)), el => el.child(line().child(action(`Discuss #${id + 1} with reviewer`, () => discuss(job, space, overlay, parent), t, false, 'chat'))))
    .child(wrap(verdict ? `Verification · ${verdict.status}` : f.request ? `Fix requested · ${f.request.address}. No current verdict.` : job.outdated ? 'Outdated snapshot' : 'Decisions are local. Nothing is sent or edited.').text_color(t.muted))
    .child(line().when(Boolean(next && navigate), el => el.child(action('Next undecided', cx => navigate(next.id, cx), t)))
      .child(div().flex_1()).child(decisionButtons(key, job, f, t, close)));
}

export class Jobs {
  reset() {
    this.picker = this.prepared = this.error = this.checking = this.expanded = null;
    this.save = false;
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
          } else { update.state = 'running'; update.batch = result.batch; }
        }
      }
      if ((update.state || job.state) === 'complete') {
        update.outdated = !await current(exec, data, job, { polling: true });
      }
      if (this.checking !== check) return;
      if (this.error === verificationError) { this.error = null; cx.notify(); }
      const latest = shared(key);
      if (job.token === latest?.token && !latest.attempt && Object.keys(update).some(k => latest[k] !== update[k])) {
        try { setShared(key, { ...latest, ...update }); }
        catch (error) {
          if (update.state !== 'complete' || !pending(latest)) throw error;
          setShared(key, { token: latest.token, state: 'failed', error: 'Could not store findings. See the reviewer terminal.' });
        }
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
    this.busy = this.prepared ? 'Starting reviewer…' : 'Checking comparison…';
    this.error = null;
    const prepared = this.prepared;
    const choice = prepared ? null : picker.choice();
    this.prepared = null;
    cx.notify();
    cx.spawn(async cx => {
      let token;
      try {
        const reviewer = profile(reviewerFor(data));
        const snapshot = prepared || await capture(exec, data, choice);
        if (!active()) return;
        if (!prepared) {
          const origin = await reviewOrigin(exec, data.repo, agents(), terminals());
          if (active()) this.prepared = { ...snapshot, reviewer, origin, budget: reportBudget(snapshot.job, reviewer, origin) };
          return;
        }
        if (snapshot.budget < 65536) throw new Error('Review metadata too large. Select fewer paths.');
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
        await writeTextFile(`${directory(token)}/input.json`, JSON.stringify({ batches: snapshot.requests, reviewer, reportBudget: snapshot.budget }), null);
        if (!active()) return;
        if (JSON.stringify(profile(reviewerFor(data))) !== JSON.stringify(reviewer)) throw new Error('Reviewer changed. Check the scope again.');
        const job = { ...snapshot.job, origin: snapshot.origin, reviewer: { ...reviewer }, at: Date.now(), token, state: 'starting', findings: [] };
        setShared(key, job);
        try {
          run('tab.new', { name: `${taskName(token)} · ${describeReviewer(reviewer).split(' · ')[0]}`, space: data.repo.space, focus: false, folder: directory(token),
            argv: ['/usr/bin/python3', '-I', '-B', script(), 'run', token] });
        } catch (error) { setShared(key, prior ?? null); throw error; }
        token = null;
        this.picker = null;
        this.expanded = null;
        if (job.history?.ref) setShared(targetKey(data), job.history.ref);
        if (prior && valid(prior.token)) await control(data, 'discard', prior.token).catch(() => {});
      } catch (e) {
        this.error = String(e);
      } finally {
        if (valid(token)) await control(data, 'discard', token).catch(() => {});
        this.busy = false;
        cx.notify();
      }
    });
  }

  render(view, t) {
    const data = view.data, job = shared(reviewKey(data));
    const box = v_flex().px(8).gap(6).text_size(13);
    if (this.picker && this.picker.key !== reviewKey(data)) this.reset();
    if (this.picker || this.prepared || pending(job) || job?.state === 'failed' || job?.attempt || job?.verification) box.child(section('AI review', t));
    if (job?.attempt) return box.child(wrap(`Check fix delivery to ${job.attempt.address} before continuing.`))
      .child(line().child(action('Check delivery', () => openFixes(data, job), t)));
    if (this.busy) return box.child(this.busy);
    if (this.error) box.child(wrap(this.error));
    if (this.prepared) {
      const prepared = this.prepared;
      const { files, job: plan, reviewer, scope, requests, unsupported = [] } = prepared;
      const page = prepared.page ?? 0, batch = prepared.batch ?? 0;
      const navigation = (key, name, index, total) => line()
        .when(index > 0, el => el.child(action(`Previous ${name}`, cx => { prepared[key]--; cx.notify(); }, t)))
        .child(`${index + 1}/${total}`)
        .when(index + 1 < total, el => el.child(action(`Next ${name}`, cx => { prepared[key] = index + 1; cx.notify(); }, t)));
      const size = files.reduce((sum, f) => sum + f.diff.length, 0);
      const count = `${files.length} ${files.length === 1 ? 'diff' : 'diffs'}`;
      const card = v_flex().min_w(0).p(10).gap(7).rounded(7).border_1().border_color(t.border).bg(t.surface).child(wrap(plan.title).text_size(13));
      if (plan.history) {
        const h = plan.history;
        const dirty = data.summary.count;
        card.child(section(`${h.base?.slice(0, 10) ?? 'Empty tree'} → ${h.tip.slice(0, 10)}${dirty ? ` · ${dirty} uncommitted excluded` : ''}`, t));
      } else if (!plan.selected && !data.repo.checkpoint && !savedPoint(data)) {
        card.child(line().child(action(`${this.save ? '☑' : '☐'} Save review checkpoint`, cx => { this.save = !this.save; cx.notify(); }, t).bg(t.background)));
        if (this.save) card.child(wrap('Caches all changed and untracked files locally, including excluded files and possible secrets.'));
      }
      card.child(wrap(describeReviewer(reviewer)).text_color(t.accent));
      if (reviewer.instructions) card.child(pickerList('review-instructions', 78, [wrap('Instructions: ' + reviewer.instructions).flex_none()]));
      card.child(section(plan.batchCount > 1 ? `${plan.batchCount} separate reviewer requests. Each may incur charges. Cross-batch issues may be missed.`
        : '1 reviewer request · May incur charges.', t));
      if (unsupported.length) card.child(wrap(`${unsupported.length} excluded by preview limits: 1M chars, 20,000 lines, 8,000 chars per line.`));
      const total = files.length + plan.skipped.length;
      if (total > 100) card.child(navigation('page', 'page', page, Math.ceil(total / 100)));
      if (scope && !this.picker.subset) card.child(line().child(action('Choose files…', cx => {
        this.picker.narrow(scope, this.picker.choice()); this.prepared = null; cx.notify();
      }, t)));
      const warning = plan.history ? 'Committed diff and context only.' : 'May include untracked text and context.';
      const replacement = replacementWarning(job);
      card.child(section(`Files · ${count} · ${String(size).replace(/\B(?=(\d{3})+(?!\d))/g, ',')} chars${plan.skipped.length ? ` · ${plan.skipped.length} excluded` : ''}`, t))
        .child(pickerList('scope-list', 130, [
          ...files.slice(page * 100, page * 100 + 100).map((f, i) => scopeRow('scope-' + i, f.path, f.group === (plan.history?.title ?? plan.title) ? '' : f.group, t)),
          ...plan.skipped.slice(Math.max(0, page * 100 - files.length), Math.max(0, page * 100 + 100 - files.length))
            .map((path, i) => scopeRow('excluded-' + i, path, 'Excluded', t, true, unsupported.includes(path) ? 'preview limit' : 'excluded')),
        ]).bg(t.background).rounded(5))
        .child(wrap(`⚠ Send ${count}? ${warning} Check for secrets. No tools.`).text_color(colors.medium))
        .when(Boolean(replacement), el => el.child(wrap(replacement)));
      if (plan.batchCount > 1) card.child(navigation('batch', 'batch', batch, plan.batchCount));
      return box.child(card).child(line().child(action('Back', cx => { this.save = false; this.prepared = null; cx.notify(); }, t))
          .child(div().flex_1()).child(action(plan.batchCount > 1 ? `Preview batch ${batch + 1}` : 'Preview', () => openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true,
          width: 0.85, height: 0.85, props: { outgoing: (requests?.[batch] ?? files).map(({ group, path, diff }) => ({ group, path, diff })) } }), t))
        ).child(prepared.budget < 65536 ? wrap('Review metadata too large. Select fewer paths.')
          : action(`Start review · ${count}`, cx => this.start(view, cx), t, true, 'play').w_full());
    }
    if (job?.verification) {
      box.child(this.verifier.render(data, job, t, action));
      const owner = taskFor(job, data.repo.space) ? job : { token: job.verification.run };
      if (owner.token && taskFor(owner, data.repo.space)) box.child(line().child(action('Open reviewer', () => discuss(owner, data.repo.space), t)));
      return box;
    }
    if (!pending(job) && this.picker) return box
      .child(section('Read-only review. You’ll see the files before anything is sent.', t))
      .child(wrap(describeReviewer(reviewerFor(data))))
      .child(line().child(action('Change reviewer…', () => settings(data), t))).child(this.picker.render(view, t, action));
    const complete = job?.state === 'complete';
    const count = complete ? job.findings.length : 0;
    // Keep an open report readable if the comparison changes mid-triage.
    const expanded = complete && this.expanded === job.token;
    const details = complete ? `${job.manifest.length} ${job.manifest.length === 1 ? 'diff' : 'diffs'}${job.batchCount > 1 ? ` · ${job.batchCount} batches` : ''}${job.skipped.length ? ` · ${job.skipped.length} excluded` : ''}` : '';
    const partial = complete && (job.skipped.length || job.selected || (job.history && job.title && job.title !== job.history.title));
    if (!pending(job)) {
      const tools = line().child(button('AI review…', 'AI review…', cx => {
        this.reset(); this.picker = new ScopePicker(data); cx.notify();
      }, t, { kind: 'primary', tip: `Choose changes and reviewer · ${describeReviewer(reviewerFor(data))}` }));
      let history;
      if (complete && (!job.outdated || view.details || expanded)) {
        const findings = `${count} ${count === 1 ? 'finding' : 'findings'}`;
        const summary = job.outdated ? 'Last review · Outdated' : partial ? `Partial · ${count}` : findings;
        const urgent = !job.outdated && job.findings.some(f => f.severity === 'high' && !f.decision && !f.request);
        const tip = [`${expanded ? 'Hide' : 'Show'} last review`, job.outdated ? 'Outdated' : partial ? 'Partial' : '', findings,
          job.title, details, job.reviewer && describeReviewer(job.reviewer)].filter(Boolean).join(' · ');
        const toggle = button('last-review', `${expanded ? '⌄' : '›'} ${summary}`, cx => {
          this.expanded = expanded ? null : job.token;
          cx.notify();
        }, t, { selected: expanded, tip }).text_size(12).text_color(urgent ? colors.high : job.outdated ? t.muted : t.accent);
        if (job.outdated) {
          const sent = job.findings.filter(f => f.request).length;
          const counts = [findings, outstanding(job), sent && `${sent} ${sent === 1 ? 'fix' : 'fixes'} requested`];
          history = v_flex().gap(4).child(toggle).child(section(counts.filter(Boolean).join(' · '), t));
        } else tools.child(toggle);
      }
      box.child(tools);
      if (history) box.child(history);
    }
    if (!job) return box;
    if (complete) {
      const approved = accepted(job).length;
      if (approved && !job.outdated) box.child(line().child(action(`Preview fixes… · ${approved}`, () => openFixes(data, job), t, true, 'preview')));
      if (!expanded) return box;
    }
    if (job.reviewer) box.child(section(describeReviewer(job.reviewer), t));
    if (pending(job)) box.child(line().child(job.batchCount > 1 ? `Reviewing batch ${job.batch ?? 1}/${job.batchCount}…` : 'Reviewing frozen changes…').child(action('Cancel', cx => this.cancel(data, job, cx), t)));
    if (job.state === 'failed') box.child(wrap(job.error));
    if (!job.outdated && taskFor(job, data.repo.space)) box.child(line().child(action('Open reviewer', () => discuss(job, data.repo.space), t)));
    if (!complete) return box;
    if (job.title) box.child(wrap(job.title));
    if (partial) box.child(section('Findings cover only the diffs sent to the reviewer.', t));
    if (job.outdated) box.child(section(job.history ? 'Source or target changed. Start a new review.' : 'Changes moved. Start a new review.', t));
    const open = undecided(job);
    if (count && !job.outdated) {
      const dismissed = job.findings.filter(f => f.decision === 'dismissed').length;
      box.child(section(`${open.length} open · ${accepted(job).length} accepted · ${dismissed} dismissed`, t));
      if (open.length) box.child(line().child(action('Next undecided', () => inspectFinding(data, open[0]), t)));
    }
    const grouped = [...job.findings].sort((a, b) => a.file - b.file);
    return box.child(section(details, t))
      .when(!!job.history && !job.outdated, el => el.child(line().child(action('Browse comparison', cx => view.open(job.manifest[0], cx, null, job), t))))
      .when(!!count, el => el.child(pickerList('findings', 180, grouped.flatMap((f, i) => {
          const item = job.manifest[f.file];
          const file = job.history ? item : data.files.find(entry => pathKey(entry) === pathKey(item));
          const heading = grouped[i - 1]?.file === f.file ? [] : [section(`${label(item.path)} · ${item.group ?? 'Diff'}`, t).flex_none()];
          return [...heading, h_flex().id('result-' + f.id).flex_none().items_center().gap(4).px(6).py(5).rounded(6)
            .border_1().border_color(t.border).bg(t.surface).hover(s => s.bg(t.hover))
            .child(div().flex_1().min_w(0).truncate().cursor_pointer().tooltip(label(item.path) + ' · ' + f.title)
              .text_color(f.decision ? t.muted : colors[f.severity]).on_click(() => inspectFinding(data, f))
              .child(`#${f.id + 1} ${f.request ? 'requested' : f.decision ?? f.severity} · ${visibleText(f.title)}`))
            .when(Boolean(file && !job.outdated), row => row.child(button('diff-' + f.id, 'Diff', cx => view.open(file, cx, f.id, job), t)))];
        }), 3)));
  }
}

import { describeReviewer } from './presets.js';
import { h_flex, v_flex } from 'gpui-base';
import { agents, openOverlay, readTextFile, run, setShared, shared, terminals, writeTextFile } from 'herdr';
import { exec, location, visible } from './context.js';
import { reviewKey } from './independent.js';
import { visibleText } from './fixes.js';
import { completion, correctionDelta, quiet, verdict } from './verification.js';
import { note } from './ui.js';
import { pickerList } from './picker-list.js';

const row = () => h_flex().items_center().gap(5).flex_wrap();
const valid = id => /^[a-f0-9]{32}$/.test(id);
const identity = v => JSON.stringify([v?.id, v?.state, v?.run]);

export class Verification {
  constructor(control, directory, script, taskFor) {
    Object.assign(this, { control, directory, script, taskFor });
  }

  context(data, job, cx) {
    const key = reviewKey(data), cycle = job.verification;
    const active = () => {
      const latest = shared(key);
      return latest?.token === job.token && identity(latest.verification) === identity(cycle);
    };
    const update = next => {
      if (!active()) return false;
      setShared(key, { ...shared(key), verification: next });
      cx.notify();
      return true;
    };
    return { active, update, data, job, cycle, here: JSON.stringify(location()) };
  }

  async signal(ctx) {
    const { cycle: c, data } = ctx;
    const result = await exec.pi(data.repo, { pi: true, pid: c.receipt.pid, address: c.address }, 'completion', c.id);
    const state = completion(c, result);
    if (state === 'waiting') return null;
    if (state !== 'ready') {
      if (result?.id === c.id && result.status === 'settled' && Date.now() - result.finished >= 120000) {
        throw new Error('The two-minute automatic verification window expired. Preview and verify manually.');
      }
      throw new Error('Could not confirm an uninterrupted Pi turn. Check the conversation, then verify manually.');
    }
    if (!await quiet(exec, data.repo, agents(), terminals(), c)) throw new Error('Shared worktree or agent activity. Check manually.');
    return result;
  }

  async poll(data, job, cx) {
    const ctx = this.context(data, job, cx), c = ctx.cycle;
    if (this.polling || !['waiting', 'running', 'complete'].includes(c.state)) return;
    this.polling = true;
    let pollError = null;
    try {
      if (c.state === 'complete') {
        const live = await exec.verifyFiles(data.repo, c.baseline, 'compare');
        if (live.digest !== c.digest) ctx.update({ ...c, state: 'stale', reason: 'Files changed after verification.' });
        return;
      }
      if (c.state === 'running') {
        const raw = await readTextFile(`${this.directory(c.run)}/result.json`);
        const result = raw && JSON.parse(raw);
        if (result?.state === 'complete') {
          try {
            const live = await exec.verifyFiles(data.repo, c.baseline, 'compare');
            ctx.update(verdict(job, result, live.digest));
          } catch { ctx.update({ ...c, state: 'stale', reason: 'Verification result or current files could not be validated.' }); }
        } else if (result?.state === 'queued') {
          if (!this.taskFor(job, data.repo.space) || Date.now() - c.started > 480000) {
            await this.control(data, 'cancel', c.run);
            ctx.update({ ...c, state: 'failed', reason: 'Reviewer unavailable. No verdict.' });
          }
        } else if (result?.state === 'failed') ctx.update({ ...c, state: 'failed', reason: result.error });
        else if ((!result && Date.now() - c.started > 30000) ||
          (result?.state === 'running' && await this.control(data, 'alive', c.run) === 'missing')) {
          await this.control(data, 'cancel', c.run);
          ctx.update({ ...c, state: 'failed', reason: 'Verification interrupted. No verdict.' });
        }
        return;
      }
      const signal = await this.signal(ctx);
      if (!signal || !ctx.active()) return;
      const delta = await correctionDelta(exec, data, job, signal.finished);
      if (delta.size > 32000) throw new Error('Large correction. Preview it before sending.');
      await this.submit(ctx, delta, signal);
    } catch (e) {
      if (c.state === 'waiting') ctx.update({ ...c, state: 'manual', reason: String(e) });
      else if (c.state === 'complete') ctx.update({ ...c, state: 'stale', reason: 'Could not recheck verified files.' });
      else pollError = 'Lost verification status. ' + String(e);
    } finally {
      this.polling = false;
      if (this.pollError !== pollError) { this.pollError = pollError; cx.notify(); }
    }
  }

  async submit(ctx, delta, signal) {
    const { data, job, cycle: c } = ctx;
    const here = ctx.here;
    if (!ctx.active()) return;
    const id = await this.control(data, 'prepare');
    if (!valid(id)) throw new Error('Verification cache unavailable.');
    let claimed = false;
    try {
      const payload = { reviewer: job.reviewer, files: delta.files, issues: delta.issues, owner: job.token };
      await writeTextFile(`${this.directory(id)}/input.json`, JSON.stringify(payload), null);
      const fresh = await correctionDelta(exec, data, job, signal?.finished);
      if (fresh.digest !== delta.digest) throw new Error('Changes moved. Check the correction again.');
      if (signal) {
        const last = await this.signal(ctx);
        if (last?.final !== signal.final) throw new Error('Pi conversation changed. Check manually.');
      }
      if (!visible() || here !== JSON.stringify(location()) || location()?.space !== data.repo.space) throw new Error('Workspace changed.');
      const reuse = this.taskFor(job, data.repo.space);
      if (signal && !reuse) throw new Error('Reviewer task closed. Verify manually.');
      const running = { ...c, state: 'running', reason: null, decisions: null, findings: null,
        digest: delta.digest, run: id, started: Date.now() };
      // Persist before crossing the boundary. A reload can resume polling, never enqueue twice.
      if (!ctx.update(running) || shared(reviewKey(data))?.verification?.run !== id) return;
      claimed = true;
      if (reuse) await this.control(data, 'enqueue', job.token, id);
      else run('tab.new', { name: `Verify · ${id.slice(0, 8)}`, space: data.repo.space, focus: false,
        folder: this.directory(id), argv: ['/usr/bin/python3', '-I', '-B', this.script(), 'run', id] });
    } finally {
      if (!claimed) await this.control(data, 'discard', id).catch(() => {});
    }
  }

  act(data, job, action, cx) {
    const ctx = this.context(data, job, cx), c = ctx.cycle;
    if (!ctx.active() || this.busy) return;
    this.error = null;
    if (action === 'manual') { ctx.update({ ...c, state: 'manual', reason: 'Automatic check stopped.' }); return; }
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (action === 'cancel') {
          try {
            await this.control(data, 'cancel', c.run);
            ctx.update({ ...c, state: 'failed', reason: 'Check cancelled. No verdict.' });
          } catch {
            ctx.update({ ...c, state: 'failed', reason: 'Cancellation unconfirmed. Check the reviewer task before another request.' });
          }
        }
        if (action === 'end') {
          if (c.state === 'running') await this.control(data, 'cancel', c.run).catch(() => {});
          if (ctx.update(null)) await exec.verifyFiles(data.repo, c.baseline, 'discard');
          this.preview = null;
        }
        if (action === 'preview' || action === 'report') {
          const delta = await correctionDelta(exec, data, job);
          if (ctx.active()) {
            const report = action === 'report';
            if (report && c.digest !== delta.digest) throw new Error('Changes moved. Refresh Git.');
            if (!report) this.preview = { id: c.id, delta };
            openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true, width: 0.85, height: 0.85,
              props: { outgoing: delta.files.map(({ path, group, diff }) => ({ path, group, diff: diff || '(unchanged)' })),
                issues: delta.issues, report: report ? { decisions: c.decisions, findings: c.findings } : null } });
          }
        }
        if (action === 'send' && this.preview?.id === c.id) {
          const { delta } = this.preview;
          this.preview = null;
          await this.submit(ctx, delta, null);
        }
      } catch (e) { this.error = String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  render(data, job, t, action) {
    const c = job.verification;
    const button = (name, op, primary) => action(name, cx => this.act(data, job, op, cx), t, primary);
    const box = v_flex().gap(5);
    if (this.error) box.child(note(this.error));
    if (this.pollError && c.state === 'running') box.child(note(this.pollError));
    if (this.busy) return box.child('Checking corrections…');
    if (c.state === 'waiting') return box.child(note('Waiting for the requested Pi run…')).child(row().child(button('Switch to manual', 'manual')));
    if (c.state === 'running') return box.child(row().child('Verifying fixes…').child(button('Cancel check', 'cancel'))
      .when(Boolean(this.pollError), el => el.child(button('End verification', 'end'))));
    if (c.reason) box.child(note(c.reason));
    if (c.state === 'complete') {
      const resolved = c.decisions.filter(d => d.status === 'resolved').length;
      box.child(note(`${resolved} resolved · ${c.decisions.length - resolved} unresolved · ${c.findings.length} new`))
        .child(row().child(button('Review corrections', 'report', true)))
        .child(pickerList('verification-report', 165, [
          ...c.decisions.map(d => note(visibleText(`#${d.number} ${d.status} · ${d.detail}`)).flex_none()),
          ...c.findings.map(f => note(visibleText(`New #${f.id + 1} ${f.severity} · ${f.path} · ${f.anchor ?? 'file'} · ${f.title}\n${f.detail}`)).flex_none()),
        ], 6));
    } else if (['manual', 'failed', 'stale'].includes(c.state)) {
      if (this.preview?.id === c.id) box.child(note(`Send approved findings and ${this.preview.delta.size} characters of changes to ${describeReviewer(job.reviewer)}?`))
        .child(row().child(button('Send verification', 'send', true)));
      box.child(row().child(button('Verify now…', 'preview')));
    }
    return box.child(row().child(button('End verification', 'end')));
  }
}

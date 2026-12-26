import { parsePatch } from './diff.js';
import { snapshot, branchKey } from './git.js';
import { historyCurrent } from './comparisons.js';
import { planned, unsafeDiff } from './independent.js';

export function completion(cycle, result, now = Date.now()) {
  if (result?.id !== cycle.id || !cycle.receipt || now - cycle.at > 3600000) return 'manual';
  if (result.status === 'running') return 'waiting';
  return result.status === 'settled' && result.entry === cycle.receipt.entry && Boolean(result.final) &&
    Number.isFinite(result.finished) && result.finished >= cycle.at && result.finished <= now && now - result.finished < 120000
    ? 'ready' : 'manual';
}

export async function quiet(exec, repo, agents, terminals, cycle) {
  const author = terminals.find(t => t.address === cycle.address);
  if (!author || author.foreground?.pid !== cycle.receipt.pid || author.state !== 'live' ||
      !['idle', 'done'].includes(author.status) || author.report?.app !== 'pi') return false;
  for (const a of agents) {
    if (a.address === cycle.address || a.address.includes('/') || a.app === 'watchdesk-review' || ['idle', 'done', 'failed'].includes(a.status)) continue;
    const cwd = terminals.find(t => t.address === a.address)?.foreground?.cwd;
    if (!cwd) return false;
    const r = await exec('git', ['--no-optional-locks', 'rev-parse', '--show-toplevel'], { cwd, on: null, timeout: 3000 });
    if (r.code !== 0 || r.stdout.replace(/\n$/, '') === repo.cwd) return false;
  }
  return true;
}

export function approvedIssues(job) {
  const cycle = job.verification;
  return cycle.ids.map(id => {
    const f = job.findings[id];
    if (!f || f.id !== id || f.decision !== 'accepted' || f.request?.id !== cycle.id) throw new Error('Approved batch changed.');
    return { number: id + 1, path: job.manifest[f.file].path, location: f.anchor ?? 'file', title: f.title, detail: f.detail };
  });
}

export async function correctionDelta(exec, data, job, finished = null) {
  const { repo } = data, cycle = job.verification;
  const work = await snapshot(exec, { ...repo, checkpoint: null });
  if (!work || work.repo.cwd !== repo.cwd || (repo.checkpoint ? branchKey(work.branch) : work.branch) !== job.branch ||
      work.files.some(f => f.group === 'Conflicts')) throw new Error('Worktree or branch changed. Check Git.');
  if (finished && ((!repo.checkpoint && work.head !== job.head) || (job.history && !await historyCurrent(exec, work, job.history)))) {
    throw new Error('Comparison moved. Check changes manually.');
  }
  const issues = approvedIssues(job);
  const paths = new Set(issues.map(i => i.path));
  const { files, digest } = await exec.verifyFiles(repo, cycle.baseline, 'compare');
  if (!/^[a-f0-9]{64}$/.test(digest) || !files.length || files.length !== paths.size ||
      files.some(f => !paths.delete(f.path))) throw new Error('Verification paths changed.');
  // Apply the same sensitive-rename policy to additions and their other versions.
  const candidates = files.map(f => ({ ...f, code: work.files.find(w => w.path === f.path && ['?', 'A', 'C', 'R'].includes(w.code))?.code ?? 'M' }));
  const { skipped } = planned({ repo: work.repo, files: candidates }, [...work.files, ...candidates]);
  if (skipped.length || files.some(f => unsafeDiff(f.diff))) throw new Error('Potentially sensitive changes. No verification sent.');
  let size = 0;
  for (const file of files) {
    if (finished && file.diff && !file.changedAt) throw new Error('Change time unavailable, for example after deletion. Preview and verify manually.');
    if (finished && file.diff && file.changedAt > finished) throw new Error('Changes after completion. Check manually.');
    size += file.diff.length;
    if (size > 96000) throw new Error('Verification exceeds 96,000 characters. Start a smaller review.');
    const model = parsePatch(file.diff, file);
    if (model.truncated || model.binary) throw new Error('Unsupported correction diff.');
    file.lines = model.rows.filter(r => r.kind === '+' || r.kind === '-').map(r =>
      (r.kind === '+' ? 'after:' : 'before:') + (r.after ?? r.before).number);
  }
  if (!size) throw new Error('No changes in approved files. No verification sent.');
  return { files, digest, issues, size };
}

// Preserve the raw patch and split only at finding locations. This keeps the
// verification dialog small even when there are thousands of changed lines.
export function reportBlocks(file, findings) {
  const blocks = [], pending = new Set(findings);
  let text = '', before, after;
  for (const line of file.diff.split('\n')) {
    text += line + '\n';
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) { before = +header[1]; after = +header[2]; continue; }
    if (before == null) continue;
    if (line.startsWith(' ')) { before++; after++; continue; }
    const anchor = line.startsWith('-') ? `before:${before++}` : line.startsWith('+') ? `after:${after++}` : null;
    if (!anchor) continue;
    for (const f of pending) if (f.anchor === anchor) {
      if (text) blocks.push({ text });
      text = '';
      blocks.push({ finding: f });
      pending.delete(f);
    }
  }
  if (text.trim()) blocks.push({ text });
  for (const finding of pending) blocks.push({ finding });
  return blocks;
}

export function verdict(job, result, digest) {
  const cycle = job.verification;
  const numbers = new Set(cycle.ids.map(id => id + 1));
  if (!Array.isArray(result.decisions) || result.decisions.length !== numbers.size || !Array.isArray(result.findings) ||
      result.decisions.some(d => !numbers.delete(d.number) || !['resolved', 'unresolved'].includes(d.status) || !d.detail)) {
    throw new Error('Incomplete verification. No verdict.');
  }
  if (digest !== cycle.digest) return { ...cycle, state: 'stale', reason: 'Approved files changed during verification. Results are outdated.' };
  return { ...cycle, state: 'complete', decisions: result.decisions, findings: result.findings };
}

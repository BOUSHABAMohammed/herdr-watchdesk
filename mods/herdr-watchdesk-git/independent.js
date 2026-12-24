import { patch, snapshot } from './git.js';
import { parsePatch } from './diff.js';
import { orderedFiles, revision } from './review.js';

export const reviewKey = ({ repo, branch }) => 'watchdesk.git.independent.v1:' + JSON.stringify([repo.space, repo.cwd, branch]);
export const pathKey = f => JSON.stringify([f.group, f.path, f.from ?? null]);
export const sameRevision = (a, b) => a.head === b.head && a.branch === b.branch && a.repo.cwd === b.repo.cwd && a.repo.space === b.repo.space;
const sensitive = /(?:^|\/)(?:(?:.*\.)?env(?:\..*)?|\.envrc|.*\.tfvars(?:\.json)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.aws|\.ssh|id_(?:rsa|ed25519|ecdsa)|(?:credentials|secrets?)(?:\..*)?|.*\.(?:pem|p12|pfx|key|jks|kdbx))(?:\/|$)/i;
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|xox[baprs]-[\w-]{10,})|(?:api[_-]?key|password|passwd|token|secret|authorization|private[_-]?key)[\w.-]*["']?\s*[:=]\s*["']?[^\s"'`]{6,}|:\/\/[^\s/:]+:[^\s@]+@/i;

export function planned(data) {
  if (data.repo.on != null || data.repo.checkpoint) throw new Error('Choose a local worktree and All changes.');
  if (data.files.some(f => f.group === 'Conflicts')) throw new Error('Resolve conflicts first.');
  if (data.files.length > 60) throw new Error('Review up to 60 change entries at a time.');
  const included = [], skipped = [];
  for (const file of orderedFiles(data.files)) {
    const excluded = file.stats?.binary || file.path.endsWith('/') || [file.path, file.from].some(p => p &&
      (sensitive.test(p) || secret.test(p) || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(p)));
    if (excluded) skipped.push(file.path);
    else included.push(file);
  }
  return { included, skipped };
}

function inventory(data) {
  return JSON.stringify(orderedFiles(data.files).map(f => [pathKey(f), f.code, f.stats?.binary]));
}

async function batches(items, fn) {
  const result = [];
  for (let i = 0; i < items.length; i += 4) result.push(...await Promise.all(items.slice(i, i + 4).map(fn)));
  return result;
}

// Review the same staged / unstaged comparisons shown in Watchdesk. Only frozen
// hunks and their context go to the reviewer, never a path it can open on demand.
export async function capture(exec, data) {
  const { included, skipped } = planned(data);
  let size = 0;
  const files = (await batches(included, async file => {
    const diff = await patch(exec, data.repo, file, 5);
    const version = revision(diff);
    if (!version || !diff || secret.test(diff) || /[\ufffd\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(diff)) { skipped.push(file.path); return null; }
    size += diff.length;
    if (size > 96000) throw new Error('Diff exceeds 96,000 characters. No review started.');
    const model = parsePatch(diff, file);
    if (model.binary || model.truncated) { skipped.push(file.path); return null; }
    const lines = model.rows.filter(r => r.kind === '+' || r.kind === '-').map(r =>
      (r.kind === '+' ? 'after:' : 'before:') + (r.after ?? r.before).number);
    return { path: file.path, group: file.group, from: file.from, version, lines, diff };
  })).filter(Boolean);
  if (!files.length) throw new Error('No reviewable text changes. Binary, sensitive or unsupported files excluded.');
  const manifest = files.map(({ diff, lines, ...entry }) => entry);
  const job = { branch: data.branch, head: data.head, paths: inventory(data), manifest, skipped };
  if (!await current(exec, data, job)) throw new Error('Changes moved while capturing. Try again.');
  return { job, files };
}

export async function current(exec, data, job) {
  if (data.head !== job.head || data.branch !== job.branch || inventory(data) !== job.paths) return false;
  const byKey = new Map(data.files.map(f => [pathKey(f), f]));
  const matches = await batches(job.manifest, async item => {
    const file = byKey.get(pathKey(item));
    return file && revision(await patch(exec, data.repo, file, 0)) === item.version;
  });
  if (!matches.every(Boolean)) return false;
  const after = await snapshot(exec, data.repo);
  return Boolean(after && sameRevision(data, after) && inventory(after) === job.paths);
}

export function attachFindings(rows, job, selection, version) {
  if (job?.state !== 'complete' || job.outdated || job.head !== selection.head || !version) return rows;
  const i = job.manifest.findIndex(f => f.version === version && pathKey(f) === pathKey(selection.file));
  if (i < 0) return rows;
  const byLine = new Map(), out = [];
  for (const finding of job.findings.filter(f => f.file === i)) {
    const row = { kind: 'finding', finding };
    if (!finding.anchor) { out.push(row); continue; }
    if (!byLine.has(finding.anchor)) byLine.set(finding.anchor, []);
    byLine.get(finding.anchor).push(row);
  }
  for (const row of rows) {
    out.push(row);
    for (const side of ['before', 'after']) {
      const key = side + ':' + row[side]?.number;
      if (byLine.has(key)) { out.push(...byLine.get(key)); byLine.delete(key); }
    }
  }
  return out;
}

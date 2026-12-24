import { patch, snapshot } from './git.js';
import { historyCurrent, pin, selectedData } from './comparisons.js';
import { parsePatch } from './diff.js';
import { orderedFiles, pollMatches, revision } from './review.js';

export const reviewKey = ({ repo, branch }) => 'watchdesk.git.independent.v1:' + JSON.stringify([repo.space, repo.cwd, branch, ...(repo.checkpoint ? [repo.checkpoint.id] : [])]);
export const pathKey = f => JSON.stringify([f.group, f.path, f.from ?? null]);
export const sameRevision = (a, b) => a.head === b.head && a.branch === b.branch && a.repo.cwd === b.repo.cwd && a.repo.space === b.repo.space;
const sensitive = /(?:^|\/)(?:(?:.*\.)?env(?:\..*)?|\.envrc|.*\.tfvars(?:\.json)?|\.npmrc|\.netrc|\.pypirc|\.git-credentials|\.aws|\.ssh|id_(?:rsa|ed25519|ecdsa)|(?:credentials|secrets?)(?:\..*)?|.*\.(?:pem|p12|pfx|key|jks|kdbx))(?:\/|$)/i;
const secret = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_\w{20,}|github_pat_\w{20,}|sk-[\w-]{20,}|xox[baprs]-[\w-]{10,})|(?:api[_-]?key|password|passwd|token|secret|authorization|private[_-]?key)[\w.-]*["']?\s*[:=]\s*["']?[^\s"'`]{6,}|:\/\/[^\s/:]+:[^\s@]+@/i;

const unsafePath = p => p && (sensitive.test(p) || secret.test(p) || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(p));

export const unsafeDiff = diff => secret.test(diff) || /[\ufffd\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(diff);

function protectedNames(files) {
  const blocked = new Set(), destinations = new Map();
  for (const { path, from } of files) {
    if (unsafePath(path) || unsafePath(from)) blocked.add(path);
    if (!from) continue;
    if (!destinations.has(from)) destinations.set(from, []);
    destinations.get(from).push(path);
  }
  // Set iteration visits newly added paths too, so this follows staged →
  // unstaged rename/copy chains irrespective of record order or cycles.
  for (const source of blocked) {
    for (const dest of destinations.get(source) ?? []) blocked.add(dest);
  }
  // Net comparisons split renames into D/A. Edited moves may also fall below
  // Git's similarity threshold, so withhold all possible destinations.
  if (files.some(f => f.code === 'D' && blocked.has(f.path))) {
    for (const f of files) if (['A', '?', 'R', 'C'].includes(f.code)) blocked.add(f.path);
  }
  return blocked;
}

export function planned(data, inventoryFiles = data.files) {
  if (data.repo.on != null) throw new Error('Choose a local worktree.');
  if (data.files.some(f => f.group === 'Conflicts')) throw new Error('Resolve conflicts first.');
  if (!data.repo.history && data.files.length > 60) throw new Error('Live comparisons support up to 60 change entries. Choose fewer files or review a branch or commit.');

  const included = [], skipped = [];
  const protectedPaths = protectedNames(inventoryFiles);
  for (const file of orderedFiles(data.files)) {
    const excluded = file.stats?.binary || file.path.endsWith('/') || protectedPaths.has(file.path);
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

// Split only on line boundaries. Carry the original cursors into a continued
// hunk so anchors stay in the same coordinate system as the preview.
function* parts(file, index) {
  const { path, group, diff, lines } = file;
  if (diff.length <= 96000) { yield { index, path, group, diff, lines }; return; }
  let text = '', before, after, start = 0, end = 0;
  for (const line of diff.match(/[^\n]*\n|[^\n]+$/g)) {
    if (line.startsWith('diff --git ')) before = after = undefined;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (text.length + line.length > 96000) {
      yield { index, path, group, diff: text, lines: lines.slice(start, end) };
      start = end;
      text = header || before == null ? '' : `@@ -${before} +${after} @@ (continued)\n`;
    }
    text += line;
    if (header) { before = +header[1]; after = +header[2]; }
    else if (before != null) {
      if (' -'.includes(line[0])) before++;
      if (' +'.includes(line[0])) after++;
      if ('+-'.includes(line[0])) end++;
    }
  }
  yield { index, path, group, diff: text, lines: lines.slice(start) };
}

export function reviewBatches(files) {
  const result = [];
  let batch = [], size = 0;
  for (const [i, file] of files.entries()) {
    for (const part of parts(file, i)) {
      if (batch.length === 60 || size + part.diff.length > 96000 || batch.at(-1)?.index === i) {
        result.push(batch);
        batch = []; size = 0;
      }
      batch.push(part);
      size += part.diff.length;
    }
  }
  if (batch.length) result.push(batch);
  return result;
}

// Review the same staged / unstaged comparisons shown in Watchdesk. Only frozen
// hunks and their context go to the reviewer, never a path it can open on demand.
export async function capture(exec, work, choice = {}) {
  const history = ['branch', 'commit'].includes(choice.kind) ? await pin(exec, work, choice) : null;
  const paths = choice.kind === 'selected' ? choice.paths : null;
  const comparison = history ? await snapshot(exec, { ...work.repo, history }) : work;
  if (choice.subset && (!history || JSON.stringify(history) !== JSON.stringify(choice.subset.history))) {
    throw new Error('Comparison changed. Go back and check the scope again.');
  }
  // Select only after reading the full pinned inventory: a sensitive deletion
  // must still protect a possible rename even when the deletion is unchecked.
  const data = selectedData(comparison, choice.subset?.paths ?? paths);
  if (!data.files.length) throw new Error('No changes in this comparison.');
  const { included, skipped } = planned(data, comparison.files);
  let size = 0;
  const unsupported = [];
  const files = (await batches(included, async file => {
    const diff = await patch(exec, data.repo, file, 5);
    const version = revision(diff);
    if (!version || !diff || unsafeDiff(diff)) { skipped.push(file.path); return null; }
    size += diff.length;
    if (!history && size > 96000) throw new Error('Live diff exceeds 96,000 characters. Choose fewer files or review a branch or commit.');
    const model = parsePatch(diff, file);
    if (model.binary || model.truncated) {
      if (model.truncated) unsupported.push(file.path);
      skipped.push(file.path); return null;
    }
    const lines = model.rows.filter(r => r.kind === '+' || r.kind === '-').map(r =>
      (r.kind === '+' ? 'after:' : 'before:') + (r.after ?? r.before).number);
    return { path: file.path, group: file.group, from: file.from, code: file.code, version, lines, diff };
  })).filter(Boolean);
  if (!files.length && unsupported.length) throw new Error('No reviewable changes. Patch preview limits: 1M characters, 20,000 lines, 8,000 characters per line.');
  if (!files.length) throw new Error('No reviewable text changes. Binary, sensitive or unsupported files excluded.');
  const manifest = files.map(({ diff, lines, ...entry }) => entry);
  const job = { branch: data.branch, head: data.head, paths: history ? null : inventory(data), manifest, skipped, history, selected: paths,
    title: choice.subset && data.files.length !== comparison.files.length ? `${history.title} · ${data.files.length} of ${comparison.files.length} selected`
      : history?.title ?? (paths ? 'Selected files' : work.repo.checkpoint ? 'Since review' : 'Uncommitted changes') };
  if (!await current(exec, work, job)) throw new Error('Changes moved while capturing. Try again.');
  const requests = reviewBatches(files);
  job.batchCount = requests.length;
  const scope = history && { history, paths: orderedFiles(comparison.files).map(f => f.path) };
  return { job, files, requests, scope, unsupported };
}

export async function current(exec, work, job, { polling = false } = {}) {
  if (job.history) return historyCurrent(exec, work, job.history);
  let data;
  try { data = selectedData(work, job.selected); } catch { return false; }
  if (data.head !== job.head || data.branch !== job.branch || inventory(data) !== job.paths) return false;
  if (data.repo.checkpoint) {
    // One net tree comparison already contains both full blob IDs and modes.
    // Avoid rebuilding the entire worktree once per file on each refresh.
    const latest = await snapshot(exec, data.repo);
    const versions = new Map(latest.files.map(f => [pathKey(f), f.version]));
    return sameRevision(data, latest) && inventory(latest) === job.paths &&
      job.manifest.every(item => versions.get(pathKey(item)) === item.version);
  }
  const byKey = new Map(data.files.map(f => [pathKey(f), f]));
  // Never pass persisted paths to a batch reader without matching the live inventory.
  if (job.manifest.some(item => byKey.get(pathKey(item))?.code !== item.code)) return false;
  const matched = polling ? await pollMatches(exec, data.repo, job.manifest) : new Set();
  const matches = await batches(job.manifest.filter(item => !matched.has(item)), async item => {
    const file = byKey.get(pathKey(item));
    return file && revision(await patch(exec, data.repo, file, 0)) === item.version;
  });
  if (!matches.every(Boolean)) return false;
  const fresh = await snapshot(exec, data.repo);
  let after;
  try { after = fresh && selectedData(fresh, job.selected); } catch { return false; }
  if (!after || !sameRevision(data, after) || inventory(after) !== job.paths) return false;
  if (job.selected) {
    if (after.files.some(f => f.group === 'Conflicts')) return false;
    const allowed = new Set(planned(after, fresh.files).included.map(pathKey));
    if (job.manifest.some(entry => !allowed.has(pathKey(entry)))) return false;
  }
  return true;
}

export function attachFindings(rows, job, selection, version) {
  if (job?.state !== 'complete' || job.outdated || job.head !== selection.head || !version) return rows;
  if (['kind', 'source', 'ref', 'target', 'base', 'tip'].some(k => job.history?.[k] !== selection.repo?.history?.[k])) return rows;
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

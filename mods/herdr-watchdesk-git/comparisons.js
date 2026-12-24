import { git, snapshot } from './git.js';

const oid = s => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const local = data => {
  if (data.repo.on != null || data.repo.checkpoint || data.repo.history) throw new Error('Choose a local worktree and All changes.');
};
const lines = s => s.trimEnd().split('\n').filter(Boolean);
const read = (exec, repo, ...args) => git(exec, repo, ['--no-replace-objects', ...args]);
export const targetKey = data => 'watchdesk.git.target.v1:' + JSON.stringify([data.repo.cwd, data.branch]);
export const nameOf = ref => ref.replace(/^refs\/heads\//, 'Local · ').replace(/^refs\/remotes\//, 'Remote · ');

// Page from the same immutable tip, not a moving HEAD. Only display metadata
// is read here; the selected full object ID still goes through pin().
export async function recentCommits(exec, data, offset = 0) {
  local(data);
  if (data.head === '(initial)') return { rows: [], more: false };
  if (!oid(data.head) || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid commit history.');
  const size = 40;
  const raw = await read(exec, data.repo, 'log', '--no-show-signature', '--no-notes', '--no-decorate', '--no-patch',
    '--no-color', '--encoding=UTF-8', '-z', '--format=%H%x00%as%x00%an%x00%s', `--skip=${offset}`, `--max-count=${size + 1}`, data.head, '--');
  const fields = raw.split('\0');
  if (fields.pop() !== '' || fields.length % 4) throw new Error('Incomplete commit history. Reload commits.');
  // Preserve emoji sequences in subjects so pasted search terms still match.
  const clean = s => s.replace(/(?![\u200d\ufe0e\ufe0f])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, ' ').replace(/\s+/g, ' ').trim();
  const rows = [];
  for (let i = 0; i < fields.length; i += 4) {
    const [id, date, author, subject] = fields.slice(i, i + 4);
    if (!oid(id)) throw new Error('Invalid commit history. Reload commits.');
    rows.push({ id, date: clean(date), author: clean(author).slice(0, 100), subject: clean(subject).slice(0, 320) || '(no subject)' });
  }
  return { rows: rows.slice(0, size), more: rows.length > size };
}

export async function targets(exec, data, remembered) {
  local(data);
  const { repo, branch } = data;
  const raw = await read(exec, repo, 'for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)%09.', 'refs/heads/', 'refs/remotes/');
  if (raw && !raw.endsWith('\n')) throw new Error('Incomplete branch list.');
  const refs = [], remotes = lines(await read(exec, repo, 'remote'));
  let origin;
  for (const row of lines(raw)) {
    const [ref, id, sym, end] = row.split('\t');
    if (!oid(id) || end !== '.' || ref.includes('\ufffd')) throw new Error('Unreadable branch name or revision.');
    if (ref === 'refs/remotes/origin/HEAD') origin = sym;
    if (sym || ref === 'refs/heads/' + branch) continue;
    const remote = remotes.find(r => ref.startsWith(`refs/remotes/${r}/`));
    refs.push({ ref, id, remote });
  }
  let preferred = remembered;
  if (!preferred) {
    const r = await exec('git', ['config', '--local', '--get', 'watchdesk.reviewTarget'], { cwd: repo.cwd, on: null, timeout: 5000 });
    if (r.code !== 0 && r.code !== 1) throw new Error('Could not read watchdesk.reviewTarget.');
    preferred = r.stdout.trim() || origin;
  }
  const selected = refs.find(r => r.ref === preferred);
  return { refs, selected, missing: preferred && !selected ? preferred : null };
}

// Only a standard named remote and its exact tracking ref. Do not update tags,
// other tracking refs, FETCH_HEAD, submodules or local branches.
export async function fetchTarget(exec, data, target) {
  local(data);
  const { remote, ref } = target;
  if (!remote || !/^[a-zA-Z0-9_][\w.-]*$/.test(remote) || !ref.startsWith(`refs/remotes/${remote}/`)) throw new Error('Select a remote branch.');
  const name = ref.slice(`refs/remotes/${remote}/`.length);
  const list = await targets(exec, data, ref);
  if (list.selected?.remote !== remote || list.selected.id !== target.id) throw new Error('Tracking branch changed. Reload branches.');
  const result = await exec('git', ['-c', `remote.${remote}.followRemoteHEAD=never`, 'fetch', '--no-recurse-submodules', '--no-tags', '--no-prune', '--no-write-fetch-head',
    '--no-auto-maintenance', '--refmap=', '--', remote, `refs/heads/${name}:${ref}`], { cwd: data.repo.cwd, on: null, timeout: 60000 });
  if (result.code !== 0) {
    if (/non-fast-forward|\[rejected\]/i.test(result.stderr)) throw new Error('Fetch rejected. The remote may have been rewritten. Reconcile the tracking branch manually; no forced update.');
    throw new Error('Fetch failed or timed out. Check the remote and reload branches.');
  }
}

async function exact(exec, repo, ref) {
  const raw = await read(exec, repo, 'for-each-ref', '--format=%(refname)%09%(objectname)%09%(symref)%09.', ref);
  if (raw && !raw.endsWith('\n')) throw new Error('Incomplete branch verification.');
  for (const row of lines(raw)) {
    const [name, id, sym, end] = row.split('\t');
    if (!oid(id) || end !== '.') throw new Error('Invalid branch verification.');
    if (name === ref && !sym) return id;
  }
  return null;
}

export async function pin(exec, data, choice) {
  local(data);
  const { repo, branch, head: source } = data;
  const common = { source, branch, kind: choice.kind };
  if (choice.kind === 'branch') {
    const { ref, id } = choice;
    if (!oid(source) || branch.startsWith('Detached · ') || !/^refs\/(heads|remotes)\/.+/.test(ref) || ref === `refs/heads/${branch}`) throw new Error('Choose a source branch and a different target.');
    if (await exact(exec, repo, ref) !== id) throw new Error('Target moved. Reload branches.');
    if ((await read(exec, repo, 'rev-parse', '--is-shallow-repository')).trim() !== 'false') throw new Error('Shallow repository. Deepen history before comparing branches.');
    let bases;
    try { bases = lines(await read(exec, repo, 'merge-base', '--all', source, id)); }
    catch { throw new Error('No merge base available. Check branch history.'); }
    if (bases.length !== 1 || !oid(bases[0])) throw new Error('No unique merge base. Choose another comparison.');
    return { ...common, ref, target: id, base: bases[0], tip: source, title: `Against ${nameOf(ref)} · ${id.slice(0, 8)}` };
  }
  if (choice.kind !== 'commit' || !/^[a-f0-9]{7,64}$/i.test(choice.hash)) throw new Error('Enter a commit ID (at least 7 hex digits).');
  const matches = lines(await read(exec, repo, 'rev-parse', '--disambiguate=' + choice.hash.toLowerCase()));
  if (matches.length !== 1 || !oid(matches[0])) throw new Error('Missing or ambiguous commit ID.');
  const tip = matches[0];
  if ((await read(exec, repo, 'cat-file', '-t', tip)).trim() !== 'commit') throw new Error('Not a commit.');
  const headers = (await read(exec, repo, 'cat-file', 'commit', tip)).split('\n\n', 1)[0];
  const parents = lines(headers).filter(line => line.startsWith('parent ')).map(line => line.slice(7));
  if (parents.some(p => !oid(p))) throw new Error('Invalid commit parent.');
  return { ...common, tip, base: parents[0] ?? null, title: `Commit ${tip.slice(0, 12)} · ${parents.length ? 'first parent' : 'root'}` };
}

export async function historyCurrent(exec, data, history) {
  if (data.head !== history.source || data.branch !== history.branch) return false;
  const repo = { ...data.repo };
  delete repo.history;
  const fresh = await snapshot(exec, repo);
  if (fresh?.head !== history.source || fresh.branch !== history.branch) return false;
  if (history.kind === 'commit') return true;
  return await exact(exec, repo, history.ref) === history.target;
}

export function selectedData(data, paths) {
  if (!paths) return data;
  if (!data.repo.history) local(data);
  const wanted = new Set(paths);
  const files = data.files.filter(f => wanted.has(f.path));
  if (!wanted.size || new Set(files.map(f => f.path)).size !== wanted.size) throw new Error('Selected files changed. Choose files again.');
  return { ...data, files };
}

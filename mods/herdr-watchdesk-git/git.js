// Keep Git behind an injected executor so tests can run the exact argv in disposable repos.
const flags = ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
  '-c', 'diff.autoRefreshIndex=false', '-c', 'color.ui=false', '-c', 'diff.suppressBlankEmpty=false'];
const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--find-renames'];

export async function git(exec, { cwd, on }, args, allowDifference = false) {
  const local = on == null;
  const prefix = local ? ['GIT_NO_LAZY_FETCH=1', 'git'] : [];
  const r = await exec(local ? '/usr/bin/env' : 'git', [...prefix, ...flags, ...args], { cwd, on, timeout: 8000 });
  if (r.code !== 0 && !(allowDifference && r.code === 1 && r.stdout.startsWith('diff --git '))) {
    throw new Error(r.stderr.trim() || 'Git could not read this worktree.');
  }
  return r.stdout;
}

// HEAD is part of review anchors, not the location of drafts or saved checkpoints.
export const branchKey = branch => /^Detached · [a-f0-9]{8}$/.test(branch) ? '(detached)' : branch;

function records(text) {
  if (!text) return [];
  if (!text.endsWith('\0')) throw new Error('Incomplete Git output. Try a smaller worktree.');
  return text.slice(0, -1).split('\0');
}

// Porcelain v2 and numstat both use NULs but put rename paths in opposite orders.
export function status(text) {
  const lines = records(text), files = [];
  let branch, head, upstream;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('# branch.head ')) branch = line.slice(14);
    if (line.startsWith('# branch.upstream ')) upstream = line.slice('# branch.upstream '.length);
    if (line.startsWith('# branch.oid ')) head = line.slice(13);
    if (line[0] === '#') continue;
    if (line.startsWith('? ')) {
      files.push({ group: 'Untracked', code: '?', path: line.slice(2) });
      continue;
    }
    const n = { '1': 8, '2': 9, u: 10 }[line[0]];
    if (!n) throw new Error('Unsupported Git status record.');
    const [kind, xy, ...fields] = line.split(' ');
    const path = fields.slice(n - 2).join(' ');
    const from = kind === '2' ? lines[++i] : undefined;
    if (!path || (kind === '2' && !from)) throw new Error('Incomplete change record.');
    if (kind === 'u') files.push({ group: 'Conflicts', code: 'U', path });
    else for (const [side, group] of ['Staged', 'Unstaged'].entries()) {
      const code = xy[side];
      if (code !== '.') files.push({ group, code, path, ...('RC'.includes(code) ? { from } : {}) });
    }
  }
  if (branch === '(detached)') branch = `Detached · ${head.slice(0, 8)}`;
  return { branch, head, upstream, files };
}

export function numstat(text) {
  const rows = records(text), stats = new Map();
  for (let i = 0; i < rows.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(rows[i]);
    if (!match) throw new Error('Incomplete Git statistics.');
    let path = match[3];
    if (!path) {
      i += 2; // Skip the old name and use the destination.
      path = rows[i];
    }
    if (!path) throw new Error('Incomplete rename statistics.');
    stats.set(path, match[1] === '-' ? { binary: true } : { add: +match[1], del: +match[2] });
  }
  return stats;
}

export function checkpointFiles(text) {
  const fields = records(text), files = [];
  let i = 0;
  while (fields[i]?.startsWith(':')) {
    const raw = /^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40,64}) ([a-f0-9]{40,64}) ([ADMT])$/.exec(fields[i++]);
    const path = fields[i++];
    if (!path || !raw) throw new Error('Invalid checkpoint change.');
    const [, oldMode, mode, before, after, code] = raw;
    // Match revision() without building a separate temporary tree for every mark on every poll.
    const suffix = oldMode === mode ? ` ${mode}` : code === 'A' ? `|new file mode ${mode}`
      : code === 'D' ? `|deleted file mode ${oldMode}` : `|old mode ${oldMode}|new mode ${mode}`;
    const zero = '0'.repeat(before.length);
    const version = code === 'T'
      ? `index ${before}..${zero}|deleted file mode ${oldMode}\nindex ${zero}..${after}|new file mode ${mode}`
      : `index ${before}..${after}${suffix}`;
    files.push({ code, path, group: 'Since review', version });
  }
  const stats = numstat(i < fields.length ? fields.slice(i).join('\0') + '\0' : '');
  for (const file of files) file.stats = stats.get(file.path);
  return files;
}

// Always read the pinned objects, never mutable refs or the working tree.
function historyArgs(repo) {
  const { base, tip, kind } = repo.history;
  const oid = s => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
  if (repo.on != null || !oid(tip) || !(oid(base) || (base === null && kind === 'commit'))) throw new Error('Invalid comparison.');
  return ['--no-replace-objects', 'diff-tree', '--no-commit-id', '-r', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--no-color', '--ignore-submodules=none', '--submodule=short', ...(base ? [base, tip] : ['--root', tip])];
}

export async function snapshot(exec, location) {
  if (location.history) {
    const { source, branch, title } = location.history;
    const raw = await git(exec, location, [...historyArgs(location), '--raw', '--no-abbrev', '--numstat', '-z', '--']);
    const files = checkpointFiles(raw).map(file => ({ ...file, group: title }));
    return { repo: location, branch, head: source, files, summary: summarize(files) };
  }
  if (location.checkpoint) {
    const { id, branch } = location.checkpoint;
    const files = checkpointFiles(await exec.checkpoint(location, 'list', branch, id));
    return { repo: location, branch, head: `checkpoint:${id}`, files, summary: summarize(files) };
  }
  let root;
  try {
    root = (await git(exec, location, ['rev-parse', '--show-toplevel'])).replace(/\n$/, '');
  } catch (error) {
    if (/not a git repository/i.test(error.message)) return null;
    throw error;
  }
  const repo = { ...location, cwd: root };
  const data = status(await git(exec, repo, ['status', '--porcelain=v2', '-z', '--branch',
    '--no-ahead-behind', '--find-renames', '--untracked-files=all']));
  await Promise.all(['Staged', 'Unstaged'].map(async group => {
    const files = data.files.filter(f => f.group === group);
    if (!files.length) return;
    const args = group === 'Staged' ? ['--cached'] : [];
    const stats = numstat(await git(exec, repo, [...diff, ...args, '--numstat', '-z', '--']));
    for (const file of files) file.stats = stats.get(file.path);
  }));
  return { ...data, repo, summary: summarize(data.files) };
}

export function summarize(files) {
  const paths = new Set();
  let add = 0, del = 0;
  for (const file of files) {
    paths.add(file.path);
    add += file.stats?.add ?? 0;
    del += file.stats?.del ?? 0;
  }
  return { count: paths.size, add, del };
}

// --no-index treats a symlink to a directory as the directory itself (and
// appends /null). Read only the link target and let Git compute its real blob ID.
async function linkPatch(exec, repo, path) {
  const opts = { cwd: repo.cwd, on: repo.on, timeout: 5000 };
  const link = await exec('readlink', [`./${path}`], opts);
  if (link.code !== 0) return null;
  const script = 'import os,sys,subprocess; data=os.readlink(os.fsencode(sys.argv[1])); ' +
    'sys.stdout.buffer.write(subprocess.check_output(["git","hash-object","--stdin"],input=data)+data)';
  const r = await exec('python3', ['-I', '-c', script, path], opts);
  if (r.code !== 0) throw new Error('Could not read the symbolic link.');
  const [id, ...lines] = r.stdout.split('\n');
  if (!/^[a-f0-9]{40,64}$/.test(id)) throw new Error('Invalid link object ID.');
  const trailing = lines.at(-1) === '';
  if (trailing) lines.pop();
  return `new file mode 120000\nindex ${'0'.repeat(id.length)}..${id}\n@@ -0,0 +1,${lines.length} @@\n` +
    lines.map(line => '+' + line + '\n').join('') + (trailing ? '' : '\\ No newline at end of file\n');
}

// Only ordinary modifications share one pathspec batch. Explicit prefixes
// let the caller match whole headers without decoding Git's quoted paths.
export function modifiedPatches(exec, repo, group, paths) {
  return git(exec, repo, ['-c', 'core.quotePath=false', ...diff, '--no-renames', '--full-index',
    '--unified=0', '--src-prefix=a/', '--dst-prefix=b/', ...(group === 'Staged' ? ['--cached'] : []), '--', ...paths]);
}

export async function patch(exec, repo, file, context = 1000000) {
  const { path, from, group } = file;
  if (repo.history) {
    if (group !== repo.history.title || !/^[ADMT]$/.test(file.code)) throw new Error('Comparison changed.');
    return git(exec, repo, [...historyArgs(repo), '-p', '--full-index', `--unified=${context}`,
      '--diff-filter=' + file.code, '--', path]);
  }
  if (repo.checkpoint) {
    if (group !== 'Since review') throw new Error('Comparison changed. Reopen the file.');
    return exec.checkpoint(repo, 'patch', repo.checkpoint.branch, repo.checkpoint.id, path, context, file.code);
  }
  if (group === 'Since review') throw new Error('Checkpoint missing.');
  const options = [...diff, '--full-index', `--unified=${context}`];
  if (group === 'Untracked') {
    // Do not read a persisted path directly. Confirm Git still lists this exact untracked file.
    const listed = await git(exec, repo, ['ls-files', '--others', '--exclude-standard', '-z', '--', path]);
    if (!records(listed).includes(path)) throw new Error('File changed. Refresh Git and reopen it.');
    if (path.endsWith('/')) throw new Error('Open the nested repository to review its files.');
    const link = await linkPatch(exec, repo, path);
    if (link !== null) return link;
    return git(exec, repo, [...options, '--no-index', '--', '/dev/null', `./${path}`], true);
  }
  const args = group === 'Staged' ? ['--cached'] : [];
  if (file.code === 'C') args.push('--find-copies', '--find-copies-harder');
  if (['D', 'A', 'R', 'C'].includes(file.code)) args.push('--diff-filter=' + file.code);
  return git(exec, repo, [...options, ...args, '--', ...(from ? [from] : []), path]);
}

export function folders(files) {
  const groups = new Map();
  for (const file of files) {
    const cut = file.path.lastIndexOf('/');
    const dir = cut < 0 ? '' : file.path.slice(0, cut);
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir).push(file);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

import { folders, patch } from './git.js';

export const marksKey = 'watchdesk.git.reviewed.v1';
export const groups = ['Since review', 'Conflicts', 'Staged', 'Unstaged', 'Untracked'];

export function fileKey({ repo, head, branch }, file) {
  return JSON.stringify([repo.on, repo.cwd, branch, head, file.group, file.from, file.path]);
}

// Only full Git object IDs and mode changes are persisted, never source or patch text.
export function revision(text) {
  const sections = text.split(/\n(?=diff --git )/);
  if (sections.length > 1) {
    const versions = sections.map(revision);
    return versions.every(Boolean) ? versions.join('\n') : null;
  }
  const header = text.split('\n@@', 1)[0];
  const index = /^index ([0-9a-f]{40,64}\.\.[0-9a-f]{40,64})(?: [0-7]+)?$/m.exec(header);
  if (!index || /^Binary files /m.test(header)) return null;
  return [index[0], ...(header.match(/^(?:old|new|deleted) (?:file )?mode [0-7]+$/gm) || [])].join('|');
}

export function changeMark(marks, key, value) {
  const next = Object.entries(marks).filter(([k]) => k !== key);
  if (value) next.push([key, value]);
  return Object.fromEntries(next.slice(-256));
}

export function orderedFiles(files) {
  return folders(files).flatMap(([, entries]) => entries.sort((a, b) =>
    a.path.localeCompare(b.path) || groups.indexOf(a.group) - groups.indexOf(b.group)));
}

export function adjacent(data, selection, direction) {
  if (!data || fileKey(data, selection.file) !== fileKey(selection, selection.file)) return null;
  const files = orderedFiles(data.files);
  const index = files.findIndex(f => f.path === selection.file.path && f.group === selection.file.group);
  if (index === -1 || files.length < 2) return null;
  return files[(index + direction + files.length) % files.length];
}

// Verify a bounded batch per poll, including same-size edits. The caller compares the
// old value again before deleting, so a concurrent fresh review cannot be discarded.
export async function checkMarks(exec, data, marks, cursor) {
  const pending = data.files.filter(f => marks[fileKey(data, f)]);
  if (data.repo.checkpoint) {
    const stale = pending.filter(f => f.version !== marks[fileKey(data, f)]).map(f => fileKey(data, f));
    return { stale, cursor: 0 };
  }
  const count = Math.min(4, pending.length);
  const stale = [];
  for (let i = 0; i < count; i++) {
    const file = pending[(cursor + i) % pending.length], key = fileKey(data, file);
    try {
      if (revision(await patch(exec, data.repo, file, 0)) !== marks[key]) stale.push(key);
    } catch { /* A transient Git error is not proof that the file changed. */ }
  }
  return { stale, cursor: pending.length ? (cursor + count) % pending.length : 0 };
}

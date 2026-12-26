import { languageOf, tokenize } from './reviewer/highlight.js';

const context = 3;
const maxLines = 20000;
const maxSize = 1000000;

// Each column gets its own lexer state: a deleted block comment must not color additions.
function column(language) {
  let state = null;
  return (number, raw) => {
    const text = raw.replace(/\t/g, '    ').replace(/\r$/, '');
    const tokens = language && text.length <= 600
      ? tokenize(text, language, state) : { spans: [{ text, cls: '' }], state: null };
    state = tokens.state;
    return { number, text, spans: tokens.spans };
  };
}

export function parsePatch(text, file) {
  const rows = [];
  let old, next, left, right, inHunk = false, width = 0;
  const language = languageOf(file.path);
  const lines = text.slice(0, maxSize).split('\n', maxLines + 1);
  let truncated = text.length > maxSize || lines.length > maxLines;
  if (truncated || lines.at(-1) === '') lines.pop();
  const metadata = [];
  for (const line of lines) {
    if (line.length > 8000) { truncated = true; break; }
    if (line.startsWith('diff --git ')) inHunk = false;
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (header) {
      if (inHunk || +header[1] > 1 || +header[2] > 1) rows.push({ kind: 'note', text: line });
      inHunk = true;
      old = +header[1]; next = +header[2];
      left = column(languageOf(file.from ?? file.path));
      right = column(language);
      continue;
    }
    if (!inHunk) { metadata.push(line); continue; }
    const kind = line[0];
    if (![' ', '+', '-'].includes(kind)) {
      rows.push({ kind: 'note', text: line, missingNewline: kind === '\\' });
      continue;
    }
    const before = kind !== '+' ? left(old++, line.slice(1)) : null;
    const after = kind !== '-' ? right(next++, line.slice(1)) : null;
    width = Math.max(width, (before || after).text.length);
    rows.push({ kind, before, after });
  }
  const binary = metadata.some(line => line.startsWith('Binary files '));
  const special = metadata.filter(line => /^(old mode|new mode|rename |similarity |copy )/.test(line));
  if (!rows.length) {
    for (const line of metadata) rows.push({ kind: 'note', text: line });
  } else {
    rows.unshift(...special.map(text => ({ kind: 'note', text })));
  }
  if (truncated) rows.push({ kind: 'note', text: 'Preview limit reached · this file cannot be marked reviewed' });
  for (const row of rows) if (row.kind === 'note') width = Math.max(width, row.text.length);
  return { rows, width, truncated, binary, lastNumber: Math.max(old ?? 1, next ?? 1) - 1 };
}

// Prefer replacements with substantial shared text around a single edit.
// Ignore indentation and never count the same character at both ends.
function similarity(a, b) {
  if (a.length > 400 || b.length > 400) return 0;
  a = a.trim(); b = b.trim();
  const n = Math.min(a.length, b.length);
  let left = 0, right = 0;
  while (left < n && a[left] === b[left]) left++;
  while (right < n - left && a.at(-1 - right) === b.at(-1 - right)) right++;
  const score = (left + right) / Math.max(a.length, b.length, 1);
  return left + right >= 4 && score >= 0.65 ? score : 0;
}

// Maximum-weight monotone matches. Keep positional padding between anchors,
// but don't emphasize guessed edits there or in over-budget blocks.
function pair(rows, output, budget) {
  const old = rows.filter(r => r.before), next = rows.filter(r => r.after);
  const m = old.length, n = next.length, cost = m * n;
  let i = 0, j = 0;
  function pad(endOld, endNew) {
    while (i < endOld || j < endNew) output.push({ kind: 'pair',
      before: i < endOld ? old[i++].before : null, after: j < endNew ? next[j++].after : null });
  }
  if (cost && cost <= Math.min(4096, budget)) {
    const best = Array.from({ length: m + 1 }, () => new Float64Array(n + 1));
    for (let a = m - 1; a >= 0; a--) for (let b = n - 1; b >= 0; b--) {
      const score = similarity(old[a].before.text, next[b].after.text);
      best[a][b] = Math.max(best[a + 1][b], best[a][b + 1], score + best[a + 1][b + 1]);
    }
    for (let a = 0, b = 0; a < m && b < n;) {
      if (best[a][b] === best[a + 1][b]) { a++; continue; }
      if (best[a][b] === best[a][b + 1]) { b++; continue; }
      pad(a, b);
      output.push({ kind: 'pair', matched: true, before: old[i++].before, after: next[j++].after });
      a++; b++;
    }
    budget -= cost;
  }
  pad(m, n);
  return budget;
}

export function displayRows(rows, split, expanded) {
  const out = [];
  let i = 0, budget = 16000;
  while (i < rows.length) {
    const start = i;
    if (rows[i].kind === ' ') {
      while (i < rows.length && rows[i].kind === ' ') i++;
      const first = start + (start ? context : 0), last = i - (i < rows.length ? context : 0);
      if (last - first < 2) out.push(...rows.slice(start, i));
      else {
        out.push(...rows.slice(start, first));
        out.push({ kind: 'fold', id: first, count: last - first });
        if (expanded.has(first)) out.push(...rows.slice(first, last));
        out.push(...rows.slice(last, i));
      }
    } else if (split && ['+', '-'].includes(rows[i].kind)) {
      const changes = [], notes = [];
      for (const sign of ['-', '+']) {
        while (rows[i]?.kind === sign) {
          changes.push(rows[i++]);
          if (rows[i]?.missingNewline) notes.push(rows[i++]);
        }
      }
      budget = pair(changes, out, budget);
      out.push(...notes);
    } else out.push(rows[i++]);
  }
  return out;
}

// Emphasize the changed middle of a paired line, not shared indentation or suffix.
export function changedRange(text, other) {
  if (!other || text === other) return null;
  let first = 0, end = text.length, tail = other.length;
  while (first < end && text[first] === other[first]) first++;
  while (end > first && tail > first && text[end - 1] === other[tail - 1]) { end--; tail--; }
  if (first === 0 && end === text.length) return null;
  // Do not split a surrogate pair when two emoji share a high or low surrogate.
  if (/^[\udc00-\udfff]$/.test(text[first])) first--;
  if (/^[\udc00-\udfff]$/.test(text[end])) end++;
  return [first, end];
}

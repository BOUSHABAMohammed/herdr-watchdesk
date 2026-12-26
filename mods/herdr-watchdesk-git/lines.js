// Layout needs every height, but only visible cells need styled fragments.
// Parsed tabs are already expanded. Wide characters cannot straddle a wrap.
export function wrappedHeight(cell, columns) {
  if (!cell) return 0;
  const text = cell.text;
  if (!/[\t\u1100-\uffff]/.test(text)) return Math.max(1, Math.ceil(text.length / columns));
  let lines = 1, n = 0;
  for (const c of text) {
    const size = c === '\t' ? 4 - n % 4 : c.codePointAt(0) >= 0x1100 ? 2 : 1;
    if (n && n + size > columns) { lines++; n = 0; }
    n += size;
  }
  return lines;
}

// Keep source coordinates intact. Wrapped fragments are only for painting.
export function wrapCell(cell, columns) {
  if (!cell) return [];
  const lines = [[]];
  let n = 0, index = 0;
  for (const span of cell.spans) {
    for (const c of span.text) {
      const text = c === '\t' ? ' '.repeat(4 - n % 4) : c;
      const size = c.codePointAt(0) >= 0x1100 ? 2 : text.length;
      if (n && n + size > columns) { lines.push([]); n = 0; }
      const line = lines.at(-1), prev = line.at(-1);
      if (prev && prev.cls === span.cls && c !== '\t' && !prev.tab) prev.text += text;
      else line.push({ text, offset: index, cls: span.cls, tab: c === '\t' });
      index += c.length;
      n += size;
    }
  }
  return lines;
}

export function selectLines(rows, start, end, side) {
  const first = rows[start]?.[side]?.number;
  if (!first) return null;
  const step = end < start ? -1 : 1;
  let last = first;
  for (let i = start; i !== end + step; i += step) {
    const row = rows[i];
    if (!row || row.kind === 'fold') break;
    const n = row[side]?.number;
    if (!n) continue;
    if (Math.abs(n - first) >= 50 || Math.abs(n - last) > 1) break;
    last = n;
  }
  return { kind: 'line', side, start: Math.min(first, last), end: Math.max(first, last) };
}

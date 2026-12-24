import { div } from 'gpui-kit';
import { h_flex, v_flex, Scrollbar, Textarea, v_virtual_list } from 'gpui-base';
import { settings } from 'herdr';
import { palette } from './reviewer/palette.js';
import { changedRange } from './diff.js';
import { replySummary } from './replies.js';
import { describe } from './comments.js';
import { wrapCell } from './lines.js';
import { inspectFinding } from './jobs.js';

export const height = 24;
const green = '#52be8a', red = '#e67c85';

function code(spans, range, colors, t, emphasis) {
  const pieces = [];
  for (const span of spans) {
    const start = span.offset, end = start + span.text.length;
    let pos = start;
    for (const cut of [...(range || []), end]) {
      if (cut <= pos || cut > end) continue;
      const highlight = range && pos >= range[0] && pos < range[1];
      pieces.push(div().flex_none().text_color(colors[span.cls] ?? t.foreground)
        .when(Boolean(highlight), el => el.bg(emphasis)).child(span.text.slice(pos - start, cut - start)));
      pos = cut;
    }
  }
  return h_flex().h(height).items_center().whitespace_nowrap().children(pieces);
}

function column(view, entry, side, t, colors, gutter) {
  const { row, index, size } = entry;
  const both = !view.split, left = side === 'before';
  const cell = row[side], lines = entry[side];
  const kind = row.kind === 'pair' ? (left ? '-' : '+') : row.kind;
  const color = kind === '-' ? red : green;
  const changed = cell && kind !== ' ';
  const other = row.kind === 'pair' ? (left ? row.after : row.before) : null;
  const range = cell && changedRange(cell.text, other?.text);
  const a = view.range;
  const selected = cell && a && (both || side === a.side) && row[a.side]?.number >= a.start && row[a.side].number <= a.end;
  const number = value => div().w(gutter).h(height).flex_none().text_color(t.muted).text_size(11).child(String(value ?? ''));
  return h_flex().h(size).flex_1().min_w(0).px(6).items_start().overflow_hidden()
    .when(!both && left, el => el.border_r(1).border_color(t.border))
    .when(Boolean(changed), el => el.bg(color + '1c'))
    .when(!cell, el => el.bg(t.raised))
    .when(Boolean(selected), el => el.bg(t.selected))
    .when(Boolean(cell && view.version && !view.editor), el => el.cursor_text())
    .when(both, el => el.child(number(row.before?.number)))
    .child(number(both ? row.after?.number : cell?.number))
    .child(div().w(13).flex_none().text_color(color).child(changed ? kind : ''))
    .when(Boolean(cell), el => el.child(v_flex().children(lines.map(s => code(s, range, colors, t, color + '44')))));
}

function editor(view, t) {
  const { input, original, error } = view.editor;
  const action = (text, fn) => div().id('inline-' + text).px(8).py(4).rounded(5).bg(t.surface).cursor_pointer()
    .on_click((_, cx) => fn(cx)).child(text);
  return v_flex().h(144).p(8).gap(4).bg(t.raised).on_mouse_down('left', (_, cx) => cx.stop_propagation())
    .child(h_flex().gap(5).items_center().child(div().flex_1().min_w(0).truncate().child(error || describe(view.range)))
      .when(Boolean(original), el => el.child(action('Delete', cx => view.saveInline(cx, true))))
      .child(action('Cancel', cx => view.cancel(cx))).child(action(original ? 'Save' : 'Add', cx => view.saveInline(cx))))
    .child(Textarea.new(input).w_full().p(6).rounded(5).bg(t.background));
}

function line(view, entry, t, colors, gutter) {
  const { row } = entry;
  if (row.kind === 'editor') return div().h(144);
  const bar = h_flex().h(entry.size).w_full().items_center();
  if (row.kind === 'fold') return bar.px(12).bg(t.raised).text_color(t.accent).cursor_pointer()
    .child(`${view.expanded.has(row.id) ? '− Hide' : '+ Show'} ${row.count} unchanged lines`);
  if (row.kind === 'finding') {
    const f = row.finding;
    return bar.px(12).bg(t.raised).text_color(f.decision ? t.muted : f.severity === 'high' ? red : t.accent).cursor_pointer()
      .child(div().flex_1().min_w(0).truncate().child(`◆ #${f.id + 1} ${f.request ? 'requested' : f.decision ?? f.severity} · ${f.title}`));
  }
  if (row.kind === 'comment' && row.draft.reply) return v_flex().h(height * 2).px(12).bg(t.raised).cursor_pointer()
    .child(div().h(height).truncate().child(`You · ${row.draft.text.replace(/\s+/g, ' ')}`))
    .child(div().h(height).text_color(t.accent).truncate().child(`${row.draft.reply.label} · ${replySummary(row.draft.reply)}`));
  if (row.kind === 'comment') return bar.px(12).bg(t.selected).text_color(t.accent).cursor_pointer()
    .child(div().flex_1().min_w(0).truncate().child('✎ ' + row.draft.text.replace(/\s+/g, ' ')));
  if (row.kind === 'note') return bar.px(12).text_color(t.muted).truncate().child(row.text);
  if (!view.split) return bar.child(column(view, entry, row.after ? 'after' : 'before', t, colors, gutter));
  return bar.child(column(view, entry, 'before', t, colors, gutter)).child(column(view, entry, 'after', t, colors, gutter));
}

export function diffList(view, t) {
  const { rows, split, model } = view;
  const colors = palette('theme', t);
  const family = settings().font;
  const font = typeof family === 'string' && family || 'JetBrains Mono';
  const gutter = Math.max(2, String(model.lastNumber).length) * 7 + 6;
  const width = (view.width || 600) / (split ? 2 : 1);
  const cols = Math.max(4, Math.floor((width - (split ? gutter : 2 * gutter) - 42) / 8.5));
  if (view.paint?.rows !== rows || view.paint.cols !== cols || view.paint.editor !== view.editor) {
    const entries = rows.map((row, index) => {
      const before = wrapCell(row.before, cols), after = wrapCell(row.after, cols);
      return { row, index, before, after, size: height * Math.max(row.draft?.reply ? 2 : 1, before.length, after.length) };
    });
    if (view.editor) entries.splice(view.editor.at, 0, { row: { kind: 'editor' }, size: 144 });
    let y = 0;
    for (const entry of entries) { entry.top = y; y += entry.size; }
    view.paint = { rows, cols, editor: view.editor, entries, sizes: entries.map(e => e.size) };
  }
  const { entries, sizes } = view.paint;
  const list = v_virtual_list('git-lines', entries.length, sizes, i => String(entries[i].index ?? 'editor'), range =>
    entries.slice(range.start, range.end).map(entry => line(view, entry, t, colors, gutter)))
    .size_full().track_scroll(view.scroll);
  // Virtual rows cannot own handlers. Hit-test the measured row heights on the viewport.
  const zoom = settings().zoom || 1;
  const hit = e => {
    const p = e.local_position;
    if (!p || p.x < 0 || p.y < 0 || p.x / zoom >= view.width - 10 || p.y / zoom >= view.scroll.viewport_size().height) return;
    const y = p.y / zoom + view.scroll.offset().y;
    let lo = 0, hi = entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid].top + sizes[mid] <= y) lo = mid + 1; else hi = mid;
    }
    return entries[lo];
  };
  return div().id('diff-viewport').relative().overflow_hidden().flex_1().min_w(0).min_h(0).font_family(font).text_size(13)
    .on_size_change(({ width }, cx) => { if (width > 0 && view.width !== width / zoom) { view.width = width / zoom; cx.notify(); } })
    .on_mouse_down('left', (e, cx) => {
      const item = hit(e);
      if (!item || view.editor) return;
      const { row, index } = item;
      if (row.kind === 'fold') return view.fold(row.id, cx);
      if (row.kind === 'finding') return inspectFinding(view.selection, row.finding);
      if (row.kind === 'comment') return view.edit(row.draft, cx);
      const side = (split ? e.local_position.x / zoom >= width : row.after) ? 'after' : 'before';
      if (row[side]) view.begin(index, side, cx);
    })
    .on_mouse_move((e, cx) => {
      if (!view.drag || e.pressed_button !== 'left') return;
      const item = hit(e);
      if (item) view.extend(item.index, cx);
    })
    .on_window_mouse_up('left', (e, cx) => {
      if (!view.drag) return;
      const item = hit(e);
      if (item) view.finish(item.index, cx); else view.cancel(cx);
    })
    .child(list).child(Scrollbar.vertical('git-lines').viewport_from_layout().absolute().inset_0())
    .when(Boolean(view.editor), el => el.child(div().absolute().left(0).right(10)
      .top(entries[view.editor.at].top - view.scroll.offset().y).child(editor(view, t))));
}

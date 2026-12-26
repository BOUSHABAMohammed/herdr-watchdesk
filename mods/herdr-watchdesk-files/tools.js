import { div } from 'gpui-kit'
import { h_flex, v_flex, Scrollbar, v_virtual_list } from 'gpui-base'
import { notify } from 'herdr'
import { showHeading } from './markdown.js'

// Native offsets are UTF-16 and the selection end is exclusive. A selection
// ending just after a newline still refers to the preceding line.
export function lineReference(path, text, {start, end}) {
  let first = 1, last = 1
  const stop = Math.max(start, end - 1)
  for (let i = 0; i < stop; i++) {
    if (text[i] !== '\n') continue
    if (i < start) first++
    last++
  }
  return `${path}:${first}${last === first ? '' : `-${last}`}`
}

function copyItems(view, {root, path}) {
  const md = view.markdown
  const rows = [
    {label: 'Relative path', value: path},
    {label: 'Absolute path', value: root + (root.endsWith('/') ? '' : '/') + path},
  ]
  let selection = md?.selection
  if (view.code && (!md || md.source)) {
    const range = view.code.selected_range()
    const text = view.code.value()
    selection = text.slice(range.start, range.end)
    const value = lineReference(path, text, range)
    rows.push({label: `Line reference · ${value}`, value})
  }
  if (selection) rows.unshift({label: 'Selected text', value: selection})
  for (const block of md?.blocks ?? []) {
    rows.push({label: `Code · ${block.language || 'text'} · line ${block.line}`, block})
  }
  return rows
}

export function togglePanel(view, doc, kind, cx) {
  if (view.doc !== doc) return
  if (view.panel?.kind === kind) view.panel = null
  else {
    const rows = kind === 'contents' ? view.markdown?.headings : copyItems(view, doc)
    if (!rows?.length) return
    view.panel = {kind, rows}
  }
  cx.notify()
}

export function panelBody(view, t) {
  const panel = view.panel
  const {kind, rows} = panel
  const current = view.markdown?.heading
  const id = `reader-${kind}-list`, height = 26
  const list = v_virtual_list(id, rows.length, height, i => String(i), range =>
    rows.slice(range.start, range.end).map(row => h_flex().h(height).w_full().items_center()
      .pl(12 + ((row.depth || 1) - 1) * 12).pr(14).rounded(4).cursor_pointer().hover(s => s.bg(t.hover))
      .when(current === row, el => el.bg(t.selected))
      .child(div().min_w(0).truncate().child(row.label))))
    .size_full().on_item_click((key, c) => {
      const row = rows[Number(key)]
      if (!row || view.panel !== panel) return
      if (kind === 'contents') showHeading(view.markdown, row)
      else {
        const value = row.block ? view.markdown.text.slice(row.block.start, row.block.end) : row.value
        c.write_to_clipboard(value)
        notify({title: 'Copied', timeout: 1300})
      }
      view.panel = null
      c.notify()
    })
  return v_flex().flex_none().bg(t.surface).text_size(12).px(6).pb(5)
    .child(div().px(12).py(4).text_color(t.muted).child(kind === 'contents' ? 'Contents' : 'Copy'))
    .child(v_flex().relative().h(Math.min(rows.length, 6) * height).child(list)
      .child(Scrollbar.vertical(id).absolute().inset_0()))
}

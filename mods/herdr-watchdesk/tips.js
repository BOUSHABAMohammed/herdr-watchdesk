import { div } from 'gpui-kit'
import { Popup, v_flex } from 'gpui-base'
import { settings, terminalRows } from 'herdr'

// Bounds and viewport are window pixels. Popup does the final edge clamping,
// including keyboard opens where there may be no pointer bounds.
export function tipLayout(viewport, bounds, zoom, expanded) {
  const width = viewport.width / zoom, height = viewport.height / zoom
  const above = bounds ? bounds.y / zoom : 0
  const below = bounds ? height - (bounds.y + bounds.height) / zoom : height
  const right = bounds && bounds.x + bounds.width / 2 > viewport.width / 2
  const up = above > below
  /** @type {import('gpui-kit').Anchor} */
  const anchor = up ? (right ? 'bottom_right' : 'bottom_left') : (right ? 'top_right' : 'top_left')
  return {
    width: Math.min(336, Math.floor(width - 24)),
    height: Math.min(expanded ? 240 : 116, Math.floor(Math.max(above, below) - 16)),
    anchor, up, right,
  }
}

export function hideTip(v) {
  v.tip?.timer?.cancel()
  v.tip = null
}

function hover(v, id, on, cx) {
  if (v.menu || v.tip?.expanded) return
  if (!on && v.tip?.id !== id) return
  const visible = v.tip?.visible
  hideTip(v)
  if (visible) cx.notify()
  if (!on) return
  const tip = { id, visible: false, timer: null }
  v.tip = tip
  tip.timer = cx.timer.after(450, (c) => {
    if (v.tip !== tip) return
    tip.timer = null
    tip.visible = true
    c.notify()
  })
}

export function showDetails(v, id) {
  hideTip(v)
  v.tip = { id, expanded: true, visible: true, at: 0, last: 0 }
  v.detailScroll.scroll_to_item(0)
}

export function tipKey(v, key, id) {
  const tip = v.tip
  if (key === 'i' && id) {
    if (tip?.expanded) hideTip(v)
    else showDetails(v, id)
    return true
  }
  if (tip?.expanded && (key === 'pagedown' || key === 'pageup')) {
    const step = Math.max(1, Math.floor(v.detailScroll.viewport_size().height / 18) - 1)
    tip.at = Math.max(0, Math.min(tip.last, tip.at + (key === 'pagedown' ? step : -step)))
    v.detailScroll.scroll_to_item(tip.at)
    return true
  }
  if (tip) hideTip(v)
  return key === 'escape' && tip?.visible
}

// Split even unbroken paths into readable chunks without dropping characters.
// Normal wrapping handles variable glyph widths within each chunk.
export function wrapField(value, size) {
  const chars = Array.from(value)
  const lines = []
  for (let at = 0; at < chars.length;) {
    let end = Math.min(at + size, chars.length)
    if (end < chars.length) {
      let cut = end
      while (cut > at + size / 2 && !/[\s/\\]/.test(chars[cut - 1])) cut--
      if (cut > at + size / 2) end = cut
    }
    lines.push(chars.slice(at, end).join(''))
    at = end
  }
  return lines
}

function fullText(v, fields, width) {
  const size = Math.max(4, Math.floor((width - 32) / 8))
  const lines = fields.flatMap((s) => wrapField(s, size))
  v.tip.last = lines.length - 1
  return v_flex().id('focus-details').min_h(0).overflow_y_scrollbar().track_scroll(v.detailScroll)
    .children(lines.map((s) => div().flex_none().min_w(0).whitespace_normal().child(s)))
}

function card(v, info, layout) {
  const box = v_flex().id('focus-tip').w(layout.width).max_h(layout.height).overflow_hidden()
    .px(10).py(7).rounded(7).border_1().border_color(v.t.border).bg(v.t.popover).shadow_md()
    .text_color(v.t.foreground).font_normal().text_size(12).line_height('18px')
    .accessibility_label(info.hint)
  if (v.tip.expanded) {
    return box.child(fullText(v, info.lines, layout.width))
      .child(div().flex_none().truncate().text_color(v.t.muted).child(
        // The paging keys reach the sidebar only. Clicking outside always works.
        v.handle.is_focused() && !v.searching ? 'PgUp / PgDn · Esc to close' : 'Click outside to close'))
      .on_click((_, cx) => cx.stop_propagation())
      .on_mouse_down('right', (_, cx) => cx.stop_propagation())
      .on_mouse_down_out((_, cx) => { hideTip(v); cx.notify() })
  }
  box.role('tooltip')
  for (const [index, value] of info.summary.entries()) {
    const line = div().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_middle()
    box.child((index ? line.text_color(v.t.muted) : line.font_medium()).child(value))
  }
  const footer = info.keys ? 'I details · ' + info.keys : 'Right-click for details'
  return box.child(div().truncate().text_size(11).text_color(v.t.muted).child(footer))
}

export function preview(v, item, info) {
  if (!v.options.preview_output || !item?.agent || item.ended || item.id.includes('/')) return info
  const total = terminalRows(item.id, 0, 1)?.total
  if (!total) return info
  const frame = terminalRows(item.id, Math.max(0, total - 8), Math.min(8, total))
  if (!frame || frame.total !== total) return info
  const lines = frame.rows.map(r => r.cells.map(c => c.text || ' ').join('').trim()).filter(Boolean).slice(-3)
  return { ...info, summary: [info.title, ...lines, ...info.summary.slice(1)], lines: [...info.lines, ...lines] }
}

// Shortcuts for this kind of row, in the Spaces tree.
function keyHint(v, item) {
  if (!item) return ''
  if (v.state.page === 'Hidden Spaces') return item.kind === 'space' ? 'R rename' : ''
  if (v.state.page !== 'Spaces') return ''
  // Search folds and reorders nothing; a focused project reorders nothing.
  const reorder = v.query || v.state.concentrate ? '' : ' · ⌥↑↓ reorder'
  return item.kind === 'space' ? 'R rename' + (v.query ? '' : ' · Z fold/unfold all') + reorder
    : item.kind === 'tab' ? 'R rename · M move' + reorder
    : item.pane && !item.ended ? 'R rename · M move' : ''
}

export function rowTip(v, row, id, info, item = undefined, keys = true) {
  row.on_hover((on, cx) => hover(v, id, on, cx))
    .on_mouse_move((e) => {
      if (v.tip?.id === id && !v.tip.expanded) v.tip.bounds = e.bounds
    })
  if (!v.tip?.visible || v.tip.id !== id || v.menu) return
  const viewport = globalThis.window?.viewport_size?.()
  if (!viewport) return
  const mouse = !v.tip.expanded && globalThis.window.mouse_position?.()
  const bounds = v.tip.bounds || (mouse && { ...mouse, width: 0, height: 0 })
  const layout = tipLayout(viewport, bounds, Number(settings().zoom) || 1, v.tip.expanded)
  if (layout.width < 80 || layout.height < 54) return
  // An absolute one-pixel trigger keeps the hovered row and its hit area stable.
  const anchor = Popup.new('focus-tip-anchor', div()).absolute().size(1)
  if (layout.up) anchor.top(0)
  else anchor.bottom(0)
  if (layout.right) anchor.right(0)
  else anchor.left(0)
  const hinted = { ...info, keys: keys ? keyHint(v, item) : '' }
  row.relative().child(anchor.anchor(layout.anchor).content(card(v, preview(v, item, hinted), layout)))
}

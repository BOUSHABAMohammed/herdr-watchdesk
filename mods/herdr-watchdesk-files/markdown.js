import { div } from 'gpui-kit'
import { h_flex, v_flex, TextView } from 'gpui-base'
import { notify } from 'herdr'

export const isMarkdown = name => /\.(?:md|markdown|mdx)$/i.test(name)

// Keep parsing and layout bounded independently of Herdr's file read limit.
// Dense tables and code fences are much more expensive than prose of the same size.
const maxUnits = 65536, maxLines = 1600
const alerts = { NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Warning', CAUTION: 'Caution' }

export function prepareMarkdown(text) {
  let end = Math.min(text.length, maxUnits)
  if (end < text.length) {
    const newline = text.lastIndexOf('\n', end - 1)
    if (newline >= 0) end = newline + 1
    else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--
  }
  const lines = text.slice(0, end).split('\n', maxLines + 1)
  const limited = end < text.length || lines.length > maxLines
  if (lines.length > maxLines) lines.length = maxLines
  // Never rely on our fence detection for media safety: native Markdown may
  // interpret nested lists, quotes and incomplete fences differently. Escape
  // every image opener, even in examples; Source always retains literal text.
  const headings = [], blocks = [], anchors = new Map()
  let fence, block, offset = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], start = offset
    offset += line.length + 1
    if (line.includes('![')) lines[i] = line.replaceAll('![', '!\\[')
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (close && close[0] === fence[0] && close.length >= fence.length) {
        if (start > block.start) blocks.push({...block, end: start})
        fence = null
      }
      continue
    }
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(line)
    if (marker && (marker[1][0] === '~' || !marker[2].includes('`'))) {
      fence = marker[1]
      block = {start: offset, line: i + 2, language: marker[2].trim().split(/\s+/, 1)[0]}
      continue
    }
    const heading = /^ {0,3}(#{1,6})[ \t]+(.+)/.exec(line)
    if (heading) {
      const label = heading[2].trim().replace(/[ \t]#+$/, '').trimEnd().replace(/[`*]/g, '')
      if (!label) continue
      const base = label.toLowerCase().replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '').replaceAll(' ', '-')
      let slug = base, suffix = anchors.get(base) ?? 0
      while (anchors.has(slug)) slug = `${base}-${++suffix}`
      anchors.set(base, suffix)
      anchors.set(slug, 0)
      headings.push({label, slug, depth: heading[1].length, line: i + 1})
    }
    if (line.includes('[!')) lines[i] = lines[i].replace(/^ {0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/, (_, kind) => `> **${alerts[kind]}** ·`)
  }
  return { preview: lines.join('\n'), limited, headings, blocks }
}

// Herdr can reveal direct scroll children but not a heading in a TextView.
// Keep a single native view and start it at the selected line on demand.
export function showHeading(doc, heading) {
  doc.heading = heading
  doc.section = heading ? doc.preview.split('\n').slice(heading.line - 1).join('\n') : null
  doc.selection = null
}

export function openAnchor(doc, fragment) {
  let slug
  try { slug = decodeURIComponent(fragment).toLowerCase() } catch { return false }
  const heading = doc.headings.find(item => item.slug === slug)
  if (!heading) return false
  showHeading(doc, heading)
  return true
}

function follow(doc, url, cx) {
  if (/^https?:\/\/[^\s\\]+$/i.test(url)) return cx.open_url(url)
  if (doc.follow?.(url, cx)) return
  const body = url.startsWith('#') ? 'Heading not found in this preview.' : 'Use a web link or a relative Markdown link in the center Reader.'
  notify({title: 'Link not opened', body, level: 'info', timeout: 2500})
}

export function markdownBody(doc, t, compact = false) {
  const size = compact ? 14 : 15
  const heading = doc.heading
  const key = heading ? `${doc.id}-${heading.line}` : doc.id
  const text = doc.section ?? doc.preview
  const column = v_flex().w_full().max_w(800).flex_none().min_w(0)
    .px(compact ? 14 : 26).pt(compact ? 14 : 24).pb(44)
    .text_size(size).line_height(`${size + 8}px`).text_color(t.foreground)
    .when(doc.limited, el => el.child(div().p(10).mb(14).rounded(6).bg(t.surface).text_color(t.ansi3)
      .text_size(12).child('Partial preview · Switch to Source to read more.')))
    .child(text.trim() ? TextView.markdown(`markdown-${key}`, text)
      .raw_html(false).selectable(true).scrollable(false)
      .on_selection_change(value => { if (heading === doc.heading && !doc.source) doc.selection = value?.text })
      .on_link_click((url, cx) => follow(doc, url, cx))
      : div().text_color(t.muted).child(doc.limited ? 'No text in this preview.' : 'Empty document'))
    .when(doc.limited, el => el.child(div().mt(16).text_size(12).text_color(t.muted).child('End of preview · Continue in Source.')))
  return v_flex().id(`document-${key}`).flex_1().min_h(0).min_w(0)
    .overflow_y_scrollbar().items_center().child(column)
}

export function modeSwitch(source, toggle, t, compact = false) {
  const tab = (label, selected) => h_flex().id(`reader-${label.toLowerCase()}`).h(22).px(8)
    .items_center().rounded(5).text_size(12).text_color(selected ? t.foreground : t.muted)
    .accessibility_label(`Show Markdown ${label.toLowerCase()}`)
    .when(selected, el => el.bg(t.selected).font_medium())
    .when(!selected, el => el.cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_, cx) => toggle(cx)))
    .child(label)
  if (compact) return tab(source ? 'Preview' : 'Source', false)
  return h_flex().flex_none().p(2).gap(2).rounded(7).bg(t.background)
    .child(tab('Preview', !source)).child(tab('Source', source))
}

// Native Files limits apply to both the sidebar fallback and the center Reader.
import { div } from 'gpui-kit'
import { Editor, EditorState } from 'gpui-base'
import { readTextFile, settings, theme } from 'herdr'
import { linkAvailable } from './navigation.js'
import { isMarkdown, markdownBody, modeSwitch, openAnchor, prepareMarkdown } from './markdown.js'

const languages = { ts: 'js', tsx: 'js', mts: 'js', cts: 'js', jsx: 'js', mjs: 'js', toml: 'yaml',
  jsonc: 'json', svelte: 'html', vue: 'html' }
let sequence = 0

function editor(language, value) {
  const t = theme()
  return EditorState.new({language, value, readonly: true, syntax: {
    keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6,
    heading: t.accent, strong: t.foreground, emphasis: t.ansi5, code: t.ansi2, quote: t.muted, list: t.ansi3, link: t.ansi4,
  }})
}

export function releaseSource(view) {
  view.panel = null
  view.request = null
  view.markdown = null
  view.code?.release()
  view.code = null
  view.fileError = null
}

export function loadSource(view, location, current, cx) {
  const { root, path, on, history } = location
  const entry = history?.entries[history.index]
  const source = view.markdown?.source ?? false // manual reload of the same document
  releaseSource(view)
  const request = view.request = {}
  const valid = () => view.request === request && current()
  cx.spawn(async c => {
    try {
      if (entry?.linked) {
        const available = await linkAvailable(location)
        if (!valid()) return
        if (!available) { view.fileError = 'Linked document unavailable or outside the project. Use Back to return.'; return }
      }
      const text = await readTextFile(`${root.endsWith('/') ? root : root + '/'}${path}`, { on })
      if (!valid()) return
      if (text === null) { view.fileError = 'This file is no longer available'; return }
      if (text.includes('\0')) { view.fileError = 'Binary file · no text preview'; return }
      view.panel = null
      const name = path.split('/').pop()
      const ext = name.includes('.') ? name.split('.').pop().toLowerCase() : 'txt'
      const value = text.length > 400000 ? text.slice(0, 400000) + '\n… (file truncated)' : text
      if (isMarkdown(name)) {
        const doc = {id: ++sequence, text: value, ...prepareMarkdown(text), source,
          follow: (url, c) => view.markdown === doc && !doc.source && location.follow?.(url, doc, c)}
        if (entry?.fragment) openAnchor(doc, entry.fragment)
        if (source) view.code = editor('markdown', value)
        view.markdown = doc
      } else {
        view.code = editor(Object.hasOwn(languages, ext) ? languages[ext] : ext, value)
      }
    } catch {
      if (valid()) view.fileError = 'Cannot preview this file (binary, too large, or unreadable)'
    } finally {
      if (valid()) c.notify()
    }
  })
}

export function toggleSource(view, doc, cx) {
  if (!doc || view.markdown !== doc) return
  if (!doc.source) view.code ??= editor('markdown', doc.text)
  view.panel = null
  doc.selection = null
  doc.source = !doc.source
  cx.notify()
}

export function sourceSwitch(view, t, compact = false) {
  const doc = view.markdown
  return modeSwitch(doc.source, cx => toggleSource(view, doc, cx), t, compact)
}

export function sourceBody(view, t, compact = false) {
  if (view.markdown && !view.markdown.source) return markdownBody(view.markdown, t, compact)
  if (!view.code) return div().p(12).text_color(t.dim).child(view.fileError || 'Loading file…')
  const font = settings()
  return Editor.new(view.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
}

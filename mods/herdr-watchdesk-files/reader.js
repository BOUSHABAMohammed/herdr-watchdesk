import { div, svg } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { checking, keys, layout, nextCommand, run, settings, shared, spaces, theme } from 'herdr'
import { openAnchor, showHeading } from './markdown.js'
import { panelBody, togglePanel } from './tools.js'
import { relativeDocument, visit } from './navigation.js'
import { loadSource, releaseSource, sourceBody, sourceSwitch } from './source.js'

// The three layout mods share a VM. Unlike setShared, this one slot never writes
// a path to disk. Only the mounted Reader owns an EditorState.
const slot = Symbol.for('watchdesk.reader.v1')
const select = child => run('layout.select', { stack: 'review-stack', child })
export const selection = () => globalThis[slot]

function stack(node = layout()) {
  if (!node || node.hidden) return null
  if (node.id === 'review-stack') return node
  for (const child of node.children ?? []) {
    if (node.type === 'stack' && node.active !== child.id) continue
    const match = stack(child)
    if (match) return match
  }
  return null
}

// Herdr confines imports to each mod. Keep in sync with Git's centerSafe;
// the same binding fixtures exercise both guards.
export function centerSafe() {
  try {
    const name = shared('layout')
    if (!name) return false
    const section = `layout:${name}`
    const specific = new Set(['terminal', 'mod:herdr-watchdesk', 'mod:herdr-watchdesk-tabs', 'mod:herdr-watchdesk-git', 'mod:herdr-watchdesk-files'])
    const bindings = keys().filter(b => b.section === 'global' || b.section === section || specific.has(b.section))
    const local = new Set(bindings.filter(b => b.section === section).map(b => b.keys))
    const active = bindings.filter(b => b.section !== 'global' || !local.has(b.keys))
    if (active.some(b => /^(?:tab|pane|space)\.close(?::|$)/.test(b.action))) return false
    return [['cmd-w', 'herdr-watchdesk.close-tab'], ['cmd-shift-w', 'herdr-watchdesk.close-pane']]
      .every(([key, action]) => {
        const matches = active.filter(b => b.keys === key)
        return matches.filter(b => !specific.has(b.section)).length === 1 && matches.every(b => b.action === action)
      })
  } catch { return false }
}

function owner(doc) {
  return spaces().find(s => s.id === doc.space)?.tabs?.find(t => t.id === doc.tab)
}

function active(doc) {
  return spaces().some(s => s.active && s.id === doc.space && s.tabs?.some(t => t.active && t.id === doc.tab))
}

function navigate(doc, history) {
  if (selection() !== doc || !active(doc) || stack()?.active !== 'reader-preview') return false
  return openReader({space: doc.space, cwd: doc.root, on: doc.on}, history.entries[history.index].path, history)
}

export function openReader({ space, cwd: root, on }, path, history) {
  const tab = spaces().find(s => s.active && s.id === space)?.tabs?.find(t => t.active)?.id
  if (!tab || !centerSafe() || !stack()?.children?.some(n => n.id === 'reader-preview' &&
      n.content?.mod === 'herdr-watchdesk-files' && n.content.props?.reader)) return false
  const old = selection()
  const same = old && old.space === space && old.tab === tab && old.root === root && old.on === on
  history ??= visit(same ? old.history : null, path)
  old?.discard()
  const doc = { space, tab, root, on, path, history,
    move(delta) {
      const index = history.index + delta
      if (history.entries[index]) navigate(doc, {entries: history.entries, index})
    },
    follow(url, markdown, cx) {
      if (selection() !== doc || !active(doc) || stack()?.active !== 'reader-preview') return false
      const target = url.startsWith('#') ? path : relativeDocument(path, url)
      const fragment = url.includes('#') ? url.slice(url.indexOf('#') + 1) : ''
      if (target === path && markdown && openAnchor(markdown, fragment)) {
        cx.notify()
        return true
      }
      return target && target !== path && navigate(doc, visit(history, target, true, fragment))
    },
    discard() {
      if (selection() !== doc) return
      delete globalThis[slot]
      doc.release?.()
    },
    close() {
      if (selection() !== doc) return
      doc.discard()
      if (stack()?.active === 'reader-preview') select('main')
    },
    show() {
      if (selection() !== doc || !active(doc) || !centerSafe()) return
      const visible = stack()?.active === 'reader-preview'
      select('reader-preview')
      if (visible) {
        run('herdr-watchdesk-files.read')
        run('herdr-watchdesk-tabs.reader-title')
      }
    },
  }
  globalThis[slot] = doc
  doc.show()
  return true
}

// Reuse Files' existing safety/refresh tick. No file polling or Reader timer.
export function guardReader() {
  const doc = selection()
  if (!doc) return
  if (!owner(doc) || !centerSafe()) {
    doc.close()
    run('herdr-watchdesk-tabs.reader-title')
  } else if (!active(doc) && stack()?.active === 'reader-preview') select('main')
}

function breadcrumbs(doc, t) {
  const parts = doc.path.split('/')
  const file = parts.pop()
  const root = doc.root.split(/[\\/]/).filter(Boolean).pop() || '/'
  const parent = [root, ...parts].join('  ›  ')
  return h_flex().id('reader-location').flex_1().min_w(0).items_center().gap(6).tooltip(doc.path)
    .child(div().min_w(0).max_w('50%').truncate().text_color(t.muted).child(parent))
    .child(div().text_color(t.dim).child('›'))
    .child(div().min_w(0).truncate().font_medium().child(file))
}

export class Reader {
  init(cx) {
    if (checking()) return
    this.focus = cx.focus_handle()
    if (selection()) this.focus.focus()
    cx.spawn(async c => {
      for (;;) {
        const command = await nextCommand()
        if (command === 'read' || command === 'focus') {
          this.focus.focus()
          c.notify()
        }
      }
    })
  }

  load(doc, cx) {
    this.doc = doc
    doc.release = () => {
      if (this.doc !== doc) return
      this.doc = null
      // Herdr paints the hidden stack child's last frame once before rebuilding
      // it on reopen. Empty the buffer now, but keep that frame's handle valid.
      if (this.code) {
        this.code.set_value('')
        this.retired = this.code
        this.code = null
      }
      releaseSource(this)
    }
    loadSource(this, doc, () => selection() === doc, cx)
  }

  close() {
    releaseSource(this)
    this.doc?.discard()
    this.retired?.release()
    this.retired = null
  }

  render(cx) {
    if (checking()) return div()
    const doc = selection()
    if (!doc || !active(doc) || !centerSafe()) {
      // A saved stack choice may survive an app restart; a document must not.
      if (stack()?.active === 'reader-preview') select('main')
      return div()
    }
    if (this.retired) {
      const old = this.retired
      this.retired = null
      cx.spawn(() => old.release())
    }
    if (this.doc !== doc) this.load(doc, cx)
    const t = theme()
    return v_flex().id('reader').size_full().min_h(0).bg(t.background).text_color(t.foreground)
      .on_size_change(({width}, c) => {
        const logical = width / (settings().zoom || 1)
        const size = logical < 300 ? 'compact' : logical < 500 ? 'narrow' : undefined
        if (size === this.toolbarSize) return
        this.toolbarSize = size
        c.notify()
      })
      .track_focus(this.focus).on_key_down((e, c) => {
        c.stop_propagation()
        if (e.key !== 'escape') return
        if (!this.panel) return doc.close()
        this.panel = null
        c.notify()
      })
      .child(this.toolbar(doc, t))
      .when(Boolean(this.panel), el => el.child(panelBody(this, t)))
      .child(sourceBody(this, t, Boolean(this.toolbarSize)))
  }

  toolbar(doc, t) {
    const narrow = Boolean(this.toolbarSize)
    const button = (id, label, child, click) => h_flex().id(id).size(26).flex_none().rounded(5)
      .items_center().justify_center().cursor_pointer().hover(s => s.bg(t.hover))
      .tooltip(label).accessibility_label(label).on_click(click).child(child)
    const row = () => h_flex().h(narrow ? 32 : 36).px(narrow ? 5 : 10).gap(narrow ? 3 : 8)
      .items_center().flex_none().bg(t.surface).text_size(13)
    const location = row().children([-1, 1].map(delta => {
      const back = delta < 0, entry = doc.history.entries[doc.history.index + delta]
      const glyph = back ? '←' : '→'
      return entry ? button(back ? 'reader-back' : 'reader-forward', `${back ? 'Back' : 'Forward'} · ${entry.path}`, glyph, () => doc.move(delta))
        : h_flex().size(26).flex_none().items_center().justify_center().text_color(t.dim).child(glyph)
    })).child(breadcrumbs(doc, t))
    // Keep Close with the filename. Only move the document tools to a second row.
    const actions = narrow ? row().id('reader-actions') : location
    const preview = this.markdown && !this.markdown.source
    if (preview && this.markdown.headings.length) {
      actions.child(button('reader-contents', 'Table of contents', '☰', (_, c) => togglePanel(this, doc, 'contents', c)))
    }
    if (preview && this.markdown.heading) {
      actions.child(button('reader-top', 'Show full preview from top', '↑', (_, c) => {
        if (this.doc !== doc || !this.markdown) return
        showHeading(this.markdown, null)
        this.panel = null
        c.notify()
      }))
    }
    actions.child(this.markdown ? sourceSwitch(this, t, this.toolbarSize === 'compact') : div().text_size(11).text_color(t.muted).child('Read only'))
      .when(narrow, el => el.child(div().flex_1()))
      .child(button('reader-copy', 'Copy text, path or reference', '⧉', (_, c) => togglePanel(this, doc, 'copy', c)))
      .child(button('reader-refresh', 'Reload file', '↻', (_, c) => {
        if (selection() !== doc) return
        this.load(doc, c)
        c.notify()
      }))
    location.child(button('reader-close', 'Close Reader (Esc)', svg('mods/pane/close.svg').size(12), () => doc.close()))
    return narrow ? v_flex().flex_none().child(location).child(actions) : location
  }
}

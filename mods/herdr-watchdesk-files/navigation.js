import { exec } from 'herdr'
import { isMarkdown } from './markdown.js'

// Entries never retain a view, request, callback or document body.
export function visit(previous, path, linked = false, fragment = '') {
  const entries = previous ? previous.entries.slice(0, previous.index + 1) : []
  const current = entries.at(-1)
  if (current?.path === path && current.linked === linked && (current.fragment ?? '') === fragment) return previous
  if (current?.path === path) entries.pop()
  entries.push(fragment ? {path, linked, fragment} : {path, linked})
  if (entries.length > 20) entries.shift()
  return { entries, index: entries.length - 1 }
}

export function relativeDocument(from, url) {
  if (!url || url.length > 4096 || url.includes('?')) return null
  const raw = url.split('#', 1)[0]
  if (!isMarkdown(raw) || raw.startsWith('/') || /%2f/i.test(raw)) return null
  const parts = from.split('/').slice(0, -1)
  try {
    for (const token of raw.split('/')) {
      const name = decodeURIComponent(token)
      if (!name || /[\\:\x00-\x1f\x7f]/.test(name) || /^\.git$/i.test(name)) return null
      if (name === '.') continue
      if (name === '..') {
        if (!parts.length) return null
        parts.pop()
      } else parts.push(name)
    }
  } catch { return null }
  const path = parts.join('/')
  return parts.length <= 40 && isMarkdown(path) && (path !== from || url.includes('#')) ? path : null
}

// A link is not a file picked in Files. Recheck every component on the owning
// machine before each read (including refresh/history). Fail closed without sh.
// As with Files, use trusted projects: checking and opening aren't atomic.
export async function linkAvailable({root, path, on}) {
  if (!root.startsWith('/')) return false
  const check = 'p=$1; shift; for name do p="$p/$name"; [ ! -L "$p" ] || exit 1; done; test -f "$p"'
  const result = await exec('sh', ['-c', check, 'reader', root, ...path.split('/')], {on})
  return result.code === 0
}

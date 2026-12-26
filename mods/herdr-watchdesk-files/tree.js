import { div, image, svg } from 'gpui-kit'
import { h_flex, v_flex, Scrollbar, v_virtual_list } from 'gpui-base'

export const TOTAL = 5000
export const ROW_HEIGHT = 26
const types = new Map()
for (const [icon, extensions] of Object.entries({
  markdown: 'md markdown mdx', javascript: 'js mjs cjs jsx', typescript: 'ts mts cts tsx',
  python: 'py pyi pyw', data: 'json jsonc jsonl', config: 'yaml yml toml ini cfg conf properties',
  shell: 'sh bash fish zsh ps1 bat cmd', style: 'css scss sass less',
  code: 'html htm xml vue svelte rs go rb java c cpp h hpp cs swift kt php lua sql',
  picture: 'svg png gif webp jpg jpeg bmp heic ico', lock: 'lock',
})) for (const ext of extensions.split(' ')) types.set(ext, icon)

const names = new Map([
  ['package.json', 'package'], ['package-lock.json', 'lock'], ['pnpm-lock.yaml', 'lock'],
  ['cargo.toml', 'package'], ['pyproject.toml', 'package'], ['makefile', 'config'],
  ['dockerfile', 'config'], ['license', 'license'], ['readme', 'markdown'],
  ['.gitignore', 'git'], ['.gitattributes', 'git'], ['.gitmodules', 'git'],
])

// Resolve only visible entries. No per-file reads or assets derived from user paths.
export function fileIcon(name) {
  const lower = name.toLowerCase()
  if (lower === '.env' || lower.startsWith('.env.')) return 'lock'
  const dot = lower.lastIndexOf('.')
  return names.get(lower) ?? (dot < 0 ? undefined : types.get(lower.slice(dot + 1))) ?? 'file'
}

// Keep only lightweight descriptors between paints. Never retain GPUI elements.
export function flatten(entries, folders) {
  const rows = []
  function visit(prefix, depth) {
    if (depth > 40) return
    for (const { name, dir } of entries.get(prefix) ?? []) {
      if (rows.length >= TOTAL) return
      const path = prefix ? `${prefix}/${name}` : name
      const open = dir && folders.has(path)
      rows.push({ name, path, dir, depth, open })
      if (open) visit(path, depth + 1)
    }
  }
  visit('', 0)
  return rows
}

function folderColor(name, t) {
  switch (name.toLowerCase()) {
    case 'src': case 'lib': return t.ansi4
    case 'tests': case 'test': return t.ansi2
    case 'docs': return t.ansi6
    case '.github': case '.gitlab': return t.ansi5
    default: return t.ansi3
  }
}

export function fileRow({ name, path, dir, depth, open }, mark, t, selected) {
  const icon = dir ? svg(`mods/herdr-watchdesk-files/icons/folder${open ? '-open' : ''}.svg`).text_color(folderColor(name, t))
    : image(`mods/herdr-watchdesk-files/icons/${fileIcon(name)}.svg`)
  return h_flex().id(path).h(ROW_HEIGHT).flex_none().pl(6 + depth * 15).pr(8).gap(6).items_center()
    .rounded(5).cursor_pointer().when(selected, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
    .child(h_flex().items_center().w(11).flex_none().when(depth > 0, el => el.h_full().border_l(1).border_color(t.border))
      .when(dir, el => el.child(svg(`mods/files/chevron-${open ? 'down' : 'right'}.svg`).size(11).text_color(t.dim))))
    .child(icon.size(16).flex_none())
    .child(div().flex_1().min_w(0).truncate().child(name))
    .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === 'A' ? t.ansi2 : mark === 'M' ? t.ansi3 : t.ansi1).child(mark)))
}

export function fileTree(rows, root, marks, activate, t, selected) {
  const id = 'files-tree'
  const prefix = root.endsWith('/') ? root : `${root}/`
  // Virtual items cannot own event handlers. Route by path, not by the row's index.
  const list = v_virtual_list(id, rows.length, ROW_HEIGHT, i => rows[i].path, range =>
    rows.slice(range.start, range.end).map(item => fileRow(item, marks[prefix + item.path], t, item.path === selected)))
    .size_full().on_item_click(activate)
  return v_flex().relative().flex_1().min_h(0).child(list)
    .child(Scrollbar.vertical(id).absolute().inset_0())
}

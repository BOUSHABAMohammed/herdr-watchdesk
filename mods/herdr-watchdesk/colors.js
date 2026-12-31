import { machines } from 'herdr'

// Space colors are theme tokens, so they follow light and dark themes.
export const swatches = [
  ['ansi1', 'Red'], ['ansi2', 'Green'], ['ansi3', 'Yellow'], ['ansi4', 'Blue'],
  ['ansi5', 'Magenta'], ['ansi6', 'Cyan'], ['ansi9', 'Bright red'], ['ansi12', 'Bright blue'],
]
const palette = [
  ['#ee879b', 'Rose'], ['#70b8ff', 'Sky'], ['#78d7ba', 'Mint'], ['#e7ab69', 'Apricot'],
  ['#ba9aff', 'Iris'], ['#a7ca66', 'Leaf'], ['#eb91dc', 'Orchid'], ['#67c9d9', 'Lagoon'],
  ['#f59378', 'Coral'], ['#98a4ec', 'Periwinkle'], ['#d3bb70', 'Honey'], ['#94afc3', 'Steel'],
  ['#bd667f', 'Berry'], ['#548cc9', 'Azure'], ['#40a58c', 'Jade'], ['#cb824b', 'Copper'],
  ['#936cd9', 'Violet'], ['#709744', 'Moss'], ['#bd65b3', 'Plum'], ['#329aad', 'Teal'],
  ['#d96954', 'Terracotta'], ['#737dc4', 'Indigo'], ['#aa913b', 'Ochre'], ['#778da1', 'Slate'],
]
const tokens = new Set(swatches.map(([token]) => token))
export const isHex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
export const resolveColor = (theme, token) => isHex(token) ? token : theme[token]

export const memberIds = (project) => project.spaceIds ?? [project.id]

// Restoring an uncolored member ahead of a colored one must not mask the
// assignment. Preserve native order for conflicts without rewriting members.
export function projectColor(state, project) {
  for (const id of memberIds(project)) {
    const token = state.colors?.[id]
    if (tokens.has(token) || isHex(token)) return token
  }
  return null
}

export function setProjectColor(state, project, token) {
  const colors = (state.colors ??= {})
  for (const id of memberIds(project)) {
    if (tokens.has(token) || isHex(token)) colors[id] = token
    else if (token === 'none') colors[id] = 'none'
    else delete colors[id]
  }
}

// Native space id -> the shared project token for guides, labels and selection.
export function spaceTints(state, projects) {
  const tints = new Map()
  for (const project of projects) {
    const token = projectColor(state, project)
    if (token) for (const id of memberIds(project)) tints.set(id, token)
  }
  return tints
}

// ANSI colors are not necessarily readable as text, especially in light themes.
function rgb(hex) {
  if (!/^#[\da-f]{6}([\da-f]{2})?$/i.test(hex)) return
  return [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16))
}

function mix(from, to, amount) {
  return from.map((c, i) => Math.round(c + (to[i] - c) * amount))
}

function hex(rgb) {
  return '#' + rgb.map(c => c.toString(16).padStart(2, '0')).join('')
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(c => c <= 10 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Keep the chosen hue, moving toward black or white only when contrast requires it.
export function sidebarInk(ink, surface, hover = surface, ratio = 4.5) {
  const source = rgb(ink), base = rgb(surface)
  if (!source || !base) return ink
  // Hover may be a translucent white/black overlay, not a solid surface.
  const alpha = hover?.length === 9 ? parseInt(hover.slice(7), 16) / 255 : 1
  const backgrounds = [base, mix(base, rgb(hover) || base, alpha)].map(luminance)
  const end = luminance(base) > 0.179 ? [0, 0, 0] : [255, 255, 255]
  for (let step = 0; step <= 20; step++) {
    const candidate = mix(source, end, step / 20)
    const light = luminance(candidate)
    if (backgrounds.every(bg => (Math.max(bg, light) + 0.05) / (Math.min(bg, light) + 0.05) >= ratio))
      return step ? hex(candidate) : ink
  }
  return hex(end)
}

export function headerFill(v, i) {
  const base = rgb(v.t.chrome)
  const tint = rgb(i.active && v.options.project_highlight !== false
    ? resolveColor(v.t, projectColor(v.state, i)) || v.t.accent : v.t.foreground)
  return base && tint ? hex(mix(base, tint, v.headerStyle.tint / 100)) : v.t.surface
}

export function paneSelection(t, token) {
  const base = rgb(t.chrome), accent = resolveColor(t, token) || t.accent, tint = rgb(accent)
  const fill = base && tint ? hex(mix(base, tint, 0.15)) : t.selected
  return { fill, bar: sidebarInk(accent, fill, t.chrome, 3), title: sidebarInk(t.foreground, fill) }
}

// A ready machine can briefly report a partial layout. Require sustained
// absence; never persist the grace timer or age it across disconnections.
const absentSince = new WeakMap()
export function pruneColors(state, spaces, keep = undefined, now = Date.now()) {
  if (state.transferring || Object.keys(state.pendingMoves ?? {}).length) {
    absentSince.delete(state)
    return
  }
  if (!state.colors && !state.colorBaseline) return
  const ready = new Set(machines().filter(m => m.layout === 'ready').map(m => m.name ?? ''))
  const live = new Set(spaces.map(s => s.id))
  for (const id of state.hiddenSpaces ?? []) live.add(id)
  const missing = absentSince.get(state) ?? new Map()
  absentSince.set(state, missing)
  const expired = new Set()
  const ids = new Set([...Object.keys(state.colors ?? {}), ...Object.values(state.colorBaseline ?? {}).flat()])
  for (const id of ids) {
    const slash = id.indexOf('/')
    const machine = slash < 0 ? '' : id.slice(0, slash)
    if (!ready.has(machine) || live.has(id) || keep?.has(id)) missing.delete(id)
    else if (!missing.has(id)) missing.set(id, now)
    else if (now - missing.get(id) >= 60000) {
      if (state.colors) delete state.colors[id]
      missing.delete(id)
      expired.add(id)
    }
  }
  if (expired.size) for (const [key, seen] of Object.entries(state.colorBaseline ?? {}))
    state.colorBaseline[key] = seen.filter(id => !expired.has(id))
}

// Prefer an unused color far from the other assignments. Once exhausted,
// balance reuse. Hidden and offline assignments participate in both steps.
function suggestedColor(v, project) {
  const ids = new Set(memberIds(project))
  const used = Object.entries(v.state.colors ?? {}).filter(([id]) => !ids.has(id))
    .map(([, token]) => rgb(resolveColor(v.t, token))).filter(Boolean)
  let best, score = -Infinity
  for (const [token] of palette) {
    const [r, g, b] = rgb(token)
    let distance = Infinity, count = 0
    for (const [x, y, z] of used) {
      const d = (r-x)**2 + (g-y)**2 + (b-z)**2
      if (!d) count++
      distance = Math.min(distance, d)
    }
    const rank = count ? -count : distance
    if (rank > score) { best = token; score = rank }
  }
  return best
}

// Seed each machine separately. A first snapshot is not a batch of new projects.
// Remember neutral spaces too, so toggling automatic assignment isn't retroactive.
export function assignNewColors(v, data, projects) {
  const state = v.state
  if (state.transferring || Object.keys(state.pendingMoves ?? {}).length) return
  const fresh = new Set()
  for (const m of data.machines) {
    if (m.layout !== 'ready') continue
    const key = 'machine:' + (m.name ?? '')
    const baseline = state.colorBaseline ??= {}
    const previous = baseline[key]
    const seen = new Set(previous)
    for (const space of data.spaces) {
      if ((space.machine ?? '') !== (m.name ?? '') || seen.has(space.id)) continue
      if (previous && !state.colors?.[space.id]) fresh.add(space.id)
      seen.add(space.id)
    }
    if (!previous || seen.size !== previous.length) baseline[key] = [...seen]
  }
  if (!fresh.size || v.options.auto_project_colors === false) return
  for (const project of projects) {
    if (memberIds(project).every(id => fresh.has(id)))
      setProjectColor(state, project, suggestedColor(v, project))
  }
}

export function rememberColor(state, project, hex) {
  if (!isHex(hex)) return
  const token = hex.toLowerCase()
  state.recentColors = [token, ...(state.recentColors ?? []).filter(c => c !== token && isHex(c))].slice(0, 6)
  setProjectColor(state, project, token)
}

export function colorChoices(v, project) {
  const current = projectColor(v.state, project)
  const ids = new Set(memberIds(project))
  const used = new Set(Object.entries(v.state.colors ?? {}).filter(([id]) => !ids.has(id)).map(([, token]) => token))
  const choices = [{
    id: 'color-default', label: 'No color', checked: !current,
    run: () => setProjectColor(v.state, project, 'none'),
  }]
  const recent = [...new Set([...(v.state.recentColors ?? []), current].filter(isHex))]
    .filter(hex => !palette.some(([token]) => token === hex)).map(hex => [hex, 'Custom · ' + hex])
  for (const [token, label] of [...swatches, ...recent, ...palette])
    choices.push({ id: 'color-' + token, label, token, checked: current === token,
      hint: used.has(token) ? 'In use' : undefined, run: () => setProjectColor(v.state, project, token) })
  choices.splice(1 + swatches.length, 0, { id: 'suggest', label: 'Choose a distinct color',
    run: () => setProjectColor(v.state, project, suggestedColor(v, project)) })
  return choices
}

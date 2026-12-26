import { machines } from 'herdr'

// Space colors are theme tokens, so they follow light and dark themes.
export const swatches = [
  ['ansi1', 'Red'], ['ansi2', 'Green'], ['ansi3', 'Yellow'], ['ansi4', 'Blue'],
  ['ansi5', 'Magenta'], ['ansi6', 'Cyan'], ['ansi9', 'Bright red'], ['ansi12', 'Bright blue'],
]
const tokens = new Set(swatches.map(([token]) => token))

export const memberIds = (project) => project.spaceIds ?? [project.id]

// A grouped project shows its first member's color.
export function projectColor(state, project) {
  const token = state.colors?.[memberIds(project)[0]]
  return tokens.has(token) ? token : null
}

export function setProjectColor(state, project, token) {
  const colors = (state.colors ??= {})
  for (const id of memberIds(project)) {
    if (token && tokens.has(token)) colors[id] = token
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

export function paneSelection(t, token) {
  const base = rgb(t.chrome), accent = (token && t[token]) || t.accent, tint = rgb(accent)
  const fill = base && tint ? hex(mix(base, tint, 0.15)) : t.selected
  return { fill, bar: sidebarInk(accent, fill, t.chrome, 3), title: sidebarInk(t.foreground, fill) }
}

// Drop colors of deleted spaces, only for machines whose layout has loaded.
// Remote space ids carry a "<machine>/" prefix.
export function pruneColors(state, spaces, keep = undefined) {
  if (!state.colors) return
  const ready = new Set(machines().filter((m) => m.layout === 'ready').map((m) => m.name))
  const live = new Set(spaces.map((s) => s.id))
  for (const id of Object.keys(state.colors)) {
    const slash = id.indexOf('/')
    const machine = slash < 0 ? null : id.slice(0, slash)
    if (ready.has(machine) && !live.has(id) && !keep?.has(id)) delete state.colors[id]
  }
}

export function colorChoices(v, project) {
  const current = projectColor(v.state, project)
  const choices = [{
    id: 'color-default', label: 'Default', checked: !current,
    run: () => setProjectColor(v.state, project, null),
  }]
  for (const [token, label] of swatches)
    choices.push({ id: 'color-' + token, label, token, checked: current === token,
      run: () => setProjectColor(v.state, project, token) })
  return choices
}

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

// Native space id -> the token its project displays, for tree guides.
export function spaceTints(state, projects) {
  const tints = new Map()
  for (const project of projects) {
    const token = projectColor(state, project)
    if (token) for (const id of memberIds(project)) tints.set(id, token)
  }
  return tints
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

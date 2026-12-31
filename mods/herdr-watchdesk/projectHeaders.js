// Dimensions are logical pixels. Height is a minimum: stacked status counts
// and accessibility text may need more room.
export const presets = {
  compact: { gap: 4, height: 29, radius: 4, edge: 2, tint: 4 },
  balanced: { gap: 8, height: 32, radius: 6, edge: 3, tint: 6 },
  spacious: { gap: 14, height: 38, radius: 8, edge: 3, tint: 8 },
}
export const controls = [
  ['gap', 'Project spacing', [0, 4, 6, 8, 10, 12, 14, 16]],
  ['height', 'Minimum height', [29, 30, 32, 34, 36, 38, 40, 44]],
  ['radius', 'Corner radius', [0, 2, 4, 6, 8, 10, 12]],
  ['edge', 'Active accent width', [0, 1, 2, 3, 4]],
  ['tint', 'Background intensity', [0, 2, 4, 6, 8, 10, 12]],
]

export function dimensions(input) {
  const result = { ...presets.balanced }
  for (const [key, , values] of controls) if (values.includes(input?.[key])) result[key] = input[key]
  return result
}

export function headerStyle(v) {
  if (v.state.page !== 'Spaces') return null
  // Standalone sidebar layouts may not declare Watchdesk's Look options.
  const preset = v.options.project_headers ?? 'balanced'
  if (preset === 'custom') return dimensions(v.state.headerDimensions)
  return presets[preset] ?? null
}

// Plain scroll handles expose the viewport but not child bounds. Measure each
// existing row, never insert spacer children (scroll_to_item uses row indices).
export function projectViewport(rows, heights, style, top, height) {
  let y = 0, sticky, active, outside = false
  for (let n = 0; n < rows.length; n++) {
    const size = heights[n]
    if (!size) return null
    const space = rows[n].i
    if (space?.kind === 'space') {
      if (n) y += style.gap
      if (active && y <= top) outside = true
      if (y + size <= top) sticky = space
      else if (y <= top) sticky = null
      if (space.active) {
        active = space
        outside = y >= top + height
      }
    }
    y += size
  }
  return { sticky, active: outside ? active : null }
}

export function trackProjects(v, cx) {
  const enabled = v.headerStyle && !v.query && (v.options.project_return || v.options.sticky_projects)
  if (!enabled || !v.scroll.offset) {
    v.projectTimer?.cancel()
    v.projectTimer = v.projectContext = null
    v.rowHeights = []
    return
  }
  v.rowHeights ??= []
  if (v.rowHeights.length > v.list.length) v.rowHeights.length = v.list.length
  v.measureProjects = true
  v.projectDirty = true
  if (v.projectTimer) return
  // Catch scrollbar drags and programmatic jumps as well as wheel events.
  // Never redraw on a pixel change unless the visible project changed.
  v.projectTimer = cx.timer.every(100, c => {
    const top = v.scroll.offset().y, height = v.scroll.viewport_size().height
    if (!v.projectDirty && top === v.lastTop && height === v.lastHeight) return
    v.lastTop = top
    v.lastHeight = height
    v.projectDirty = false
    const next = projectViewport(v.list, v.rowHeights, v.headerStyle, top, height)
    const old = v.projectContext
    v.projectContext = next
    if ((v.options.sticky_projects && (old?.sticky?.id !== next?.sticky?.id || old?.sticky?.name !== next?.sticky?.name)) ||
        (v.options.project_return && (old?.active?.id !== next?.active?.id || old?.active?.name !== next?.active?.name))) c.notify()
  })
}

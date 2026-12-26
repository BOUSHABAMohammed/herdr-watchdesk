import { layout, run } from 'herdr'

// Follow only the visible branch. A dormant preview must not intercept a task close.
export function centerPreview(node = layout()) {
  if (!node || node.hidden) return null
  if (node.id === 'review-stack') {
    return ['reader-preview', 'review-preview'].includes(node.active) ? node.active : null
  }
  for (const child of node.children ?? []) {
    if (node.type === 'stack' && child.id !== node.active) continue
    const preview = centerPreview(child)
    if (preview) return preview
  }
  return null
}

// Navigation, unlike an explicit close, preserves the selection for reopening.
// Don't rely on a tab-ID change: the task can already be selected or the strip hidden.
export function showTasks() {
  if (centerPreview()) run('layout.select', { stack: 'review-stack', child: 'main' })
}

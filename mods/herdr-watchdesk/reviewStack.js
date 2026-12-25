import { layout, run } from 'herdr'

function reviewing(node) {
  if (!node || node.hidden) return false
  if (node.id === 'review-stack' && node.active === 'review-preview') return true
  return node.children?.some(child => (node.type !== 'stack' || child.id === node.active) && reviewing(child))
}

export function reviewVisible() {
  return reviewing(layout())
}

// Navigation, unlike closing Review, preserves the selection for reopening.
// Don't rely on a tab-ID change: the task can already be selected or the strip hidden.
export function showTasks() {
  if (reviewVisible()) run('layout.select', { stack: 'review-stack', child: 'main' })
}

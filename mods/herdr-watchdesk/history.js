// Only slot zero is a bookmark. A tiny, deliberately unseen sentinel keeps
// existing close guards (including older readers) conservative without saving
// any previous reply's title, folder, timestamp or scroll position.
export function latestOnly(results) {
  if (results.length < 2) return results
  const latest = results[0]
  for (let n = 1; n < results.length; n++) {
    if (!results[n].seen) return [latest, { olderUnread: true, key: 'older-unread' }]
  }
  return [latest]
}

export const hasOlderUnread = record => record?.results?.[1]?.olderUnread === true

// Match a native read receipt to its exact turn. Never infer a read from focus,
// or apply the latest receipt to older bookmarks.
export function recordSeenTurn(item, results) {
  const t = item.raw
  const latest = results[0]
  if (!latest || latest.seen || item.liveStatus !== 'idle' || item.ended) return
  if (!Number.isSafeInteger(t.turn) || t.turn <= 0 || t.labels?.['herdr.seen'] !== String(t.turn)) return
  if (t.created_ms > 0 && latest.at >= t.created_ms && latest.key === latest.at + '-' + t.turn)
    latest.seen = true
}

export const hasUnseenBookmark = item => item.results.some(r => !r.seen)

// Scroll offsets and hashes cannot reconstruct text once a terminal is gone.
// Require the marker stored with this reply, never the current project folder.
export function endedReply(item, result = item.results?.[0]) {
  if (!item.ended || item.id.includes('/') || result !== item.results?.[0]) return
  if (result?.codexCwd && result.title && Number.isSafeInteger(result.at) && result.at > 0) return result
}

// The live screen (including a TUI's prompt) can be repainted. Check a few
// committed rows above it to catch history pruning and reflow without saving text.
function signature(readRows, id, boundary) {
  const count = Math.min(3, boundary)
  const sample = readRows(id, boundary - count, count)
  if (sample?.rows.length !== count) return
  let hash = 2166136261
  for (const row of sample.rows) {
    const line = row.cells.map((c) => c.text || ' ').join('') + '\n'
    for (let i = 0; i < line.length; i++) hash = Math.imul(hash ^ line.charCodeAt(i), 16777619)
  }
  return hash
}

export function bookmark(item, readRows) {
  const end = item.scroll?.total
  if (!Number.isSafeInteger(end) || end <= 0) return {}
  const boundary = end - item.scroll.len
  if (readRows && Number.isSafeInteger(boundary) && boundary > 0 && boundary < end) {
    const hash = signature(readRows, item.id, boundary)
    if (hash !== undefined) return { end, boundary, hash }
  }
  return { end }
}

export function scrollLines(id, result, scroll, readRows) {
  if (!scroll) return
  const { total, from_bottom: current, len } = scroll
  const { end, boundary, hash } = result
  if (![end, total, current].every(Number.isSafeInteger) || end <= 0 || end > total) return
  if (!Number.isSafeInteger(len) || len <= 0 || current < 0 || current > total - len) return
  // Older saved results have only the end of the saved viewport.
  if (hash !== undefined) {
    if (!Number.isSafeInteger(boundary) || boundary <= 0 || boundary >= end) return
    if (signature(readRows, id, boundary) !== hash) return
  }
  return current - Math.min(total - len, total - end)
}

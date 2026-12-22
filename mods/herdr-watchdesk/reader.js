import { python } from './python.js'
import { div } from 'gpui-kit'
import { TextView, h_flex, v_flex } from 'gpui-base'
import { appHome, closeOverlay, layoutOptions, notify, openOverlay, theme } from 'herdr'
import { endedReply } from './history.js'

export function offerEndedReview(item, result) {
  const match = endedReply(item, result)
  if (match) return offerReview(item, match)
  notify({
    title: 'Session ended · No linked output',
    body: 'There is no live terminal or verified reply to open. Check Conversation history for saved snapshots.',
  })
}

export function offerReview(item, result) {
  // Older results have no saved folder. A null folder means no reliable completion time.
  const cwd = result.codexCwd === undefined ? item.codexCwd : result.codexCwd
  if (cwd && !item.id.includes('/') && Number.isSafeInteger(result.at) && result.title) {
    openOverlay({
      mod: 'herdr-watchdesk', kind: 'dialog', width: 0.68, height: 0.72,
      props: { review: { cwd, title: result.title, at: result.at, ...(item.ended ? { ended: true } : {}) } },
    })
    return
  }
  notify({
    title: 'Can’t jump to this reply',
    body: 'Scroll through the conversation to find it.',
  })
}

async function readAnswer({ cwd, title, at }) {
  if (layoutOptions().conversations !== true) return { error: 'disabled' }
  const script = appHome() + '/mods/herdr-watchdesk/codex_answer.py'
  try {
    const args = ['-I', '-B', script, cwd, title, String(at)]
    const result = await python(args, 5000)
    if (result.code === 0) return JSON.parse(result.stdout)
  } catch {}
  return { error: 'unavailable' }
}

export function loadReview(view, review, cx) {
  view.handle = cx.focus_handle()
  view.handle.focus()
  cx.spawn(async (c) => {
    view.answer = await readAnswer(review)
    c.notify()
  })
}

function content(answer, ended) {
  if (!answer) return 'Searching local Codex history…'
  if (answer.text)
    return TextView.markdown('answer', answer.text).raw_html(false).selectable(true).scrollable(false)
  const reason = {
    disabled: 'Enable Local conversations in Settings → Look to read Codex history.',
    ambiguous: 'More than one turn matches this reply.',
    missing: 'No final reply matches the folder, title, and time.',
    unavailable: 'Watchdesk couldn’t read the local Codex history.',
  }
  const help = ended ? ' This session has ended. Check Conversation history for saved snapshots.'
    : ' Scroll through the conversation in Codex to find the reply.'
  return (reason[answer.error] || reason.unavailable) + help
}

export function reviewDialog(view, { review, overlay }) {
  const t = /** @type {Record<string, `#${string}`>} */ (theme())
  const close = () => closeOverlay(overlay)
  const exit = view.handle.is_focused() ? 'Close · Esc' : 'Close'
  return v_flex().id('read-review').role('dialog').accessibility_label('Read-only reply · ' + review.title)
    .track_focus(view.handle).size_full().p(18).gap(12)
    .bg(t.popover).text_color(t.foreground).text_size(14)
    .on_key_down((e, cx) => {
      if (e.key !== 'escape') return
      cx.stop_propagation()
      close()
    })
    .child(h_flex().items_center().gap(10)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(review.title))
      .child(div().id('close').role('button').accessibility_label(exit).cursor_pointer().on_click(close).child(exit)))
    .child(div().text_size(12).text_color(t.muted).child(review.ended ? 'Ended session · Codex reply · Read-only' : 'Codex history · Read-only'))
    .child(div().id('review-text').flex_1().min_h(0).overflow_y_scrollbar().child(content(view.answer, review.ended)))
}

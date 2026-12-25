import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { closeOverlay, layoutOptions, notify, panes, run, spaces, theme } from 'herdr'
import { quitPi } from './shutdown.js'
import { ensureTerminal, replacementReady } from './keepSpace.js'
import { inspectClose, openClose, queueClose } from './closing.js'
import { openHistory } from './conversations.js'

export function initClose(v, cx, load, props) {
  v.handle = cx.focus_handle()
  v.handle.focus()
  v.load = load
  v.choice = 'cancel'
  v.failure = props?.retry?.failure
  v.replaced = props?.retry?.replaced
}

function choices(info) {
  const items = [['cancel', 'Cancel']]
  for (const { id } of info?.older || []) items.push(['older:' + id, 'Mark older replies as seen'])
  if (info?.review) items.push(['review', 'Review'])
  if (info?.archive) items.push(['archive-first', 'Archive task first…'])
  if (info?.plan?.automatic) items.push(['close', info.space ? 'Quit agents first' : 'Close gracefully'], ['force', 'Force close'])
  else if (info) items.push(['close', info.plan?.hint ? 'Force close' : 'Close anyway'])
  return items
}

function finish(v, overlay) {
  v.finished = true
  closeOverlay(overlay)
}

/** @param {Record<string, any>} v @param {{notify: Function}} cx */
function returnToList(v, cx) {
  v.starting = null
  v.targetPane = null
  v.ack = v.ackNotice = null
  v.invalidIdle = v.changed = v.replaced = false
  v.failure = null
  v.revision = null
  v.choice = 'cancel'
  cx.notify()
}

/** @param {{closeTarget: any, overlay: string, idleReview?: boolean}} props */
function decide(v, props, shown, action, cx) {
  const { closeTarget: target, overlay, idleReview } = props
  if (v.finished || (idleReview && v.targetPane !== target)) return
  if (action === 'cancel') return idleReview ? returnToList(v, cx) : finish(v, overlay)
  if (v.invalidIdle || v.starting || v.ack) return
  const current = inspectClose(target, v.load, !!v.replaced)
  if (!current || current.revision !== shown?.revision || !choices(current).some(([id]) => id === action)) {
    v.choice = 'cancel'
    if (target.idleGuard) v.invalidIdle = true
    v.changed = true
    return cx.notify()
  }
  if (action.startsWith('older:')) {
    v.choice = 'cancel'
    const request = shown.older.find(r => r.id === action.slice(6))
    if (!current.older.some(r => r.id === request.id && r.rev === request.rev && r.stamp === request.stamp)) {
      v.changed = true
      return cx.notify()
    }
    v.ack = request
    v.ackNotice = 'Updating older replies…'
    run('herdr-watchdesk.ack-older:' + encodeURIComponent(JSON.stringify(request)).replace(/\./g, '%2E'))
    // The sidebar handles commands asynchronously. Never infer success from dispatch.
    let attempts = 0
    const refresh = c => {
      if (v.finished || v.ack !== request) return
      const state = v.load()
      if (state.rev === request.rev && ++attempts < 15) return c.timer.after(100, refresh)
      v.ack = null
      v.choice = 'cancel'
      v.ackNotice = state.rev > request.rev && state.records?.[request.id]?.results?.length === 1
        ? 'Older warning cleared for ' + request.id + '. Latest reply unchanged.'
        : 'Could not confirm the change. Check the agent and try again.'
      c.notify()
    }
    cx.timer.after(100, refresh)
    return cx.notify()
  }
  if (action === 'force' || action === 'close') {
    if (action === 'close' && current.plan.automatic) {
      queueClose(target, { revision: current.revision, processGuard: current.processGuard, replaced: !!v.replaced })
      return finish(v, overlay)
    }
    if (current.replacement) return startClose(v, props, current, cx)
    action = 'close'
  }
  dispatch(v, props, current, action, cx)
}

// One listener per layout. A toast can cancel only the attempt that posted it.
export function backgroundClose(jobs, command, load, cx) {
  if (command.startsWith('cancel-close:')) {
    const job = jobs.get(command.slice(13))
    if (job) {
      job.finished = true
      notify({ title: 'Close cancelled', body: 'An exit already requested cannot be undone.' })
    }
    return
  }
  let data
  try { data = JSON.parse(decodeURIComponent(command.slice(command.indexOf(':') + 1))) } catch { return }
  const target = data?.target
  if (!target?.guard || !['tab', 'pane', 'space'].includes(target.kind)) return
  const approval = data.approval
  const current = inspectClose(target, load, !!(approval?.replaced || data.retry?.replaced))
  if (!current) return changedTarget(target)
  // A sibling disappearing invalidates the pane membership or last-tab guard.
  // Don't start an irreversible second exit while that layout is changing.
  for (const job of jobs.values()) if (current.spaceId === job.spaceId) {
    return notify({ title: job.finished ? 'Cancellation still finishing' : 'Close already in progress',
      body: 'Try again when this space finishes updating.' })
  }
  if (command.startsWith('review-close:')) return openClose(target, data.retry)
  if (approval ? (!current.plan.automatic || approval.revision !== current.revision || approval.processGuard !== current.processGuard)
    : (!current.safe || current.archive || layoutOptions().confirm_safe_close !== false || (target.idleGuard && !target.fromAgents)))
    return openClose(target, approval?.replaced ? { replaced: true } : undefined)
  if (!current.plan.automatic && !current.replacement) return closeNative(target)
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2)
  const job = { load, spaceId: current.spaceId }
  jobs.set(id, job)
  // Each Pi can take 12s for the helper and 4s for Herdr to catch up.
  // Dismiss the toast on completion; allow for the entire sequential job.
  const toast = current.plan.automatic && notify({ title: 'Closing gracefully…', body: 'Click to cancel the terminal close.',
    timeout: 5000 + 20000 * current.agents.length,
    action: { name: 'herdr-watchdesk.cancel-close:' + id } })
  startClose(job, { closeTarget: target }, current, cx, () => {
    jobs.delete(id)
    if (toast) closeOverlay(toast)
  })
}

function changedTarget(target) {
  const present = target.kind === 'pane' ? panes().some(p => p.pane === target.pane && p.terminal === target.terminal)
    : spaces().some(s => target.kind === 'space' ? s.id === target.space : s.tabs.some(t => t.id === target.tab))
  if (present) notify({ title: 'Close paused', body: 'The layout or program changed. Check the terminal and request close again.', level: 'warning' })
}

function paused(target, failure, replaced) {
  const payload = encodeURIComponent(JSON.stringify({ target, retry: { failure, replaced } })).replace(/\./g, '%2E')
  notify({ title: 'Close paused', body: failure + ' Click to review.', level: 'warning', timeout: 10000,
    action: { name: 'herdr-watchdesk.review-close:' + payload } })
}

/** @param {any} v @param {any} props @param {any} shown @param {any} cx */
function startClose(v, props, shown, cx, release = undefined) {
  const background = !!release
  const graceful = background && shown.plan.automatic
  const target = props.closeTarget
  const attempt = {}
  v.starting = attempt
  v.failure = null
  v.progress = 'Opening a replacement terminal…'
  cx.spawn(async (/** @type {any} */ c) => {
    try {
      if (shown.replacement) await ensureTerminal(shown.replacement, target.tab, c)
      const active = () => !v.finished && v.starting === attempt
      if (!active()) return
      const read = (subject = target) => {
        if (shown.replacement && !replacementReady(shown.replacement, target.tab)) return
        return inspectClose(subject, v.load, !!shown.replacement)
      }
      const matches = (value, expected) => value && value.revision === expected.revision &&
        (!background || value.processGuard === expected.processGuard)
      let current = read()
      if (!matches(current, shown)) throw Error('The original session changed.')
      if (graceful) current = await shutdownAll(current, target, read, active, c)
      if (!active()) return
      // Check again after yielding, including any siblings and replacement.
      const final = read(graceful ? shellTarget(target) : target)
      if (!matches(final, current)) throw Error('The original session changed.')
      if (background) closeNative(target)
      else dispatch(v, props, final, 'close', c)
    } catch (error) {
      if (!v.finished && v.starting === attempt) {
        v.failure = String(error)
        v.choice = 'cancel'
        if (shown.replacement && replacementReady(shown.replacement, target.tab)) v.replaced = true
        if (background && !inspectClose(target, v.load, !!v.replaced)) changedTarget(target)
        else if (background) paused(target, v.failure, v.replaced)
        else notify({title: 'Close paused', body: v.failure, level: 'warning'})
      }
    } finally {
      if (release) release()
      else if (v.starting === attempt) {
        v.starting = null
        c.notify()
      }
    }
  })
  if (!background) cx.notify()
}

/** @param {any} v @param {any} props @param {any} current @param {string} action @param {any} cx */
function dispatch(v, props, current, action, cx) {
  const { closeTarget: target, overlay, idleReview } = props
  if (idleReview && action === 'close') {
    run('pane.close', { pane: target.pane })
    return returnToList(v, cx)
  }
  finish(v, overlay)
  if (action === 'review') return run('herdr-watchdesk.review:' + current.review.group + ':' + current.review.id)
  if (action === 'archive-first') return openHistory(target.tab)
  if (action === 'close') closeNative(target)
}

function closeNative(target) {
  if (target.kind === 'space') run('space.close', { id: target.space })
  else if (target.kind === 'pane') run('pane.close', { pane: target.pane })
  else run('tab.close', { id: target.tab })
}

// Only after confirmed exit may the original foreground guard be relaxed.
// The pane, terminal, creation time and shell PID remain bound throughout.
function shellTarget(target) {
  return { ...target, strict: target.fromAgents, fromAgents: false, foreground: undefined, program: undefined,
    idleGuard: undefined, fromChrome: true }
}

async function shutdownAll(initial, target, read, active, cx) {
  let current = initial
  const fingerprint = i => JSON.stringify([i.id, i.raw.foreground?.pid, i.raw.turn, i.raw.status_ms, i.raw.report?.app])
  const remaining = new Map(initial.agents.map(i => [i.id, fingerprint(i)]))
  for (const item of initial.agents) {
    const before = current.agents.find(i => i.id === item.id)
    if (!active() || !current.plan.automatic || !before || fingerprint(before) !== remaining.get(item.id))
      throw Error('Agent changed.')
    await quitPi(before.raw)
    const deadline = Date.now() + 4000
    for (;;) {
      if (!active()) throw Error('Cancelled.')
      const next = read(shellTarget(target))
      if (!next || next.outsideUnread !== initial.outsideUnread) throw Error('Terminal or saved replies changed.')
      const shell = next.sessions.find(t => t?.address === item.id)
      if (next.agents.some(i => i.id !== item.id && fingerprint(i) !== remaining.get(i.id)))
        throw Error('Another session changed.')
      if (shell?.program?.shell && shell.pid === shell.foreground?.pid && !shell.report?.app &&
          !shell.status && !next.pending.includes(item.id) && !next.agents.some(i => i.id === item.id)) {
        remaining.delete(item.id)
        if (!next.verified || next.agents.length !== remaining.size ||
          next.agents.some(i => fingerprint(i) !== remaining.get(i.id)) || (remaining.size && !next.plan.automatic))
          throw Error('Another session changed.')
        current = next
        break
      }
      if (Date.now() >= deadline) {
        if (shell?.program?.shell && shell.pid === shell.foreground?.pid)
          throw Error('Pi exited, but Herdr still shows agent activity or replies to review.')
        throw Error('Waiting for the original shell timed out.')
      }
      await cx.sleep(80)
    }
  }
  return current
}

export function keyboard(v, items, act, e, cx) {
  cx.stop_propagation()
  if (e.key === 'escape') return act('cancel', cx)
  if (e.modifiers?.platform || e.modifiers?.alt || e.modifiers?.control) return
  if (e.key === 'enter' || e.key === 'space') {
    if (!e.is_held) act(v.choice, cx)
    return
  }
  if (!['tab', 'left', 'right', 'up', 'down'].includes(e.key)) return
  const back = e.key === 'left' || e.key === 'up' || (e.key === 'tab' && e.modifiers?.shift)
  const at = items.findIndex(([id]) => id === v.choice)
  v.choice = items[(at + (back ? -1 : 1) + items.length) % items.length][0]
  cx.notify()
}

function control(v, item, act) {
  const [id, label] = item
  const t = v.t, selected = id === v.choice, danger = id === 'close' || id === 'force'
  const hint = id === 'archive-first' ? 'Archive task first · Preview the whole task. Terminals stay open.'
    : id === 'review' ? 'Review · Show the affected agent without closing its terminal.'
    : id === 'cancel' ? 'Cancel · Esc' : label
  return div().id(id).role('button').accessibility_label(hint).tooltip(hint).flex_none().cursor_pointer()
    .px(11).py(7).rounded(7).font_semibold().border_1().border_color(selected ? t.accent : t.border)
    .bg(selected ? t.selected : t.surface).text_color(danger ? t.ansi1 : t.foreground)
    .when(selected, b => b.aria_active_descendant()).hover(s => s.bg(t.hover))
    .child(label).on_click((e, cx) => {
      cx.stop_propagation()
      if (!(e.click_count > 1)) act(id, cx)
    })
}

function details(v, info, inline, act) {
  const t = v.t
  const body = v_flex().id('close-details').min_h(0).flex_1().gap(10).overflow_y_scrollbar()
  if (v.starting) return body.child(div().child(v.progress))
  if (v.failure) body.child(div().whitespace_normal().text_color(t.ansi3).child(v.failure))
  if (info?.plan?.hint && !info.plan.automatic) body.child(div().whitespace_normal().child(info.plan.hint))
  if (!info) return body.child(div().whitespace_normal().child(
    'The original target changed or is unavailable. Nothing was closed. Cancel and try again.'))
  const card = v_flex().flex_none().rounded(8).p(10).gap(3).bg(t.surface)
    .child(div().font_semibold().text_size(15).truncate().child(info.title))
    .child(div().text_size(12).truncate().child(info.context))
    .child(div().text_size(11).text_color(t.muted).truncate().child(info.reference))
  body.child(card).child(div().flex_none().font_medium().whitespace_normal().child(info.warnings))
  if (v.ackNotice) body.child(div().flex_none().whitespace_normal().child(v.ackNotice))
  for (const item of inline) {
    const id = item[0].slice(6)
    const agent = info.agents.find(i => i.id === id)
    body.child(h_flex().flex_none().flex_wrap().items_center().gap(6)
      .child(div().whitespace_normal().child([agent.role || agent.name, id].filter(Boolean).join(' · ')))
      .child(control(v, item, act)))
  }
  body.child(div().flex_none().whitespace_normal().child(info.reason))
    .child(div().text_color(t.muted).whitespace_normal().child('History is not saved automatically.'))
  if (v.changed) body.child(div().whitespace_normal().text_color(t.ansi3).child('Agent activity changed. Check the details again.'))
  return body
}

export function closeDialog(v, props) {
  const info = v.starting || v.invalidIdle ? undefined : inspectClose(props.closeTarget, v.load, !!v.replaced)
  if (!v.starting && props.closeTarget.idleGuard && !info) v.invalidIdle = true
  const items = choices(v.ack ? undefined : info)
  const inline = items.filter(([id]) => id.startsWith('older:'))
  if (!v.ack && v.failure && info?.plan.automatic) items.find(([id]) => id === 'close')[1] = 'Retry'
  if (v.revision !== info?.revision) v.choice = 'cancel'
  v.revision = info?.revision
  const act = (id, cx) => decide(v, props, info, id, cx)
  const t = v.t = /** @type {Record<string, `#${string}`>} */ (theme())
  const title = v.starting ? v.progress : 'Close ' + (props.closeTarget.kind === 'tab' ? 'task' : props.closeTarget.kind) + '?'
  const label = [title, v.failure, info?.plan?.automatic ? '' : info?.plan?.hint, info?.title, info?.context, info?.reference, info?.warnings, info?.reason,
    v.starting ? '' : info ? 'History is not saved automatically.' : 'Target unavailable. Nothing was closed.'].filter(Boolean).join(' · ')
  return v_flex().id('confirm-close').role('alert_dialog').accessibility_label(label)
    .track_focus(v.handle).size_full().p(18).gap(14).bg(t.popover).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => keyboard(v, items, act, e, cx))
    .child(h_flex().flex_none().items_center().gap(9)
      .child(h_flex().size(26).items_center().justify_center().rounded(13).bg(t.surface)
        .text_color(t.ansi1).font_bold().text_size(18).child('!'))
      .child(div().font_semibold().text_size(18).child(title)))
    .child(details(v, info, inline, act))
    .child(h_flex().w_full().flex_none().flex_wrap().justify_end().gap(8).border_t(1).border_color(t.border).pt(12)
      .children(items.filter(item => !inline.includes(item)).map(item => control(v, item, act))))
}

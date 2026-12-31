import { translate } from './strings.js'
import { dialogReply, dialogView, initDialog } from './dialog.js'
import { openIdeas, refreshIdeas } from './ideas.js'
import { advanceTeam } from './teams.js'
import { toolsPanel, inboxBar, teamsBar } from './tools.js'
import { View, div } from 'gpui-kit'
import { v_flex, ScrollHandle, InputState } from 'gpui-base'
import {
  spaces,
  panes,
  props,
  terminalRows,
  terminals,
  agents,
  machines,
  theme,
  layoutOptions,
  settings,
  checking,
  nextCommand,
  setAgentOrder,
  notify,
  playSound,
  exec,
  window,
} from 'herdr'
import { tabLinks } from './archivedTabs.js'
import { acknowledgeOlder, closeCommand, closeKind } from './closing.js'
import { idleGuard } from './idleGuard.js'
import { idleReview, openIdleReview } from './idleReview.js'
import { backgroundClose, closeDialog, initClose } from './closeDialog.js'
import { detachedAgents, peek, reconcileDetachedReceipts, sampleMemory } from './detached.js'
import { detachedDialog } from './detachedDialog.js'
import { loadHistory } from './conversations.js'
import { historyDialog } from './library.js'
import { loadReview, reviewDialog } from './reader.js'
import { agentPicker, loadAgents } from './discussion.js'
import { supervise, requests, alertText, selectedProject } from './supervision.js'
import { snapshot, totals, emptyState, modelInput, titleSources, refreshTitles } from './model.js'
import { followTab, restoreSelection, navigationTree } from "./navigation.js"
import { rows, withGuides } from './rows.js'
import { isPinned } from './projects.js'
import { menuKey, showMenu, keydown, openItem, departed } from './actions.js'
import { hideTip } from './tips.js'
import { header, banner, search, row, footer, emptyList, storageNotice, dragBar } from './ui.js'
import { cancelDrag, endDrag, trackDrag } from './drag.js'
import { assignNewColors, pruneColors, spaceTints } from './colors.js'
import { headerStyle, trackProjects } from './projectHeaders.js'
import { visibleProjects } from './projects.js'
import { reconcileUnresolved } from './transfer.js'
import { persist, readStore } from './storage.js'
import { latestOnly } from './history.js'

const SAVE_DELAY = 250

// Record fields outside results are scalars. The model shares the results
// array. New turns and acknowledgment replace it; only the latest native
// receipt can change in place.
function recordState(records) {
  const state = new Map()
  for (const id in records) {
    const r = records[id], latest = r.results[0]
    state.set(id, { fields: { ...r }, length: r.results.length, latest, key: latest?.key, at: latest?.at, seen: latest?.seen })
  }
  return state
}

function unchangedRecords(records, state) {
  let count = 0
  for (const id in records) {
    const r = records[id], old = state.get(id), latest = r.results[0]
    if (!old || old.length !== r.results.length || old.latest !== latest || old.key !== latest?.key ||
      old.at !== latest?.at || old.seen !== latest?.seen) return false
    for (const key in r) if (r[key] !== old.fields[key]) return false
    for (const key in old.fields) if (!(key in r)) return false
    count++
  }
  return count === state.size
}

// What the close and history dialogs count: bookmarks and native read receipts.
function replySignature(records) {
  let signature = ''
  for (const id in records) {
    const r = records[id]
    if (!r.results.length) continue
    signature += id + ':' + r.results.length + ':' + (r.results[0]?.key ?? '') + ':' + !!r.results[0]?.seen + '|'
  }
  return signature
}

// Folds of closed spaces, tabs and terminals would otherwise stay saved forever.
function pruneFolds(state, model) {
  const live = new Set([...model.roots.map(s => s.id), ...model.tabs.keys(), ...model.items.keys()])
  for (const key of Object.keys(state.folds)) {
    if (!key.startsWith('group:') && !live.has(key.replace(/^(history|team):/, ''))) delete state.folds[key]
  }
}

function readData() {
  const connections = machines()
  const ready = connections.length > 0 && connections.every((m) => m.layout === 'ready')
  return { spaces: spaces(), panes: panes(), agents: agents(), terminals: terminals(), terminalRows, ready, machines: connections,
    localReady: connections.some(m => !m.name && m.layout === 'ready') }
}

// Dialogs (props) read the sidebar's published state. Their own localStorage is separate.
function load(dialog = false) {
  const state = emptyState()
  if (checking()) return state
  Object.assign(state, readStore(dialog))
  const opts = layoutOptions()
  if (opts.resume === false) state.page = 'Spaces'
  if (opts.remember === false) state.folds = {}
  return state
}

export default class Focus extends View {
  init(_, cx) {
    const dialogLoad = () => load(true)
    // One listener stays mounted even when the sidebar and tab strip are hidden.
    if (props()?.closeKeys) return cx.spawn(async c => {
      const jobs = new Map()
      for (;;) {
        const command = await nextCommand()
        if (command.startsWith('close-')) closeCommand(command, dialogLoad)
        else if (/^(graceful|cancel-close|review-close):/.test(command)) backgroundClose(jobs, command, dialogLoad, c)
      }
    })
    if (props()?.idleReview) this.scroll = ScrollHandle.new()
    if (props()?.closeTarget || props()?.idleReview || props()?.detachedTarget) return initClose(this, cx, dialogLoad, props())
    if (props()?.history) return loadHistory(this, props().history, cx, dialogLoad)
    if (props()?.review) return loadReview(this, props().review, cx)
    if (props()?.dialog) return initDialog(this, props().dialog, cx)
    if (props()?.discussionSpace) return loadAgents(this, props().discussionSpace, cx)
    this.menu = this.menuKey = null
    this.list = []
    this.ownsState = true
    this.state = load()
    // Migrate only sidebar-owned state. Dialogs read the published revision.
    for (const record of Object.values(this.state.records)) record.results = latestOnly(record.results ?? [])
    this.savedReplies = replySignature(this.state.records)
    this.handle = cx.focus_handle()
    this.scroll = ScrollHandle.new()
    this.detailScroll = ScrollHandle.new()
    this.menuScroll = ScrollHandle.new()
    this.tip = null
    this.at = 0
    this.query = ''
    this.initSearch()
    if (!checking()) this.subscribe(cx)
  }

  initSearch() {
    this.options = layoutOptions()
    this.input = InputState.new({ placeholder: translate(this, 'Filter names, titles, paths') })
    this.input.on('change', (_, cx) => {
      this.menu = null
      this.resetSelection = true
      this.query = this.input.value()
      this.move(0)
      cx.notify()
    })
    this.input.on('focus', (_, cx) => {
      hideTip(this)
      this.searching = true
      cx.notify()
    })
    this.input.on('blur', (_, cx) => {
      this.searching = false
      cx.notify()
    })
    this.input.on('submit', (_, cx) => {
      this.handle.focus()
      this.move(0)
      cx.notify()
    })
  }

  subscribe(cx) {
    cx.timer.every(30000, (c) => c.notify())
    cx.spawn(async (c) => {
      for (;;) {
        this.command(await nextCommand(), c)
        c.notify()
      }
    })
  }

  command(name, cx) {
    if (name.startsWith('ack-older:')) return acknowledgeOlder(this, name.slice(10))
    if (name.startsWith('dialog:')) return dialogReply(this, name.slice(7), cx)
    if (name === 'idea' && this.state) return openIdeas(this, null, 'edit')
    if (name === 'focus') return this.handle.focus()
    if (name === 'idle-review' && this.state) return openIdleReview(this)
    if (name === 'next') return this.nextRequest()
    if (name === 'inbox') return this.change('Inbox')
    if (name === 'reveal') {
      this.explicitReveal = true
      return this.change('Spaces')
    }
    const review = /^review:(blocked|failed|done|working|idle|unknown|ended):(.+)$/.exec(name)
    if (!review) return
    const item = this.model?.items.get(review[2])
    const group = review[1] === 'done' && !item?.newReply ? item?.status : review[1]
    this.change(group === 'done' ? 'Inbox' : 'Agents', group)
    this.reviewTarget = review[2]
  }

  save(delayed = false) {
    if (checking()) return
    const { records, pins, page, folds, hiddenSpaces, colors } = this.state
    const data = {
      records,
      pendingMoves: this.state.pendingMoves,
      colors,
      colorBaseline: this.state.colorBaseline,
      recentColors: this.state.recentColors,
      headerDimensions: this.state.headerDimensions,
      roles: this.state.roles, muted: this.state.muted, snoozes: this.state.snoozes,
      teams: this.state.teams,
      journal: this.options.journal === false ? undefined : this.state.journal,
      readAt: this.state.readAt,
      pins,
      hiddenSpaces,
      page: this.options.resume ? page : 'Spaces',
      folds: this.options.remember ? folds : {},
    }
    // Only timer saves may reuse a settled result. Explicit flushes (dialogs,
    // shutdown, replies) always compare all records. Only the newest receipt
    // can change in place (recordSeenTurn). Check at timer
    // execution, not scheduling: preferences and records can change meanwhile.
    const cache = this.modelCache
    const preferences = JSON.stringify({ ...data, records: undefined })
    if (delayed && cache?.settledPreferences === preferences && unchangedRecords(records, cache.records)) return
    if (cache) cache.settledPreferences = undefined
    const settled = persist(this, data)
    if (settled && cache && unchangedRecords(records, cache.records)) cache.settledPreferences = preferences
  }

  // Saving serializes the whole state. Run it after rendering, once per burst of renders.
  queueSave(cx) {
    if (checking() || this.saveTask) return
    this.saveTask = cx.timer.after(SAVE_DELAY, (c) => {
      this.saveTask = null
      this.flush(c, true)
    })
  }

  // Dialogs read the published state, so callers save before opening one.
  flush(cx = null, delayed = false) {
    this.saveTask?.cancel()
    this.saveTask = null
    const error = this.storageError
    this.save(delayed)
    this.savedReplies = replySignature(this.state.records)
    if (cx && this.storageError !== error) cx.notify()
  }

  async close() {
    if (this.ownsState) this.flush()
  }

  clear() {
    hideTip(this)
    this.query = ''
    this.input.set_value('')
    this.handle.focus()
    this.move(0)
  }

  change(page, group) {
    this.clear()
    this.menu = null
    this.resetSelection = true
    cancelDrag(this)
    this.tools = false
    this.state.page = page
    this.temporaryTab = null
    this.requestedTab = null
    this.reviewTarget = this.target = null
    if (group) {
      this.target = 'group:' + group
      this.state.folds[this.target] = false
    }
    if (page === 'Spaces') this.state.last = null
  }

  move(n) {
    this.at = Math.max(0, Math.min(this.list.length - 1, n))
    this.scroll.scroll_to_item(this.at)
  }

  pin(item) {
    if (departed(this, item)) return
    const pinned = !isPinned(item, this.state)
    for (const id of item.spaceIds ?? [item.id]) this.state.pins[id] = pinned
  }
  toggle(r) {
    if (this.query) return
    this.state.folds[r.foldKey || r.id] = !r.closed
  }

  activate(r, cx) {
    hideTip(this)
    this.pendingJump?.cancel()
    this.menu = null
    if (r.i?.hidden) return showMenu(this, r, this.at, true)
    if (r.kind === 'head') return this.toggle(r)
    if (r.kind === 'detached') return peek(r.i, this.state)
    if (r.i?.kind === 'tab' && this.options.reveal) {
      this.requestedAt = Date.now()
      this.requestedTab = r.id
      this.state.folds[r.id] = false
    }
    this.pendingJump = openItem(r.i, r.result, cx)
  }

  nextRequest() {
    if (!this.model) return this.change('Inbox')
    const list = requests(this)
    if (!list.length) return this.change('Inbox')
    const index = list.findIndex(i => i.id === this.lastRequest)
    const i = list[(index + 1) % list.length]
    this.lastRequest = i.id
    this.change('Inbox', i.status)
    this.reviewTarget = i.id
    openItem(i)
  }

  desktopAlert(body) {
    if (window()?.platform !== 'macos' || !this.options.desktop) return
    const script = 'on run argv\ndisplay notification (item 1 of argv) with title "Herdr Watchdesk"\nend run'
    exec('/usr/bin/osascript', ['-e', script, '--', body]).then(result => {
      if (result.code !== 0) throw Error()
    }).catch(() => notify({ title: 'Desktop alert unavailable' }))
  }

  alert(changed) {
    if (!changed.length || checking()) return
    const body = this.options.private_alerts === false
      ? changed.map(alertText).join('\n').slice(0, 300) : 'An agent needs your attention.'
    this.desktopAlert(body)
    if (this.options.sound) playSound('blocked')
    if (this.options.alerts) notify({ title: 'Watchdesk · Attention required', body, level: 'warning' })
  }

  update(cx) {
    const data = readData()
    reconcileUnresolved(this, cx)
    // Before the model and its reply signature, so a new receipt is saved at once.
    reconcileDetachedReceipts(data, this.state.records)
    const model = this.modelFor(data)
    this.model = model
    this.alert(supervise(this))
    this.model = navigationTree(this, model, tabLinks(data))
    const projects = visibleProjects(this.model.roots, this.state, this.options)
    pruneColors(this.state, data.spaces)
    assignNewColors(this, data, projects)
    this.spaceTints = spaceTints(this.state, projects)
    if (this.state.concentrate && !selectedProject(this)) this.state.concentrate = null
    if (this.options.reveal || this.explicitReveal) followTab(this)
    this.explicitReveal = false
    this.model.detached = this.state.page === 'Agents' ? detachedAgents(data, this.model, this.state) : []
    this.refreshRows()
    sampleMemory(this, this.list.filter(r => r.kind === 'detached').map(r => r.i), cx)
    if (this.state.page === 'Agents') this.markCloseRows(data)
    // An open close dialog must see a new reply at once: its agent can exit before a queued save.
    // Compare with the last save, so a render cut short before saving is caught up by the next one.
    if (this.modelCache.replies !== this.savedReplies && !checking()) this.flush()
    else this.queueSave(cx)
  }

  // snapshot() reaches a fixed point: for the same data it leaves the records unchanged.
  // Reuse the model until Herdr's data or the records differ from that point.
  modelFor(data) {
    const input = modelInput(data)
    const cached = this.modelCache
    if (cached?.input === input && unchangedRecords(this.state.records, cached.records) && refreshTitles(cached, data))
      return cached.model
    const model = snapshot(data, this.state)
    this.counts = totals(model.roots)
    if (data.ready && !this.state.transferring && !Object.keys(this.state.pendingMoves || {}).length) pruneFolds(this.state, model)
    const replies = replySignature(this.state.records)
    this.modelCache = { input, model, sources: titleSources(model, data), records: recordState(this.state.records), replies }
    return model
  }

  // Every attached agent pane can request close. Idle local Claude, Codex and Pi
  // panes keep their stricter guard.
  /** @param {ReturnType<typeof readData>} data */
  markCloseRows(data) {
    for (const row of this.list) {
      if (row.kind !== 'node') continue
      row.closable = false
      row.idleGuard = undefined
      const tab = this.model.tabs.get(row.i.tab)
      if (closeKind(row.i) !== 'pane' || !tab || tab.incomplete || this.model.archived?.has(tab.id) ||
          this.temporaryTab === tab.id) continue
      row.closable = true
      if (row.group === 'idle' && data.localReady) row.idleGuard = idleGuard(data, this.state, tab, row.i, true)
    }
  }

  rebuildList() {
    const selected = this.list?.[this.at]
    this.list = withGuides(rows(this.model, this.state, this.options, this.query, this.temporaryTab))
    restoreSelection(this, selected)
    this.resetSelection = false
  }

  refreshRows() {
    this.rebuildList()
    if (this.tip && (this.menu ||
      !this.list.some((r) => r.kind === 'node' && menuKey(r) === this.tip.id))) hideTip(this)
    if (this.menu) {
      const index = this.list.findIndex((r) => r.kind === 'node' && r.id === this.menu && menuKey(r) === this.menuKey)
      if (index < 0) this.menu = null
      else this.at = index
    }
    if (this.target) {
      const agent = this.list.findIndex(r => r.id === this.reviewTarget && r.group && 'group:' + r.group === this.target)
      const index = agent >= 0 ? agent : this.list.findIndex(r => (r.id === this.target || r.task?.id === this.target) && !r.alias)
      if (index >= 0) this.move(index)
      else if (this.state.page === 'Spaces') this.move(this.list.findIndex(r => r.task?.active || r.i?.kind === 'tab' && r.i.active))
      this.reviewTarget = null
      this.target = null
    }
    if (this.at >= this.list.length) this.at = Math.max(0, this.list.length - 1)
    if (checking() || this.state.page === 'Hidden Spaces') return
    const ids = this.list.filter((r) => r.kind === 'node' && r.i.agent && !r.i.ended).map((r) => r.id)
    setAgentOrder([...new Set(ids)])
  }

  render(cx) {
    if (props()?.closeKeys) return div()
    if (props()?.idleReview) return idleReview(this, props(), cx)
    if (props()?.closeTarget) return closeDialog(this, props())
    if (props()?.detachedTarget) return detachedDialog(this, props())
    if (props()?.history) return historyDialog(this, props().overlay)
    if (props()?.review) return reviewDialog(this, props())
    if (props()?.dialog) return dialogView(this, props(), cx)
    if (props()?.discussionSpace) return agentPicker(this, props())
    this.t = /** @type {Record<string, `#${string}`>} */ (theme())
    this.options = layoutOptions()
    this.update(cx)
    refreshIdeas(this, cx)
    advanceTeam(this, cx)
    this.headerStyle = headerStyle(this)
    this.measureProjects = false
    trackProjects(this, cx)
    const body = this.treeBody()
    return this.sidebar(body)
  }

  treeBody() {
    if (this.measureProjects) this.projectZoom = Number(settings().zoom) || 1
    const body = v_flex()
      .id('focus-list')
      .flex_1()
      .min_h(0)
      .mx(6)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .on_window_mouse_move((e, c) => trackDrag(this, e, c))
      .on_window_mouse_up('left', (e, c) => {
        if (this.drag) endDrag(this, e, c)
        else this.press = null
      })
      .on_scroll_wheel((_, c) => {
        if (this.drop) {
          this.drop = null
          c.notify()
        }
        if (!this.tip || this.tip.expanded) return
        hideTip(this)
        c.notify()
      })
      .children(this.list.map((r, index) => {
        const element = row(this, r, index)
        if (this.measureProjects && this.menu !== r.id) element.on_size_change(({ height }) => {
          this.rowHeights[index] = height / this.projectZoom
          this.projectDirty = true
        })
        return element
      }))
    if (!this.list.length) body.child(emptyList(this))
    return body
  }

  sidebar(body) {
    const box = v_flex()
      .id('focus')
      .size_full()
      .track_focus(this.handle)
      .on_size_change(({ width }, c) => {
        const logical = width / (Number(settings().zoom) || 1)
        const narrow = logical < 270, wide = logical >= 390
        const stackHeader = logical < 350
        if (stackHeader === this.stackHeader && narrow === this.narrow && wide === this.wide) return
        this.stackHeader = stackHeader
        this.narrow = narrow
        this.wide = wide
        c.notify()
      })
      .text_size(13)
      .text_color(this.t.foreground)
      .on_key_down((e, c) => keydown(this, e, c))
      .child(header(this))
    return this.panels(box, body)
  }

  panels(box, body) {
    if (this.options.banner && this.counts.blocked + this.counts.failed) box.child(banner(this))
    if (this.storageError) box.child(storageNotice(this))
    box.child(search(this))
    if (this.tools) box.child(toolsPanel(this))
    if (this.state.page === 'Teams') box.child(teamsBar(this))
    if (this.state.page === 'Inbox') box.child(inboxBar(this))
    const first = this.projectContext?.sticky
    if (this.options.sticky_projects && first) {
      box.child(div().mx(6).px(9).py(4).flex_none().rounded(5).bg(this.t.surface)
        .font_semibold().truncate().tooltip(first.name).child(first.name))
    }
    box.child(body)
    if (this.drag) box.child(dragBar(this))
    return box.child(footer(this))
  }
}

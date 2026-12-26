import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { closeOverlay, knownAgents, openOverlay, panes, run, spaces, theme } from 'herdr'
import { shownFolder } from './projects.js'
import { showTasks } from './reviewStack.js'
import { startsIn } from './presentation.js'

export function chooseAgent(space, language) {
  openOverlay({ mod: 'herdr-watchdesk', kind: 'dialog', width: 340, height: 360,
    props: { discussionSpace: space, language } })
}

export function loadAgents(view, id, cx) {
  view.handle = cx.focus_handle()
  view.handle.focus()
  const space = spaces().find((s) => s.id === id)
  if (!space) return
  // Both as they are now: the list keeps naming the destination it will start in.
  view.name = space.name
  view.folder = shownFolder(spaces(), panes())(id)
  view.message = 'Checking installed agents…'
  cx.spawn(async (c) => {
    try {
      const agents = await knownAgents({ on: space.machine })
      view.choices = agents.filter((agent) => agent.installed && agent.run?.length)
      view.message = 'No agents installed'
    } catch {
      view.message = 'Could not check installed agents'
    }
    c.notify()
  })
}

export function agentPicker(view, { discussionSpace: id, language, overlay }) {
  const t = /** @type {Record<string, `#${string}`>} */ (theme())
  const close = () => closeOverlay(overlay)
  const box = v_flex().id('discussion').track_focus(view.handle).size_full().p(12).bg(t.popover)
    .text_size(13).text_color(t.foreground).on_key_down((e, cx) => {
      if (e.key !== 'escape') return
      cx.stop_propagation()
      close()
    })
  if (!spaces().some((s) => s.id === id)) return box.child('Space no longer available')
  box.child(h_flex().items_center().p(6)
    .child(div().flex_1().min_w(0).whitespace_normal().font_semibold().child('New discussion · ' + view.name))
    .child(div().id('cancel').cursor_pointer().on_click(close).child('×')))
  if (view.folder) box.child(div().flex_none().px(6).whitespace_normal().text_size(12).text_color(t.muted)
    .child(startsIn({ options: { language } }, view.folder)))
  if (!view.choices?.length) return box.child(div().p(6).text_color(t.muted).child(view.message))
  const list = v_flex().id('agents').flex_1().min_h(0).overflow_y_scrollbar()
  for (const agent of view.choices) list.child(agentChoice(agent, id, view.folder, close, t))
  return box.child(list)
}

function agentChoice(agent, space, folder, close, t) {
  return div().id('start-' + agent.key).flex_none().p(7).rounded(5).cursor_pointer()
    .hover((s) => s.bg(t.hover)).child(agent.name).on_click(() => {
      close()
      // In the folder the space showed when this list opened.
      if (spaces().some((s) => s.id === space)) {
        showTasks()
        run('tab.new', { space, ...(folder ? { folder } : {}), argv: agent.run })
      }
    })
}

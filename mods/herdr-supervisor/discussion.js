import { div } from 'gpui-kit'
import { h_flex, v_flex } from 'gpui-base'
import { closeOverlay, knownAgents, openOverlay, run, spaces, theme } from 'herdr'

export function chooseAgent(space) {
  openOverlay({ mod: 'herdr-supervisor', kind: 'popup', width: 230, height: 260, props: { discussionSpace: space } })
}

export function loadAgents(view, id, cx) {
  view.handle = cx.focus_handle()
  view.handle.focus()
  const space = spaces().find((s) => s.id === id)
  if (!space) return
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

export function agentPicker(view, { discussionSpace: id, overlay }) {
  const t = /** @type {Record<string, `#${string}`>} */ (theme())
  const close = () => closeOverlay(overlay)
  const box = v_flex().id('discussion').track_focus(view.handle).size_full().p(6).bg(t.popover)
    .text_size(13).text_color(t.foreground).on_key_down((e, cx) => {
      if (e.key !== 'escape') return
      cx.stop_propagation()
      close()
    })
  const space = spaces().find((s) => s.id === id)
  if (!space) return box.child('Space no longer available')
  box.child(h_flex().items_center().p(6)
    .child(div().flex_1().truncate().font_semibold().child('New discussion · ' + space.name))
    .child(div().id('cancel').cursor_pointer().on_click(close).child('×')))
  if (!view.choices?.length) return box.child(div().p(6).text_color(t.muted).child(view.message))
  const list = v_flex().id('agents').flex_1().min_h(0).overflow_y_scrollbar()
  for (const agent of view.choices) list.child(agentChoice(agent, id, close, t))
  return box.child(list)
}

function agentChoice(agent, space, close, t) {
  return div().id('start-' + agent.key).flex_none().p(7).rounded(5).cursor_pointer()
    .hover((s) => s.bg(t.hover)).child(agent.name).on_click(() => {
      close()
      if (spaces().some((s) => s.id === space)) run('tab.new', { space, argv: agent.run })
    })
}

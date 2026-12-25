import { div } from 'gpui-kit'
import { h_flex, v_flex, Input, InputState, Textarea, TextareaState } from 'gpui-base'
import { knownAgents } from 'herdr'
import { closeSelf, dialogButton, field, reply, shell } from './dialog.js'
import { TOKEN, ideaCommand, ideaProblem, resolvePrompt, templateProblem } from './ideas.js'

const target = v => v.data.choices.find(s => s.id === v.space)
const note = (v, text) => div().flex_none().whitespace_normal().text_color(v.t.muted).child(text)
const button = (v, id, label, action, look = 'plain') => dialogButton(v, id, label, action, look)
const area = (v, id) => field(v, Textarea.new(v.text), id).h(142).py(6)

export function initIdeas(v, cx) {
  const { mode, space, draft, list } = v.data
  v.space = space
  change(v, mode, draft?.rev ? list.find(i => i.rev === draft.rev) : undefined, cx)
  if (draft) {
    if (mode === 'edit') v.title.set_value(draft.title)
    v.text.set_value(mode === 'launch' ? draft.prompt : draft.description)
    v.error = v.data.error
  }
}

function change(v, mode, idea = undefined, cx = undefined) {
  v.mode = mode
  v.idea = idea
  v.error = null
  v.back = mode === v.data.mode ? null : () => { v.space = v.data.space; change(v, 'list'); v.handle.focus() }
  if (mode === 'list' || mode === 'delete') return
  v.text = TextareaState.new({ rows: 5, placeholder: mode === 'edit' ? 'Description (optional)' : 'Launch prompt' })
  if (mode === 'edit') {
    v.title = InputState.new({ placeholder: 'What do you want to remember?' })
    v.title.set_value(idea?.title || '')
    v.text.set_value(idea?.description || '')
    v.title.on('submit', (_, c) => { if (v.mode === 'edit') submit(v); c.notify() })
    v.title.focus()
  } else if (mode === 'template') {
    v.text.set_value(v.data.template)
  } else {
    v.text.set_value(v.data.draft?.prompt ?? resolvePrompt(v.data.template, idea))
    if (v.data.copyOnly) return
    v.agent = v.agents = null
    const input = v.text
    cx.spawn(async c => {
      try {
        const programs = await knownAgents({ on: target(v).machine })
        if (input === v.text) {
          v.agents = programs.filter(p => ideaCommand(p, 'idea'))
          v.agent = v.agents.find(p => p.key === v.data.draft?.start)
        }
      } catch { if (input === v.text) v.agents = [] }
      c.notify()
    })
  }
}

function submit(v) {
  if (v.finished || v.data.copyOnly) return
  const data = { space: v.space, rev: v.idea?.rev }
  if (v.mode === 'template') {
    data.template = v.text.value()
    v.error = templateProblem(data.template)
  } else if (v.mode === 'edit') {
    data.title = v.title.value().trim()
    data.description = v.text.value().trim()
    v.error = !target(v) ? 'Select a project.' : ideaProblem(data.title, data.description)
  } else if (v.mode === 'launch') {
    data.start = v.agent?.key
    data.prompt = v.text.value()
    v.error = !v.agent ? 'Select an agent.' : !ideaCommand(v.agent, data.prompt) &&
      (data.prompt.startsWith('@') ? 'Start with text, not an @ file attachment.' : 'Enter a prompt of up to 20,000 characters.')
  } else if (v.mode === 'delete') data.delete = true
  else return
  if (v.error) return
  closeSelf(v)
  reply(v, data)
}

function list(v, body) {
  for (const idea of v.data.list) {
    const row = h_flex().flex_none().gap(6).items_center()
      .child(div().flex_1().min_w(0).whitespace_normal().child(idea.title))
      .child(button(v, 'launch-' + idea.rev, 'Start…', c => change(v, 'launch', idea, c)))
      .child(button(v, 'edit-' + idea.rev, 'Edit', () => change(v, 'edit', idea)))
      .child(button(v, 'remove-' + idea.rev, 'Delete…', () => change(v, 'delete', idea)))
    body.child(row)
  }
  if (!v.data.list.length) body.child(note(v, 'No ideas yet.'))
}

export function ideasView(v) {
  const body = v_flex().id('ideas-body').flex_1().min_h(0).gap(10).overflow_y_scrollbar()
  const buttons = [button(v, 'cancel', v.mode === 'list' ? 'Close' : 'Cancel', () => v.back ? v.back() : closeSelf(v))]
  const project = target(v)
  let title = 'Ideas · ' + project?.label
  if (v.mode === 'list') {
    list(v, body)
    buttons.push(button(v, 'new-idea', '+ Idea', () => change(v, 'edit'), 'primary'))
  } else if (v.mode === 'template') {
    title = 'Ideas · Launch prompt'
    body.child(note(v, 'Use {{idea}} for the title and optional description. You can edit the result before each launch.'))
      .child(area(v, 'template'))
    buttons.unshift(button(v, 'reset-template', 'Reset to default', () => v.text.set_value(TOKEN)))
  } else if (v.mode === 'edit') {
    title = v.idea ? 'Edit idea' : 'New idea'
    body.child(field(v, Input.new(v.title), 'idea-title').h(34))
      .child(note(v, project ? project.label + ' · ' + project.folder : 'Choose a project'))
      .child(area(v, 'description'))
    if (!v.idea) {
      body.child(note(v, 'Project'))
      const bar = h_flex().flex_none().flex_wrap().gap(5)
      for (const s of v.data.choices) bar.child(button(v, 'destination-' + s.id, s.label,
        () => { v.space = s.id }, s.id === v.space ? 'primary' : 'plain'))
      body.child(bar)
    }
  } else if (v.mode === 'delete') {
    title = 'Delete this idea permanently?'
    body.child(note(v, v.idea.title))
  } else if (v.data.copyOnly) {
    title = 'Unsent prompt · ' + project.label
    body.child(note(v, project.folder)).child(area(v, 'prompt'))
  } else {
    title = 'Start from idea · ' + project.label
    body.child(note(v, project.folder))
    if (!v.agents?.length) body.child(note(v, v.agents ? 'No supported agents available on this machine.' : 'Checking agents…'))
    const bar = h_flex().flex_none().flex_wrap().gap(5)
    for (const p of v.agents || []) bar.child(button(v, 'agent-' + p.key, p.name || p.key,
      () => { v.agent = p }, v.agent === p ? 'primary' : 'plain'))
    body.child(bar).child(area(v, 'prompt')).child(note(v, 'Starting a new task removes this idea. No history is kept.'))
  }
  if (v.mode !== 'list' && !v.data.copyOnly) buttons.push(button(v, 'confirm-idea', v.mode === 'delete' ? 'Delete' : v.mode === 'launch' ? 'Start' : 'Save',
    () => submit(v), v.mode === 'delete' ? 'danger' : 'primary'))
  return shell(v, title, body, buttons, undefined, [v.error, v.t.ansi1])
}

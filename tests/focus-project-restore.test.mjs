import assert from 'node:assert/strict'
import { register } from 'node:module'
import test from 'node:test'
import { reset, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Focus } = await import('../mods/herdr-watchdesk/main.js')
const { projectColor, setProjectColor } = await import('../mods/herdr-watchdesk/colors.js')
const cx = {
  focus_handle: () => ({ focus() {}, is_focused: () => true }),
  stop_propagation() {}, notify() {}, timer, spawn() {},
}

function click(view, id) {
  function find(node) {
    if (node.elementId === id) return node
    for (const child of node.childNodes ?? []) {
      const match = find(child)
      if (match) return match
    }
  }
  const button = find(view.render(cx))
  assert.ok(button, id)
  button.click({ click_count: 1 }, cx)
}

for (const restore of ['restore-space-a', 'show-all-hidden']) {
  test(`${restore}: rejoining an uncolored space keeps the visible project color`, () => {
    reset({
      options: { group_spaces: true, empty: true, review_rows: false },
      spaces: ['a', 'b'].map(id => ({ id, name: 'Design', tabs: [{ id: 'tab-' + id }] })),
      panes: ['a', 'b'].map(id => ({ terminal: id, tab: 'tab-' + id, pane: 'p-' + id, cwd: '/work/design' })),
    })
    const view = new Focus()
    view.init({}, cx)
    view.state.hiddenSpaces = ['a']
    view.render(cx)
    const project = () => view.list.find(row => row.i?.kind === 'space').i
    assert.equal(project().id, 'b')
    setProjectColor(view.state, project(), 'ansi2')
    assert.equal(projectColor(view.state, project()), 'ansi2')
    click(view, 'view-hidden')
    click(view, restore)
    if (view.state.page !== 'Spaces') click(view, 'Spaces')
    view.render(cx)
    assert.deepEqual(project().spaceIds, ['a', 'b'])
    assert.equal(view.state.colors.b, 'ansi2')
    assert.equal(projectColor(view.state, project()), 'ansi2')
    assert.equal(view.spaceTints.get('b'), 'ansi2')
  })
}

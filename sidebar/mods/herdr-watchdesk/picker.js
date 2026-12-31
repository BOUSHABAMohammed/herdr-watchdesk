import { notify, panes, spaces } from 'herdr'
import { departed } from './actions.js'
import { folderSet } from './projects.js'
import { colorChoices, projectColor, rememberColor } from './colors.js'
import { openDialog } from './dialog.js'
import { tabLabel } from './model.js'
import { destinations, moveWarning, paneProblem, snapshotPanes, tabProblem, transfer } from './transfer.js'

// Move to… and Color…: a centered list. The dialog returns an ID, the action runs here.
export function openPicker(v, { title, choices, empty }) {
  if (!choices.length) return notify({ title: empty || 'Nothing to choose', level: 'info' })
  const shown = choices.map(({ run, ...choice }) => choice)
  openDialog(v, 'choices', { title, choices: shown }, (data, cx) => choices.find(c => c.id === data.choose)?.run(cx))
}

export function openColorPicker(v, project) {
  const title = 'Color · ' + project.name
  const choices = colorChoices(v, project)
  choices.splice(choices.findIndex(c => c.id === 'suggest') + 1, 0, { id: 'custom', label: 'Custom HEX…', run: () => {
    openDialog(v, 'hex', { title, value: projectColor(v.state, project) }, data => {
      if (!departed(v, project)) rememberColor(v.state, project, data.choose)
    })
  } })
  openPicker(v, { title, choices: choices.map(c => ({ ...c, swatch: c.token ? undefined : false,
    run: () => { if (!departed(v, project)) c.run() } })) })
}

function spawnTransfer(v, cx, args) {
  cx.spawn(async (c) => {
    await transfer(v, c, args)
    c.notify()
  })
}

// Keyboard and menu equivalent of dragging a tab or pane onto another space.
export function openMovePicker(v, i) {
  const isTab = i.kind === 'tab'
  const problem = isTab ? tabProblem(i.id) : paneProblem(i)
  if (problem) return notify({ title: 'Cannot move', body: problem, level: 'warning' })
  const sourceTab = isTab ? i.id : i.tab
  const sourceSpace = isTab ? i.space.id : v.model.tabs.get(i.tab)?.space.id
  const expect = snapshotPanes(panes().filter((p) => isTab ? p.tab === i.id : p.terminal === i.id))
  const choices = []
  for (const { space, label } of destinations(v, sourceSpace)) {
    // The person picked a folder: refuse if the destination's terminals are elsewhere by now.
    const folders = () => folderSet(spaces(), panes(), space.id), picked = folders()
    const refuse = body => notify({ title: 'Cannot move', body: body + ' Choose again.', level: 'warning' })
    // `shown` is the warning the person accepted: never do more than it said.
    const into = (cx, shown, split, args) => {
      if (folders() !== picked) return refuse('The destination folder changed.')
      if (moveWarning(split || !isTab ? 'pane' : 'tab', sourceTab, split) === shown) return spawnTransfer(v, cx, args)
      refuse('What this move would do has changed.')
      const now = isTab ? v.model.tabs.get(i.id) : v.model.items.get(i.id)
      if (now) openMovePicker(v, now)
    }
    const hint = moveWarning(isTab ? 'tab' : 'pane', sourceTab, false)
    choices.push({
      id: 'new-' + space.id, label: 'New task in ' + label,
      hint, warn: true,
      run: (cx) => into(cx, hint, false, isTab
        ? { destSpace: space.id, wholeTab: i.id, focus: 'tab', expect }
        : { addresses: [i.id], destSpace: space.id, expect }),
    })
    if (isTab) continue
    space.children.forEach((tab, n) => {
      const twin = space.children.filter((t) => tabLabel(t) === tabLabel(tab)).length > 1
      const split = moveWarning('pane', sourceTab, true)
      choices.push({
        id: 'into-' + tab.id, label: 'Split into ' + tabLabel(tab) + (twin ? ' (#' + (n + 1) + ')' : '') + ' · ' + label,
        hint: split, warn: true,
        run: (cx) => into(cx, split, true, { addresses: [i.id], destSpace: space.id, destTab: tab.id, expect }),
      })
    })
  }
  openPicker(v, {
    title: 'Move ' + (isTab ? tabLabel(i) : i.name) + ' to…',
    choices,
    empty: 'No other local space to move to',
  })
}

export { spawnTransfer }

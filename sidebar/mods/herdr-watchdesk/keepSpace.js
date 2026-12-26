import { layoutOptions, panes, run, spaces, terminals } from 'herdr'

export const keepSpaces = () => layoutOptions().keep_spaces === true

/** @param {string} space @param {string} tab */
export function replacementReady(space, tab) {
  const owner = spaces().find(s => s.id === space)
  if (!owner?.tabs.some(t => t.id === tab)) return false
  const others = new Set(owner.tabs.filter(t => t.id !== tab).map(t => t.id))
  const live = new Set(terminals().filter(t => t.state === 'live').map(t => t.address))
  return panes().some(p => others.has(p.tab) && p.terminal && live.has(p.terminal))
}

// Leave the source selected until its replacement exists. Omitting argv and folder
// lets Herdr choose the machine's shell and inherit the space's current folder.
/** @param {string} space @param {string} tab @param {{sleep: Function}} cx */
export async function ensureTerminal(space, tab, cx) {
  const owner = spaces().find(s => s.id === space)
  if (!owner?.tabs.some(t => t.id === tab)) throw Error('The original task is gone.')
  if (owner.tabs.length > 1) return
  run('tab.new', { space, focus: false })
  for (let attempt = 0; attempt < 50; attempt++) {
    await cx.sleep(60)
    if (replacementReady(space, tab)) return
  }
  throw Error('The replacement terminal did not start.')
}

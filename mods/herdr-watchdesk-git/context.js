import { appHome, exec as hostExec, focused, keys, layout, panes, shared, spaces, writeTextFile } from 'herdr';

// Resolve the bundled helper only from the host, never from saved selections or the worktree.
export const exec = Object.assign((...args) => hostExec(...args), {
  async pi(repo, target, action, id, text, active) {
    if (repo.on != null || !target.pi) throw new Error('Local Pi only.');
    const payload = { action, pid: target.pid, terminal: target.address, binding: target.binding, id, text, entry: target.entry, inline: target.inline, replyTo: target.replyTo };
    let arg;
    if (action === 'send') {
      arg = target.ticket;
      try {
        if (!/^[0-9a-f]{48}$/.test(arg)) throw new Error('Invalid ticket');
        await writeTextFile(`${appHome()}/cache/watchdesk-pi-outbox/${arg}`, JSON.stringify(payload), null);
      } catch { return { status: 'refused', error: 'Could not prepare review. Recheck.' }; }
      if (!active()) action = 'cancel';
    } else arg = JSON.stringify(payload);
    const result = await hostExec('/usr/bin/python3', ['-I', '-B', `${appHome()}/mods/herdr-watchdesk-git/pi_client.py`, action, arg],
      { cwd: repo.cwd, on: null, timeout: 12000 });
    if (result.code !== 0) throw new Error('Pi bridge unavailable.');
    return JSON.parse(result.stdout);
  },
  async verifyFiles(repo, checks, action = 'check') {
    if (repo.on != null) throw new Error('Local worktrees only.');
    const helper = `${appHome()}/mods/herdr-watchdesk-git/verify_fixes.py`;
    const result = await hostExec('/usr/bin/python3', ['-I', '-B', helper, typeof checks === 'string' ? checks : JSON.stringify(checks), action],
      { cwd: repo.cwd, on: null, timeout: 12000 });
    if (result.code !== 0) throw new Error('Could not verify live files. Check for changes, unsupported files or the 8 MiB limit.');
    return action === 'compare' ? JSON.parse(result.stdout) : result.stdout.trim();
  },
  async checkpoint(repo, action, branch, id = '', path = '', context = 0, code = '') {
    if (repo.on != null) throw new Error('Checkpoints are available for local worktrees only.');
    const helper = `${appHome()}/mods/herdr-watchdesk-git/checkpoint.py`;
    const result = await hostExec('python3', ['-I', '-B', helper, action, repo.space, branch, id, path, String(context), code],
      { cwd: repo.cwd, on: null, timeout: 25000 });
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'Checkpoint operation failed.');
    return result.stdout;
  },
});

export const selectionKey = 'watchdesk.git.selection';
export const label = text => text.replace(/[\x00-\x1f\x7f]/g, c => JSON.stringify(c).slice(1, -1));

// The center stack hides a real terminal. Never assume that a previous install,
// the active layout, or a more specific focus section still protects it.
export function centerSafe() {
  try {
    const name = shared('layout');
    if (!name) return false;
    const section = `layout:${name}`;
    const specific = new Set(['terminal', 'mod:herdr-watchdesk', 'mod:herdr-watchdesk-tabs', 'mod:herdr-watchdesk-git', 'mod:herdr-watchdesk-files']);
    const bindings = keys().filter(b => b.section === 'global' || b.section === section || specific.has(b.section));
    const local = new Set(bindings.filter(b => b.section === section).map(b => b.keys));
    const active = bindings.filter(b => b.section !== 'global' || !local.has(b.keys));
    if (active.some(b => /^(?:tab|pane|space)\.close(?::|$)/.test(b.action))) return false;
    return [['cmd-w', 'herdr-watchdesk.close-tab'], ['cmd-shift-w', 'herdr-watchdesk.close-pane']]
      .every(([key, action]) => {
        const matches = active.filter(b => b.keys === key);
        return matches.filter(b => !specific.has(b.section)).length === 1 && matches.every(b => b.action === action);
      });
  } catch { return false; }
}

export function location() {
  const space = spaces().find(s => s.active);
  if (!space) return null;
  const focus = focused();
  if (focus && focus.space !== space.id) return null;
  const pane = focus?.pane && panes().find(p => p.pane === focus.pane);
  const cwd = pane?.cwd || focus?.cwd || space.folder;
  if (!cwd) return null;
  const on = focus?.pane === null && focus.terminal
    ? (focus.terminal.includes('/') ? focus.terminal.split('/')[0] : null) : space.machine ?? null;
  return { space: space.id, tab: space.tabs.find(t => t.active)?.id, on, cwd };
}

export function visible(node = layout()) {
  if (!node || node.hidden) return false;
  if (node.id === 'changes') return true;
  return node.children?.some(child => (node.type !== 'stack' || child.id === node.active) && visible(child)) ?? false;
}

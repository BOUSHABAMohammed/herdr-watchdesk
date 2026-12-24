// Display names are never routing keys. Limit terminal-controlled text to one line.
function title(value) {
  return String(value ?? '').replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\s]+/gu, ' ').trim().slice(0, 52);
}

export function agentLabel(a, t) {
  const type = ({ pi: 'Pi', codex: 'Codex', 'claude-code': 'Claude Code', claude: 'Claude Code',
    copilot: 'Copilot', 'github-copilot': 'Copilot', gemini: 'Gemini' })[a.app] || title(a.program?.name || a.app);
  const name = [a.pane_name, t?.name, a.tab_name, t?.report?.task, t?.title, a.title, t?.template]
    .map(title).find(s => s && !/^\d+$/.test(s) && s !== a.address && s.toLowerCase() !== type.toLowerCase());
  return `${name || (a.tab_name ? `Task ${title(a.tab_name)}` : 'Unnamed task')} · ${type}`;
}

export function distinguish(choices) {
  const labels = choices.map(c => c.label);
  for (const c of choices) {
    if (labels.filter(s => s === c.label).length < 2) continue;
    const peers = choices.filter((_, i) => labels[i] === c.label);
    const tab = title(c.task);
    c.label += tab && peers.filter(p => title(p.task) === tab).length === 1
      ? ` · ${/^\d+$/.test(tab) ? 'Task ' : ''}${tab}` : ` · ${c.address}`;
  }
}

export function threadKey(draft) {
  const o = draft.origin;
  return o?.stamp ? JSON.stringify([o.tab, o.agent, o.stamp, o.conversation ?? null, o.batch ?? null]) : `unassigned:${draft.id}`;
}

export function threads(drafts) {
  const groups = new Map();
  for (const d of drafts) {
    const key = threadKey(d);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  return [...groups.values()];
}

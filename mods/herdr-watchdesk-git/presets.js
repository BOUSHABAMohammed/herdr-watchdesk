// A worktree keeps a copy, not a live pointer into the shared preset library.
// Changing another project's preset must never redirect a pending review.
export const standard = Object.freeze({ name: 'Opus review', model: 'anthropic/claude-opus-5-6', effort: 'high', instructions: '' });
export const libraryKey = 'watchdesk.git.reviewers.v1';
export const preferenceKey = ({ repo }) => 'watchdesk.git.reviewer.v1:' + JSON.stringify([repo.on ?? null, repo.cwd]);
export const runtimes = Object.freeze({ pi: 'Pi', claude: 'Claude Code', codex: 'Codex' });
export const describeReviewer = p => `${runtimes[p.runtime ?? 'pi']} · ${p.model}${p.custom ? ' (custom, unverified)' : ''} · ${p.effort}`;
const unsafe = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const identifier = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_@~][A-Za-z0-9_./:+@~-]{0,199}$/;
const efforts = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export function profile(value, catalog) {
  const { name, model, effort, instructions, runtime = 'pi' } = value;
  if (!Object.keys(runtimes).includes(runtime)) throw new Error('Unknown reviewer runtime.');
  if (typeof name !== 'string' || !name.trim() || name.length > 40 || unsafe.test(name) || /[\n\t]/.test(name)) throw new Error('Use a preset name of 1–40 characters.');
  const custom = value.custom === true;
  const cliDefault = runtime === 'claude' && effort === 'default';
  if (typeof model !== 'string' || !identifier.test(model) || (!cliDefault && !efforts.includes(effort))) throw new Error('Invalid reviewer model or effort.');
  if (custom && (!cliDefault || !/^anthropic\/claude-[a-zA-Z0-9][a-zA-Z0-9._-]{0,190}$/.test(model))) throw new Error('Enter an exact Claude model ID, not an alias.');
  if (!custom && catalog && !catalog.find(row => row.model === model)?.levels.includes(effort)) throw new Error('Select an available model and effort.');
  if (typeof instructions !== 'string' || instructions.length > 2000 || unsafe.test(instructions)) throw new Error('Use up to 2,000 characters without control codes.');
  return { name: name.trim(), model, effort, instructions: instructions.trim(), ...(runtime === 'pi' ? {} : { runtime }), ...(custom ? { custom } : {}) };
}

export function updateLibrary(entries, name, value, expected) {
  const index = entries.findIndex(row => row.name === name);
  const current = entries[index];
  if (Boolean(current) !== Boolean(expected) || ['name', 'model', 'effort', 'instructions', 'runtime', 'custom'].some(k => current?.[k] !== expected?.[k])) {
    throw new Error('Preset changed. Reopen reviewer settings.');
  }
  if (name === standard.name) throw new Error('Choose a different name to save a copy.');
  if (value === null) return entries.filter(row => row.name !== name);
  if (index < 0 && entries.length >= 16) throw new Error('Remove a preset first (16 maximum).');
  const next = profile(value);
  if (next.name !== name) throw new Error('Preset name changed.');
  return index < 0 ? [...entries, next] : entries.map((row, i) => i === index ? next : row);
}

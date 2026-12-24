import { bucket, sameFile } from './comments.js';
import { agentStamp, visibleText } from './fixes.js';

export const replyKey = scope => bucket(scope) + ':replies';
export const canMirror = rows => rows.length < 12 && JSON.stringify(rows).length < 140000;

export function submitted(attempt, receipt, target, origin, drafts, note) {
  if (!target.inline || !target.binding || !origin?.conversation || !origin.stamp || !receipt?.entry ||
      receipt.pid !== target.pid || origin.agent !== target.address || attempt.address !== target.address) return null;
  return { id: attempt.id, at: attempt.at, label: target.label, origin, pane: target.pane,
    binding: target.binding, entry: receipt.entry, pid: receipt.pid, state: 'waiting', note,
    parent: drafts[0].parent ?? null,
    comments: drafts.map(({ file, head, version, text, anchor }) => ({ file, head, version, text, anchor })) };
}

export function endpoint(row, agents, terminals) {
  const a = agents.find(a => a.address === row.origin.agent && a.tab === row.origin.tab && a.pane === row.pane && a.app === 'pi');
  const t = terminals.find(t => t.address === row.origin.agent);
  if (!a || t?.state !== 'live' || !row.origin.stamp || agentStamp(t) !== row.origin.stamp || t.foreground.pid !== row.pid) return null;
  return { address: a.address, pi: true, pid: row.pid, binding: row.binding, entry: row.entry };
}

export function resultFor(row, result, now = Date.now()) {
  const fallback = { ...row, state: 'terminal' };
  if (row.state !== 'waiting') return row;
  if (result && ['unknown', 'refused', 'running'].includes(result.status)) {
    return now - row.at < 30 * 60000 ? row : fallback;
  }
  if (!result || result.id !== row.id) return fallback;
  if (result.status !== 'settled' || result.entry !== row.entry || typeof result.final !== 'string' ||
      !result.final || result.final === result.entry || typeof result.answer !== 'string' || !result.answer.trim() ||
      result.answer.length > 6000 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(result.answer)) return fallback;
  const answer = visibleText(result.answer);
  return answer.length <= 6000 ? { ...row, state: 'answered', answer, final: result.final } : fallback;
}

export function inlineRows(records, selection, version) {
  if (!version || selection.repo.history) return [];
  return records.filter(r => !r.resolved).flatMap(r => r.comments.filter(c => c.head === selection.head &&
    c.version === version && sameFile(c.file, selection.file)).map(c => ({ ...c, reply: r })));
}

export function replySummary(row) {
  if (row.state === 'waiting') return 'Waiting for Pi…';
  if (row.state === 'terminal') return 'Check the original conversation in Pi';
  return (row.comments.length > 1 ? 'Batch reply · ' : '') + row.answer.replace(/\s+/g, ' ');
}

export function followUp(row, comment, id, text, change) {
  if (row.resolved || row.state !== 'answered' || !row.comments.includes(comment) || !text.trim()) throw new Error('Choose a current comment and enter a reply.');
  const context = { comment: comment.text.slice(0, 220), answer: row.answer.slice(0, 420) };
  return { ...comment, id, context, parent: row.id, replyTo: row.final, origin: { ...row.origin, batch: id, label: row.label },
    text: (change ? 'Requested change: ' : 'Question only, do not edit: ') + text.trim() };
}

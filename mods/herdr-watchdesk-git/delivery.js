import { formatReview, validateDrafts } from './comments.js';

// No inferred agents, shell fallback, forced pastes or automatic launches.
import { agentLabel, distinguish, threadKey } from './threads.js';

export function recipients(scope, agents, terminals) {
  return candidatesFor(scope, agents, terminals, 'idle');
}

// A read completion can look idle in the app while the core still reports done.
// It is eligible for clipboard navigation only, never for the send transport.
export function handoffs(scope, agents, terminals) {
  return candidatesFor(scope, agents, terminals, 'done');
}

function candidatesFor(scope, agents, terminals, status) {
  const result = [];
  for (const a of agents) {
    const t = terminals.find(t => t.address === a.address);
    const machine = a.address.includes('/') ? a.address.split('/')[0] : null;
    if (a.app === 'watchdesk-review' || !t || a.space !== scope.repo.space || machine !== scope.repo.on || !a.pane || !a.tab ||
        a.status !== 'idle' || t.status !== status || t.state !== 'live' || t.parent ||
        (status === 'done' && (!(t.turn > 0) || t.labels?.['herdr.seen'] !== String(t.turn))) ||
        !a.program?.agent || !t.program?.agent || t.program.shell || !a.app || a.app !== t.report?.app ||
        t.report.state !== status || !t.created_ms || !(t.pid > 1) || !(t.foreground?.pid > 1) ||
        !t.foreground.cwd || !t.foreground.name || /^(?:sh|bash|zsh|ksh|dash|fish|nu|pwsh|cmd|powershell)(?:\.exe)?$/i.test(t.foreground.name)) continue;
    const identity = JSON.stringify([a.address, a.space, a.tab, a.pane, a.app, a.seq, a.since,
      t.created_ms, t.pid, t.foreground.pid, t.foreground.cwd, t.program.key, t.turn, t.report.session, status]);
    result.push({ identity, address: a.address, cwd: t.foreground.cwd, tab: a.tab, pane: a.pane,
      pi: machine == null && a.app === 'pi', pid: t.foreground.pid,
      manual: status === 'done', name: a.program.name || a.app, focused: a.focused,
      task: a.tab_name, label: agentLabel(a, t) });
  }
  return result;
}

// Remember the task, not presumed authorship. A busy task is not an invitation
// to redirect the review to whichever other agent happens to be idle.
export async function resolveTargets(exec, scope, agents, terminals, pinned) {
  const { repo } = scope;
  const candidates = agents.filter(a => a.app !== 'watchdesk-review' && a.space === repo.space && a.tab && a.pane &&
    (a.address.includes('/') ? a.address.split('/')[0] : null) === repo.on);
  const roots = new Map();
  const matching = (await Promise.all(candidates.map(async a => {
    const cwd = terminals.find(t => t.address === a.address)?.foreground?.cwd;
    if (!cwd) return null;
    if (!roots.has(cwd)) roots.set(cwd, exec('git', ['--no-optional-locks', 'rev-parse', '--show-toplevel'],
      { cwd, on: repo.on, timeout: 5000 }).catch(() => null));
    const result = await roots.get(cwd);
    return result?.code === 0 && result.stdout.replace(/\n$/, '') === repo.cwd ? a : null;
  }))).filter(Boolean);
  const choices = [...recipients(scope, matching, terminals), ...handoffs(scope, matching, terminals)];
  distinguish(choices);
  // Probe before offering Send. Bind the button to one Pi session and branch leaf.
  await Promise.all(choices.map(async choice => {
    if (!choice.pi || !exec.pi) return;
    choice.manual = true;
    try {
      const reply = await exec.pi(repo, choice, 'probe');
      if (reply.status === 'ready' && typeof reply.binding === 'string' && reply.binding && /^[0-9a-f]{48}$/.test(reply.ticket)) {
        choice.replies = reply.replies === true;
        choice.ticket = reply.ticket;
        choice.binding = reply.binding;
        choice.manual = false;
      }
    } catch { /* A missing extension offers manual copy, never a terminal send. */ }
  }));
  const task = candidates.filter(a => a.tab === repo.tab);
  const preferred = pinned || repo.agent || task.find(a => a.focused)?.address ||
    (task.length === 1 ? task[0].address : !task.length && matching.length === 1 ? matching[0].address : null);
  const target = choices.find(a => a.address === preferred);
  const owner = matching.find(a => a.address === preferred);
  const reason = target ? null : owner?.status === 'done' ? 'Read the previous turn in the original task, then Recheck. Drafts saved.'
    : owner && owner.status !== 'idle' ? `${owner.program?.name || owner.app} is ${owner.status}. Drafts saved.`
    : preferred ? 'Task agent unavailable or not verified in this worktree.'
    : choices.length ? 'Choose the agent for this review.' : matching.length ? 'No verified idle agent. Drafts saved.' : 'No agent found in this worktree.';
  return { choices, target, reason, preferred, busy: Boolean(owner && owner.status !== 'idle') };
}

export const messageLimit = 8000;
export function messageBytes(text) {
  let bytes = 0;
  for (const c of text) {
    const n = c.codePointAt(0);
    bytes += n < 128 ? 1 : n < 2048 ? 2 : n < 65536 ? 3 : 4;
  }
  return bytes;
}

export function sendProblem(text) {
  if (/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) return 'Control characters in message. Use Copy instead.';
  return messageBytes(text) > messageLimit ? 'Message exceeds 8 KB. Use Copy instead.' : null;
}

const inFlight = new Set();

// Dialogs can reopen in another mod instance. The persisted lease also covers that
// case; once a crashed app stops renewing it, recovery still needs a manual check.
export function canRecover(attempt, now = Date.now()) {
  return Boolean(attempt && !inFlight.has(attempt.id) && (!attempt.until || attempt.until < now));
}

export function renew(io, id) {
  if (!inFlight.has(id)) return;
  const state = io.read();
  if (state.attempt?.id === id) io.write({ ...state, attempt: { ...state.attempt, until: Date.now() + 120000 } });
}

// The host guards idle status at submission. Check identity again after all async reads,
// and durably record the attempt before crossing the transport boundary.
export async function deliver(io, scope, expected, target, text, note, selected = expected.drafts[0]) {
  const drafts = expected.drafts.filter(d => selected && threadKey(d) === threadKey(selected));
  if (!drafts.length) throw new Error('No pending review or eligible recipient.');
  if (selected.parent) {
    if (!target?.binding || !target.replies || !selected.replyTo || selected.origin?.agent !== target.address ||
        selected.origin.tab !== target.tab || JSON.stringify(JSON.parse(target.binding).slice(0, 2)) !== selected.origin.conversation) {
      throw new Error('Original Pi conversation unavailable. Check the original terminal.');
    }
    target = { ...target, replyTo: selected.replyTo };
  }
  return guardedSend(io, scope, expected, target, text, {
    async verify() {
      const { stale, quotes } = await validateDrafts(io.exec, scope, drafts);
      if (stale.length || formatReview(scope, drafts, quotes, note) !== text) throw new Error('Code changed. Check the review again.');
    },
    reserve: attempt => ({ drafts: expected.drafts, attempt: { ...attempt, label: target.label, ids: drafts.map(d => d.id) } }),
    success: () => ({ drafts: expected.drafts.filter(d => !drafts.includes(d)) }),
    submitted: (attempt, receipt) => io.submitted?.(attempt, receipt, drafts),
  });
}

// Share the delivery lease and identity checks, not the state of user drafts.
export async function guardedSend(io, scope, expected, target, text, transaction) {
  if (expected.attempt || !target || target.manual || (target.pi && io.exec.pi && !target.binding)) throw new Error('No pending review or eligible recipient.');
  const problem = sendProblem(text);
  if (problem) throw new Error(problem);
  await transaction.verify();
  const root = await io.exec('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'rev-parse', '--show-toplevel'],
    { cwd: target.cwd, on: scope.repo.on, timeout: 5000 });
  if (root.code !== 0 || root.stdout.replace(/\n$/, '') !== scope.repo.cwd) throw new Error('Recipient is in a different worktree.');
  if (!io.active() || !io.targets().some(t => t.identity === target.identity) || JSON.stringify(io.read()) !== JSON.stringify(expected)) {
    throw new Error('Recipient, workspace or drafts changed. Reopen the review.');
  }
  const attempt = { id: `${Date.now()}-${Math.random()}`, address: target.address, at: Date.now(), until: Date.now() + 120000 };
  io.write(transaction.reserve(attempt));
  if (io.read().attempt?.id !== attempt.id) throw new Error('Could not reserve this review.');
  if (!io.active() || !io.targets().some(t => t.identity === target.identity)) {
    io.write(expected);
    throw new Error('Recipient changed before delivery.');
  }
  inFlight.add(attempt.id);
  let refusal;
  try {
    let received, receipt;
    if (target.binding) {
      const reply = await io.exec.pi(scope.repo, target, 'send', attempt.id, text, () =>
        io.active() && io.read().attempt?.id === attempt.id && io.targets().some(t => t.identity === target.identity));
      received = reply.status === 'received' && reply.id === attempt.id && Boolean(reply.entry);
      if (received && reply.tracked === true) receipt = { entry: reply.entry, pid: target.pid };
      if (reply.status === 'refused') refusal = reply.error || 'Pi declined this review.';
    } else {
      const result = await io.send(['send', '--if', 'idle', '--', target.address, text]);
      received = result.code === 0;
    }
    if (received && io.read().attempt?.id === attempt.id) {
      io.write(transaction.success(attempt, receipt));
      // Presentation failures must never turn a confirmed send into a retry.
      try { transaction.submitted?.(attempt, receipt); } catch { /* Conversation remains in the terminal. */ }
      return true;
    }
  } catch { /* A disconnect or failed receipt write cannot establish non-delivery. */ }
  finally { inFlight.delete(attempt.id); }
  if (refusal && io.read().attempt?.id === attempt.id) {
    io.write(expected);
    throw new Error(refusal);
  }
  if (io.read().attempt?.id === attempt.id) io.write(transaction.reserve({ ...attempt, until: null }));
  return false;
}

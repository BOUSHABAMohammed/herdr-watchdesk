import { randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, realpathSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const peerCheck = fileURLToPath(new URL('./peer.py', import.meta.url));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function trustedPeer(socket) {
  return new Promise(resolve => {
    const child = spawn('/usr/bin/python3', ['-I', '-B', peerCheck], {
      stdio: ['ignore', 'ignore', 'ignore', socket], timeout: 2000,
    });
    child.once('error', () => resolve(false));
    child.once('exit', code => resolve(code === 0));
  });
}

function root(cwd) {
  return realpathSync(execFileSync('/usr/bin/git', ['--no-optional-locks', 'rev-parse', '--show-toplevel'],
    { cwd, timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\n$/, ''));
}

// Track only the most recent correction run in memory. Replacing the session,
// reloading the extension or starting a second run loses automatic eligibility.
export function completionTracker() {
  let run;
  const settled = new Map();
  const interrupt = () => { if (run) run.interrupted = true; };
  return {
    arm(id, text, session, leaf, replyBinding = null) {
      run = { id, text, session: session.getSessionId(), leaf, starts: 0, users: 0, replyBinding };
    },
    event(type, event, ctx) {
      if (!run) return;
      if (type === 'input' && !run.starts && !run.input && event.source === 'extension' && event.text === run.text) {
        run.input = true;
      } else if (type === 'agent_start') {
        if (++run.starts !== 1 || run.settled) interrupt();
      } else if (type === 'message_end') {
        const m = event.message;
        if (m.role === 'user') run.users++;
        if (run.settled || run.users > 1 || ['error', 'aborted', 'length'].includes(m.stopReason)) interrupt();
      } else if (type === 'agent_settled') {
        if (event.aborted !== false || run.starts !== 1 || run.users !== 1 || run.settled) interrupt();
        run.settled = Date.now();
        // Capture only an already verified final answer. A subsequent turn may
        // start before the Git sidebar's next poll, even in another worktree.
        if (ctx && run.replyBinding && !run.interrupted) {
          try {
            const result = this.status(run.id, ctx, { binding: run.replyBinding }, true);
            if (result.answer && result.entry) {
              settled.set(run.id, { session: run.session, binding: run.replyBinding, result });
              if (settled.size > 12) settled.delete(settled.keys().next().value);
            }
          } catch { /* Fall back to the guarded live check. */ }
        }
      } else interrupt();
    },
    status(id, ctx, reply = null, capturing = false) {
      const session = ctx.sessionManager;
      const manual = { status: 'manual', id };
      const saved = reply && !capturing && settled.get(id);
      if (saved) {
        if (saved.session !== session.getSessionId() || saved.binding !== reply.binding || saved.result.entry !== reply.entry ||
            Date.now() - saved.result.finished > 1800000) return manual;
        const branch = session.getBranch();
        const first = branch.findIndex(e => e.id === reply.entry);
        return first >= 0 && branch.findIndex(e => e.id === saved.result.final) > first ? saved.result : manual;
      }
      if (!run || run.id !== id || run.interrupted || run.session !== session.getSessionId() || ctx.hasPendingMessages()) return manual;
      if (reply && (!run.replyBinding || reply.binding !== run.replyBinding || (!capturing && !reply.entry))) return manual;
      if (!run.settled) return { status: 'running', id };
      if (!ctx.isIdle()) return manual;
      const branch = session.getBranch();
      const start = run.leaf == null ? 0 : branch.findIndex(e => e.id === run.leaf) + 1;
      if (run.leaf != null && !start) return manual;
      const entries = branch.slice(start);
      // Pi persists its own system prompt before the first user turn.
      const messages = entries.filter(e => e.type === 'message' && e.message.role !== 'system');
      const first = messages[0], last = messages.at(-1);
      const body = first?.message.content;
      const text = typeof body === 'string' ? body : body?.length === 1 && body[0].type === 'text' ? body[0].text : null;
      // A red test followed by a successful rerun is a normal correction.
      const failed = new Set(), tools = new Map();
      for (const { message: m } of messages) {
        if (m.role === 'assistant' && Array.isArray(m.content)) {
          for (const call of m.content) {
            if (call.type === 'toolCall' && call.id && call.arguments) {
              tools.set(call.id, JSON.stringify([call.name, call.arguments]));
            }
          }
        }
        if (!reply && m.role === 'toolResult') {
          const key = tools.get(m.toolCallId);
          if (!key && m.isError) return manual;
          if (m.isError) failed.add(key); else failed.delete(key);
        }
      }
      if (failed.size || first?.message.role !== 'user' || text !== run.text || entries.some(e => e.type === 'compaction') ||
          messages.slice(1).some(e => !['assistant', 'toolResult'].includes(e.message.role)) ||
          last?.message.role !== 'assistant' || last.message.stopReason !== 'stop' ||
          !last.message.content?.some(c => c.type === 'text' && c.text.trim())) return manual;
      const result = { status: 'settled', id, entry: first.id, finished: run.settled, final: last.id };
      if (!reply) return result;
      if ((!capturing && first.id !== reply.entry) || !last.id || last.id === first.id) return manual;
      // Only final visible assistant text. Never return thinking, tool output or session history.
      const answer = last.message.content.filter(c => c.type === 'text' && typeof c.text === 'string').map(c => c.text).join('\n').trim();
      if (!answer || answer.length > 6000 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(answer)) return manual;
      return { ...result, answer };
    },
  };
}

// The binding changes across reloads, session changes and new conversation turns.
export function receiver(pi, ctx, terminal, worktree, blocked, tracker) {
  const instance = randomUUID(), seen = new Set();
  const session = ctx.sessionManager;
  let pending = false, uncertain = false;
  const binding = () => JSON.stringify([instance, session.getSessionId(), session.getLeafId()]);
  const refuse = error => ({ status: 'refused', error });
  return async (request, connected) => {
    if (request.terminal !== terminal || request.pid !== process.pid || request.root !== worktree || !connected()) {
      return refuse('Pi task or worktree changed. Recheck.');
    }
    if (request.action === 'probe') return { status: 'ready', binding: binding(), replies: Boolean(tracker) };
    const { id, text } = request;
    if (request.action === 'completion') return tracker?.status(id, ctx) ?? { status: 'manual', id };
    if (request.action === 'reply') return tracker?.status(id, ctx, request) ?? { status: 'manual', id };
    if (request.action !== 'send' || typeof id !== 'string' || !id || id.length > 100 || typeof text !== 'string' ||
        !text.startsWith('Review comments on ') || Buffer.byteLength(text) > 8000 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) {
      return refuse('Invalid review.');
    }
    if (seen.has(id)) return { status: 'unknown' };
    if (request.binding !== binding()) return refuse('Pi conversation changed. Recheck.');
    if (request.replyTo != null && !session.getBranch().some(e => e.type === 'message' && e.id === request.replyTo && e.message.role === 'assistant')) {
      return refuse('Original reply is not on this conversation branch. Check Pi.');
    }
    if (uncertain) return refuse('Check the last review in Pi before using /reload.');
    if (pending || blocked() || ctx.mode !== 'tui' || !ctx.isIdle() || ctx.hasPendingMessages()) return refuse('Pi is busy. Recheck when ready.');
    if (ctx.ui.getEditorText() !== '') return refuse('Finish or clear your draft in Pi first.');
    if (!connected()) return refuse('Review closed.');
    const leaf = session.getLeafId();
    seen.add(id);
    pending = true;
    uncertain = true;
    try {
      // No steering, queueing, template expansion or terminal input. A void return
      // is NOT a receipt: wait for the exact next user message on this branch.
      const correction = text.startsWith('Review comments on approved findings · explicit correction request.');
      const inline = !correction && request.inline === true;
      const track = tracker && (correction || inline);
      if (track) tracker.arm(id, text, session, leaf, inline ? request.binding : null);
      pi.sendUserMessage(text, { expandPromptTemplates: false });
      const deadline = Date.now() + 6000;
      while (connected() && Date.now() < deadline) {
        await sleep(40);
        if (!connected() || session.getLeafId() === leaf) continue;
        const branch = session.getBranch();
        const start = leaf == null ? 0 : branch.findIndex(entry => entry.id === leaf) + 1;
        if (leaf != null && !start) break;
        const entry = branch.slice(start).find(e => e.type === 'message' && e.message.role === 'user');
        if (!entry) continue;
        const body = entry.message.content;
        const value = typeof body === 'string' ? body : body.length === 1 && body[0].type === 'text' ? body[0].text : null;
        if (value === text) {
          uncertain = false;
          return { status: 'received', id, entry: entry.id, ...(track ? { tracked: true } : {}) };
        }
        break;
      }
      return { status: 'unknown' };
    } finally { pending = false; }
  };
}

export async function listen(pi, ctx, terminal, blocked, tracker) {
  const dir = join(homedir(), '.cache', 'watchdesk-pi');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) throw new Error('Unsafe Pi bridge directory');
  const path = join(dir, `${process.pid}.sock`);
  if (Buffer.byteLength(path) > 102) throw new Error('Pi bridge path too long');
  try {
    const stale = lstatSync(path);
    if (stale.isSocket() && stale.uid === process.getuid()) unlinkSync(path);
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const sockets = new Set();
  let closed = false;
  const receive = receiver(pi, ctx, terminal, root(ctx.cwd), blocked, tracker);
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    socket.setTimeout(10000, () => socket.destroy());
    const connected = () => !closed && !socket.destroyed && !socket.readableEnded && !socket.writableEnded;
    let data = '', handled = false;
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      if (handled) return socket.destroy();
      data += chunk;
      if (data.length > 24000) return socket.destroy();
      if (!data.includes('\n')) return;
      handled = true;
      socket.pause();
      trustedPeer(socket).then(async ok => {
        if (!ok || !connected()) return socket.destroy();
        socket.resume();
        const request = JSON.parse(data);
        let current;
        try { current = root(ctx.cwd); } catch { current = null; }
        await sleep(1); // Process peer EOF queued while the verifier owned the descriptor.
        const result = current && current === request.root ? await receive(request, connected)
          : { status: 'refused', error: 'Pi worktree changed. Recheck.' };
        if (connected()) socket.end(JSON.stringify(result) + '\n', () => socket.destroy());
      }).catch(() => socket.destroy());
    });
  });
  server.maxConnections = 4;
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(path, resolve); });
  chmodSync(path, 0o600);
  server.unref();
  return async () => {
    closed = true;
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  };
}

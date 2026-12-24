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

// The binding changes across reloads, session changes and new conversation turns.
export function receiver(pi, ctx, terminal, worktree, blocked) {
  const instance = randomUUID(), seen = new Set();
  const session = ctx.sessionManager;
  let pending = false, uncertain = false;
  const binding = () => JSON.stringify([instance, session.getSessionId(), session.getLeafId()]);
  const refuse = error => ({ status: 'refused', error });
  return async (request, connected) => {
    if (request.terminal !== terminal || request.pid !== process.pid || request.root !== worktree || !connected()) {
      return refuse('Pi task or worktree changed. Recheck.');
    }
    if (request.action === 'probe') return { status: 'ready', binding: binding() };
    const { id, text } = request;
    if (request.action !== 'send' || typeof id !== 'string' || !id || id.length > 100 || typeof text !== 'string' ||
        !text.startsWith('Review comments on ') || Buffer.byteLength(text) > 8000 || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) {
      return refuse('Invalid review.');
    }
    if (seen.has(id)) return { status: 'unknown' };
    if (request.binding !== binding()) return refuse('Pi conversation changed. Recheck.');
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
          return { status: 'received', id, entry: entry.id };
        }
        break;
      }
      return { status: 'unknown' };
    } finally { pending = false; }
  };
}

export async function listen(pi, ctx, terminal, blocked) {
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
  const receive = receiver(pi, ctx, terminal, root(ctx.cwd), blocked);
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

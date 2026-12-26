import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { completionTracker, listen } from './bridge.mjs';

export default function watchdesk(pi: ExtensionAPI) {
  let close: (() => Promise<void>) | undefined;
  let prompts = 0;
  let tracker = completionTracker();
  pi.on('agent_start', e => { tracker.event('agent_start', e); });
  pi.on('message_end', e => { tracker.event('message_end', e); });
  pi.on('agent_settled', (e, ctx) => { tracker.event('agent_settled', e, ctx); });
  pi.on('input', e => { tracker.event('input', e); });
  pi.on('session_compact', e => { tracker.event('session_compact', e); });
  pi.on('session_tree', e => { tracker.event('session_tree', e); });
  pi.on('ui_prompt_start', () => { prompts++; });
  pi.on('ui_prompt_end', () => { prompts = Math.max(0, prompts - 1); });
  pi.on('session_start', async (_, ctx) => {
    const terminal = process.env.HC_TERMINAL_ID;
    if (process.platform !== 'darwin' || ctx.mode !== 'tui' || !terminal || !/^t[a-z0-9]+$/.test(terminal)) return;
    try {
      tracker = completionTracker();
      close = await listen(pi, ctx, terminal, () => prompts > 0, tracker);
    } catch (e) {
      if ((e as {status?: number}).status !== 128) ctx.ui.notify('Watchdesk review unavailable: ' + String(e), 'warning');
    }
  });
  pi.on('session_shutdown', async () => { const stop = close; close = undefined; await stop?.(); });
}

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { listen } from './bridge.mjs';

export default function watchdesk(pi: ExtensionAPI) {
  let close: (() => Promise<void>) | undefined;
  let prompts = 0;
  pi.on('ui_prompt_start', () => { prompts++; });
  pi.on('ui_prompt_end', () => { prompts = Math.max(0, prompts - 1); });
  pi.on('session_start', async (_, ctx) => {
    const terminal = process.env.HC_TERMINAL_ID;
    if (process.platform !== 'darwin' || ctx.mode !== 'tui' || !terminal || !/^t[a-z0-9]+$/.test(terminal)) return;
    try {
      close = await listen(pi, ctx, terminal, () => prompts > 0);
    } catch (e) {
      if ((e as {status?: number}).status !== 128) ctx.ui.notify('Watchdesk review unavailable: ' + String(e), 'warning');
    }
  });
  pi.on('session_shutdown', async () => { const stop = close; close = undefined; await stop?.(); });
}

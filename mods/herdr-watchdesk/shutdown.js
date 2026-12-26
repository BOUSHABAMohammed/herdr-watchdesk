import { appHome, checking, terminalRows, window } from 'herdr'
import { python } from './python.js'

// Manual commands are guidance, NEVER terminal input. Herdr queues sends and keys
// for an address, not a foreground process. They can land in the next shell.
const pi = { name: 'Pi', quit: '/quit', ready: piReady }
const claude = { name: 'Claude Code', quit: '/exit' }
const copilot = { name: 'GitHub Copilot CLI', quit: '/exit (each session)' }
const gemini = { name: 'Gemini CLI', quit: '/quit' }
const registry = new Map(Object.entries({
  pi, claude, 'claude-code': claude, codex: { name: 'Codex', quit: '/quit' },
  copilot, 'github-copilot': copilot, 'copilot-cli': copilot, gemini, 'gemini-cli': gemini,
  opencode: { name: 'OpenCode', quit: '/exit' },
}))

export function strategy(t) {
  return registry.get(t?.report?.app || t?.program?.key)
}

// Pi's standard empty editor is a single blank row between full-width rules,
// immediately above its two footer rows. Reject custom/partial views and drafts.
function piReady(t) {
  const fg = t.foreground
  if (checking() || window()?.platform !== 'macos' || t.address.includes('/') ||
      t.program?.shell || t.report?.app !== 'pi' || t.report.state !== t.status ||
      !(t.status === 'idle' || (t.status === 'done' && t.turn > 0 && t.labels?.['herdr.seen'] === String(t.turn))) ||
      !Number.isSafeInteger(t.pid) || !Number.isSafeInteger(fg?.pid) || t.pid <= 1 || fg.pid <= 1 ||
      fg.pid === t.pid || fg.name !== 'node' || fg.argv?.[0] !== 'pi' || !t.created_ms) return false
  const total = terminalRows(t.address, 0, 1)?.total
  if (!(total >= 5)) return false
  const count = Math.min(total, t.rows || 5, 128)
  const frame = terminalRows(t.address, total - count, count)
  if (count < 5 || frame?.total !== total || frame.rows.length !== count || frame.rows.slice(-5).some(r => r.wrapped)) return false
  const lines = frame.rows.map(r => r.cells.map(c => c.text).join('').trimEnd())
  if (lines.some(s => /compacting|running command|(?:esc|escape) to (?:cancel|abort)|working…/i.test(s))) return false
  const [top, input, bottom, path, usage] = lines.slice(-5)
  return /^─{16,}$/.test(top) && top.length === t.cols && !input && bottom === top &&
    /^(~|\/)/.test(path) && /\d+(\.\d+)?%\//.test(usage)
}

export function shutdownPlan(list, safe) {
  const live = list.filter(i => !i.ended)
  const methods = live.map(i => strategy(i.raw))
  const hints = [...new Set(methods.filter(Boolean).map(m => m.name + ': ' + m.quit))]
  const automatic = safe && live.length > 0 && live.every((i, n) => i.pane && methods[n]?.ready?.(i.raw))
  return { automatic, hint: hints.length ? 'For a graceful exit, cancel and quit at an empty prompt. ' + hints.join(' · ') : '' }
}

// Only a verified process exit AND a live return to the original shell count.
// Never interpret a missing report, changed status, or timeout as success.
export async function quitPi(t) {
  if (!piReady(t)) throw Error('Cannot verify an empty Pi editor.')
  const result = await python([appHome() + '/mods/herdr-watchdesk/quit_pi.py', String(t.pid), String(t.foreground.pid)], 12000)
  if (result.code !== 0 || result.stdout.trim() !== 'exited') throw Error('Pi did not confirm exit. Check its terminal.')
}

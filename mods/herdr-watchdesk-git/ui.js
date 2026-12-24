import { div, svg } from 'gpui-kit';
import { h_flex } from 'gpui-base';

export const note = text => div().whitespace_normal().child(text);
export const section = (text, t) => note(text).text_size(12).text_color(t.muted);
export const divider = t => div().flex_none().h(1).bg(t.raised);

const icons = new Map(Object.entries({
  Unified: 'unified', Split: 'split', Expand: 'expand', Back: 'back', Cancel: 'close',
  'Mark reviewed': 'check', Reviewed: 'check', 'File comment': 'chat', 'Save draft': 'save',
  'AI review…': 'review', Accept: 'check', Dismiss: 'close', 'Next undecided': 'next',
  'Open reviewer': 'chat', Diff: 'diff', Preview: 'preview', Commit: 'commit', 'Commit and Push': 'send',
}));

export function button(id, title, fn, t, { kind = 'secondary', enabled = true, selected = false, tip = title, icon = icons.get(title) } = {}) {
  const primary = kind === 'primary', segment = kind === 'segment';
  const ink = selected ? t.accent : primary ? t.solid_foreground : t.foreground;
  return h_flex().id(id).role('button').accessibility_label(tip).tooltip(tip)
    .h(segment ? 28 : 30).min_w(0).max_w_full().truncate().flex_none().items_center().justify_center()
    .px(segment ? 6 : 9).gap(5).rounded(6).border_1().border_color(selected ? t.accent : primary ? t.solid : t.border)
    .bg(selected ? t.selected : primary ? t.solid : t.raised).text_color(ink)
    .when(segment, el => el.text_size(12))
    .when(!enabled, el => el.disabled(true).opacity(0.45))
    .when(enabled, el => el.tab_index(0).cursor_pointer().shadow_sm()
      .focus(s => s.border_color(t.accent)).active(s => s.opacity(0.7))
      .hover(s => primary || selected ? s.opacity(0.85) : s.bg(t.hover).border_color(t.muted))
      .on_key_down((event, cx) => {
        if (!['enter', 'space'].includes(event.key) || event.modifiers?.platform || event.modifiers?.control || event.modifiers?.alt) return;
        cx.stop_propagation();
        if (!event.is_held) fn(cx, event);
      }).on_click((event, cx) => fn(cx, event)))
    .when(Boolean(icon), el => el.child(svg(`mods/herdr-watchdesk-git/icons/${icon}.svg`).size(14).flex_none().text_color(ink)))
    .child(title);
}

export const iconButton = (id, glyph, fn, t, tip) => button(id, glyph, fn, t, { kind: 'ghost', tip })
  .w(24).h(24).px(0).text_size(15);
export const closeButton = (fn, t, tip = 'Close (Esc)') => iconButton('close', '✕', fn, t, tip);

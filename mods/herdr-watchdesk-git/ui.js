import { div } from 'gpui-kit';
import { h_flex } from 'gpui-base';

export const note = text => div().whitespace_normal().child(text);
export const section = (text, t) => note(text).text_size(12).text_color(t.muted);
export const divider = t => div().flex_none().h(1).bg(t.raised);

export function button(id, title, fn, t, { kind = 'secondary', enabled = true, selected = false, tip = title } = {}) {
  const primary = kind === 'primary', segment = kind === 'segment';
  return h_flex().id(id).role('button').accessibility_label(tip).tooltip(tip)
    .h(26).min_w(0).max_w_full().truncate().flex_none().items_center().justify_center().px(segment ? 6 : 8).rounded(5)
    .when(segment, el => el.text_size(12))
    .when(selected || primary || kind === 'secondary', el => el.bg(selected ? t.selected : primary ? t.solid : t.raised))
    .text_color(selected ? t.accent : primary ? t.solid_foreground : segment ? t.muted : t.foreground)
    .when(!enabled, el => el.opacity(0.45))
    .when(enabled, el => el.cursor_pointer().hover(s => primary || selected ? s.opacity(0.82) : s.bg(t.hover))
      .on_click((event, cx) => fn(cx, event))).child(title);
}

export const iconButton = (id, glyph, fn, t, tip) => button(id, glyph, fn, t, { kind: 'ghost', tip })
  .w(24).h(24).px(0).text_size(15);
export const closeButton = (fn, t, tip = 'Close (Esc)') => iconButton('close', '✕', fn, t, tip);

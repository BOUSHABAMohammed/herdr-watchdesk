import { Scrollbar, v_flex } from 'gpui-base';

// Keep the thumb visible even when the theme hides idle scrollbars. The gutter
// keeps pointer clicks on the scrollbar separate from the selectable rows.
export function pickerList(id, height, rows, gap = 2) {
  return v_flex().relative().flex_none().min_w(0)
    .child(v_flex().id(id).max_h(height).overflow_y_scroll().pr(12).gap(gap).children(rows))
    .child(Scrollbar.vertical(id).mode('always').absolute().inset_0());
}

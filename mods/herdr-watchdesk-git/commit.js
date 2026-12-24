import { div } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { appHome } from 'herdr';
import { exec, location, visible } from './context.js';

const button = (name, click, t, enabled = true) => div().id(name).px(7).py(6).rounded(5).bg(t.raised)
  .when(!enabled, el => el.opacity(0.45)).when(enabled, el => el.cursor_pointer().hover(s => s.bg(t.hover))
    .on_click((_, cx) => click(cx))).child(name);

export function writable(data) {
  return data && data.repo.on == null && !data.repo.checkpoint && !data.branch.startsWith('Detached · ')
    && !data.files.some(f => f.group === 'Conflicts');
}

async function helper(action, scope, files, message, target) {
  const arg = JSON.stringify([action, scope, files, message, target]);
  if (arg.length > 60000) throw new Error('Selection too large. Choose fewer files.');
  const result = await exec('python3', ['-I', '-B', `${appHome()}/mods/herdr-watchdesk-git/commit.py`, arg],
    { cwd: scope.cwd, on: null, timeout: action === 'push' ? 120000 : 60000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || 'Check Git before retrying.');
  return JSON.parse(result.stdout);
}

export class Commit {
  constructor(view, data) {
    this.view = view;
    this.scope = { cwd: data.repo.cwd, branch: data.branch, head: data.head };
    this.selected = new Map();
    this.input = InputState.new({ placeholder: 'Commit message' });
    this.input.on('change', (_, cx) => { this.confirm = null; cx.notify(); });
  }

  active() {
    return visible() && this.view.commit === this && writable(this.view.data) &&
      this.view.key === JSON.stringify(location()) && this.view.data.head === this.scope.head;
  }

  toggle(file, cx) {
    if (!this.active() || this.busy) return;
    this.confirm = this.notice = null;
    if (this.selected.delete(file.path)) { cx.notify(); return; }
    const paths = file.code === 'R' ? [file.from, file.path] : [file.path];
    this.busy = file.path;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const token = await helper('select', this.scope, paths);
        if (this.active()) this.selected.set(file.path, { paths, token });
      } catch (e) { this.notice = String(e); }
      finally { this.busy = null; cx.notify(); }
    });
  }

  submit(push, cx) {
    const files = [...this.selected.values()], message = this.input.value().trim();
    if (!this.active() || this.busy || !files.length || !message) return;
    const target = push && this.confirm?.message === message ? this.confirm.target : null;
    this.confirm = this.notice = null;
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      let head;
      try {
        if (push && !target) {
          this.confirm = { message, target: await helper('destination', this.scope, []) };
          return;
        }
        if (!this.active()) return;
        head = await helper('commit', this.scope, files, message, target);
        this.selected.clear();
        if (this.input.value().trim() === message) this.input.set_value('');
        this.scope.head = head;
        this.notice = `Committed ${head.slice(0, 8)}`;
        if (target) {
          await helper('push', this.scope, [], '', target);
          this.notice += ` · Pushed to ${target.remote}`;
        }
      } catch (e) {
        this.notice = (head ? this.notice + ' · Push not confirmed. ' : '') + String(e);
      } finally {
        this.busy = null;
        if (this.view.commit === this) { this.view.request = null; this.view.sync(cx, true); }
        cx.notify();
      }
    });
  }

  checkbox(file, t) {
    return div().id('check:' + file.path).w(18).text_size(16).cursor_pointer()
      .tooltip('Include the whole working file, including staged and unstaged edits')
      .on_click((_, cx) => { cx.stop_propagation(); this.toggle(file, cx); })
      .child(this.busy === file.path ? '…' : this.selected.has(file.path) ? '☑' : '☐');
  }

  render(t) {
    const n = this.selected.size, target = this.confirm?.target;
    const can = Boolean(!this.busy && n && this.input.value().trim());
    return v_flex().gap(6).px(5).flex_none()
      .when(Boolean(this.notice), el => el.child(div().id('git-result').max_h(84).overflow_y_scrollbar().whitespace_normal().child(this.notice)))
      .when(Boolean(n), el => el.child(div().text_color(t.muted).child(`${n} whole ${n === 1 ? 'file' : 'files'} · ${this.scope.branch}`)))
      .child(Input.new(this.input).w_full().h(32).px(8).rounded(6).bg(t.raised))
      .when(Boolean(target), el => el.child(div().whitespace_normal().child(`Push this commit and any earlier unpushed commits to ${target.remote}/${target.ref.slice(11)}?`)))
      .child(h_flex().gap(5).flex_wrap()
        .child(button(target ? 'Cancel' : 'Commit', cx => {
          if (target) { this.confirm = null; cx.notify(); } else this.submit(false, cx);
        }, t, Boolean(target || can)))
        .child(button(target ? 'Confirm commit & push' : 'Commit and Push', cx => this.submit(true, cx), t, can)));
  }
}

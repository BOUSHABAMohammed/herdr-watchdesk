import { div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { run, shared, setShared } from 'herdr';
import { exec, selectionKey } from './context.js';
import { bucket } from './comments.js';
import { replyKey } from './replies.js';
import { reviewKey } from './independent.js';
import { branchKey, snapshot } from './git.js';

const keyFor = ({ repo, branch }) => 'watchdesk.git.checkpoint.v1:' + JSON.stringify([repo.space, repo.cwd, branchKey(branch)]);
const compare = (data, point) => ({ ...data.repo, checkpoint: point });

export const savedPoint = scope => shared(keyFor(scope));

export async function savePoint(scope, active) {
  const key = keyFor(scope);
  if (shared(key)) throw new Error('A checkpoint is already saved.');
  const branch = branchKey(scope.branch);
  const id = await exec.checkpoint(scope.repo, 'save', branch);
  const point = { id, branch, at: Date.now(), active };
  try {
    if (shared(key)) throw new Error('A checkpoint was saved in another view.');
    setShared(key, point);
  } catch (e) {
    await exec.checkpoint(scope.repo, 'clear', branch, id);
    throw e;
  }
}

export class Checkpoints {
  reset() {
    this.prompt = this.error = this.point = this.key = null;
  }

  async resolve(data, valid) {
    if (!data || data.repo.on != null) { this.reset(); return data; }
    const key = keyFor(data);
    if (key !== this.key) this.reset();
    this.key = key;
    const point = this.point = shared(key);
    if (!point?.active) return data;
    try {
      const result = await snapshot(exec, compare(data, point));
      if (valid()) this.error = null;
      return result;
    } catch (error) {
      // Do not silently show a full worktree or a reassuring 'no changes' on failure.
      if (valid()) this.error = String(error);
      return { ...data, repo: compare(data, point), head: `checkpoint:${point.id}`, files: [], summary: null };
    }
  }

  change(view, action, cx) {
    const data = view.data;
    if (!data || this.busy || keyFor(data) !== this.key) return;
    const point = this.point, key = this.key;
    const scope = { repo: data.repo, branch: data.branch };
    this.prompt = null;
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (shared(key)?.id !== point?.id) throw new Error('Checkpoint changed. Refresh Git.');
        if (action === 'save' && !point) {
          await savePoint(scope, true);
        } else if (action === 'clear' && point) {
          const since = { branch: point.branch, repo: compare(scope, point) };
          const job = shared(reviewKey(since));
          if (job?.attempt || job?.verification) throw new Error('Check fix delivery and end verification in Since review before clearing.');
          const state = shared(bucket({ ...scope, repo: compare(scope, point) }));
          if (state?.drafts?.length || state?.attempt) throw new Error('Resolve Since review drafts before clearing.');
          const replies = replyKey({ ...scope, repo: compare(scope, point) });
          if (shared(replies)?.length) throw new Error('Remove local Since review conversations before clearing.');
          await exec.checkpoint(scope.repo, 'clear', point.branch, point.id);
          if (shared(key)?.id === point.id) setShared(key, null);
        } else if (action === 'toggle' && point) {
          setShared(key, { ...point, active: !point.active });
        } else return;
        if (this.key !== key) return;
        const selected = shared(selectionKey);
        if (selected?.repo?.space === scope.repo.space && selected.repo.cwd === scope.repo.cwd) {
          setShared(selectionKey, null);
          run('layout.select', { stack: 'review-stack', child: 'main' });
        }
        this.error = null;
        view.data = view.request = null;
        view.folded.clear();
        view.sync(cx, true);
      } catch (error) { if (this.key === key) this.error = String(error); }
      finally { this.busy = false; cx.notify(); }
    });
  }

  render(view, t) {
    const point = this.point;
    const button = (id, title, fn, on = false) => div().id('checkpoint-' + id).px(8).py(5).rounded(5)
      .cursor_pointer().bg(on ? t.solid : t.raised).text_color(on ? t.solid_foreground : t.foreground).hover(s => s.opacity(0.85))
      .on_click((_, cx) => fn(cx)).child(title);
    const box = v_flex().gap(6).px(8).text_size(12);
    if (this.busy) return box.child('Updating checkpoint…');
    if (this.prompt) {
      const action = this.prompt;
      return box.child(div().whitespace_normal().child(action === 'save'
        ? 'Save current file contents, including untracked files, in the local app cache? This may include secrets.'
        : 'Delete this checkpoint from the local app cache? This cannot be undone.'))
        .child(h_flex().gap(6).child(button('cancel', 'Cancel', cx => { this.prompt = null; cx.notify(); }))
          .child(button('confirm', action === 'save' ? 'Save checkpoint' : 'Delete checkpoint', cx => this.change(view, action, cx), true)));
    }
    const ask = action => cx => { this.prompt = action; cx.notify(); };
    if (!point) box.child(h_flex().child(button('save', 'Save checkpoint…', ask('save'))));
    else {
      const toggle = cx => this.change(view, 'toggle', cx);
      box.child(h_flex().gap(5).flex_wrap()
        .child(button('all', 'All changes', cx => { if (point.active) toggle(cx); }, !point.active))
        .child(button('since', 'Since review', cx => { if (!point.active) toggle(cx); }, point.active))
        .child(button('clear', 'Clear…', ask('clear'))));
      const stamp = new Date(point.at);
      box.child(div().text_color(t.muted).child(`Checkpoint · ${stamp.toLocaleString()}`));
    }
    if (this.error) box.child(div().text_color(t.muted).whitespace_normal().child(this.error));
    return box;
  }
}

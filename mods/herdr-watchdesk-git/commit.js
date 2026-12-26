import { div } from 'gpui-kit';
import { h_flex, v_flex, Input, InputState } from 'gpui-base';
import { appHome, setShared, shared } from 'herdr';
import { exec, label, location, visible } from './context.js';
import { button as control } from './ui.js';
import { pickerList } from './picker-list.js';

const button = (name, click, t, enabled = true) => control(name, name, click, t, { enabled });

export function writable(data) {
  return data && data.repo.on == null && !data.repo.checkpoint && !data.branch.startsWith('Detached · ')
    && !data.files.some(f => f.group === 'Conflicts');
}

async function helper(action, scope, files, message, target) {
  const arg = JSON.stringify([action, scope, files, message, target]);
  if (arg.length > 60000) throw new Error('Selection too large. Choose fewer files.');
  let beforeWrite = false;
  try {
    const result = await exec('python3', ['-I', '-B', `${appHome()}/mods/herdr-watchdesk-git/commit.py`, arg],
      { cwd: scope.cwd, on: null, timeout: action === 'commit' ? 180000 : action === 'push' || action === 'selectMany' ? 120000 : 60000 });
    if (result.code !== 0) {
      beforeWrite = result.stdout?.trim() === 'watchdesk:before-write';
      throw new Error(result.stderr.trim() || 'No response from Git.');
    }
    const value = JSON.parse(result.stdout);
    if (action === 'commit') {
      const head = target ? value?.head : value;
      if (typeof head !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || head === scope.head ||
          (target && typeof value?.verified !== 'boolean')) throw new Error('Missing commit receipt.');
    }
    if (action === 'push' && value !== 'Pushed') throw new Error('Missing push receipt.');
    return value;
  } catch (error) {
    if (action === 'commit' && !beforeWrite) throw new UnconfirmedCommit(error?.message || String(error));
    throw error;
  }
}

class UnconfirmedCommit extends Error {}

// One checkbox per whole working path, even with staged + unstaged versions.
export function commitFiles(files) {
  const unique = new Map();
  for (const file of files) {
    if (!unique.has(file.path) || file.code === 'R') unique.set(file.path, file);
  }
  return [...unique.values()];
}

const pathsFor = file => file.code === 'R' ? [file.from, file.path] : [file.path];

export class Commit {
  constructor(view, data) {
    this.view = view;
    this.scope = { cwd: data.repo.cwd, branch: data.branch, head: data.head };
    this.holdKey = `watchdesk.git.push-hold:${this.scope.cwd}`;
    this.selected = new Map();
    this.input = InputState.new({ placeholder: 'Commit message' });
    this.input.on('change', (_, cx) => { this.confirm = null; cx.notify(); });
  }

  // A later push from the same checkout may include this unverified ancestor.
  // Do not clear it merely because HEAD changed or the panel was reloaded.
  get pushHold() {
    const head = this.unsavedHold || shared(this.holdKey);
    return head && `Committed ${head.slice(0, 8)} locally. Not pushed: Git could not confirm the selected contents and modes. Review git show ${head} before pushing.`;
  }

  acknowledgeHold(held, cx) {
    if (this.busy || this.pushHold !== held) return;
    try {
      if (!this.unsavedHold) setShared(this.holdKey, null);
      this.unsavedHold = null;
    } catch { this.notice = 'Could not save acknowledgment. Check local storage.'; }
    cx.notify();
  }

  active() {
    return visible() && this.view.commit === this && writable(this.view.data) &&
      this.view.key === JSON.stringify(location()) && this.view.data.head === this.scope.head;
  }

  bulk(id, files, t) {
    const count = files.reduce((n, f) => n + Number(this.selected.has(f.path)), 0);
    const all = count === files.length;
    const where = id ? `directly in ${label(id)}` : 'in the whole worktree';
    const pending = Boolean(this.busy?.total && this.busy.id === id);
    const hint = pending ? `Cancel selection ${where}. Keep previously selected files.`
      : `${all ? 'Deselect' : 'Select'} all ${files.length} changed files ${where} for commit, including hidden and untracked files. ${count} selected.`;
    return div().id('bulk:' + id).role('button').accessibility_label(hint).tooltip(hint)
      .w(18).flex_none().text_size(16).text_color(count ? t.accent : t.foreground)
      .when(!this.busy || pending, el => el.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_, cx) => { cx.stop_propagation(); this.toggleMany(files, cx, id); })
      .child(pending ? '…' : all ? '☑' : count ? '◩' : '☐');
  }

  clear(cx) {
    if (!this.active() || (this.busy && !this.busy.total)) return;
    this.busy = null;
    this.confirm = this.notice = null;
    this.selected.clear();
    cx.notify();
  }

  toggleMany(files, cx, id = '') {
    if (!this.active() || !files.length) return;
    if (this.busy) {
      if (this.busy.total && this.busy.id === id) {
        this.busy = null;
        cx.notify();
      }
      return;
    }
    this.confirm = this.notice = null;
    const missing = files.filter(f => !this.selected.has(f.path));
    if (!missing.length) {
      for (const file of files) this.selected.delete(file.path);
      cx.notify();
      return;
    }
    const batch = this.busy = { id, done: 0, total: missing.length, waiting: Boolean(this.pendingRead) };
    const scope = { ...this.scope }, snapshot = this.view.data;
    const active = () => this.active() && this.scope.head === scope.head && this.busy === batch && this.view.data === snapshot;
    cx.notify();
    cx.spawn(async cx => {
      const additions = new Map(), skipped = [];
      try {
        // A cancelled read may still be running. Don't stack up helper processes.
        if (this.pendingRead) {
          await this.pendingRead.catch(() => {});
          if (!active()) return;
          batch.waiting = false;
          cx.notify();
        }
        // Bound argv and helper runtime. Publish only once, after all chunks succeed.
        while (batch.done < batch.total) {
          if (!active()) return;
          let chunk = missing.slice(batch.done, batch.done + 300);
          while (chunk.length > 1 && JSON.stringify(chunk.map(pathsFor)).length > 48000) {
            chunk = chunk.slice(0, Math.ceil(chunk.length / 2));
          }
          const paths = chunk.map(pathsFor);
          const read = this.pendingRead = helper('selectMany', scope, paths);
          const results = await read.finally(() => { if (this.pendingRead === read) this.pendingRead = null; });
          if (!active()) return;
          if (!Array.isArray(results) || results.length !== chunk.length) throw new Error('Incomplete selection. Try again.');
          for (const [i, result] of results.entries()) {
            const path = chunk[i].path;
            if (result.error) skipped.push(`${label(path)}: ${result.error}`);
            else if (/^[a-f0-9]{64}$/.test(result.token)) additions.set(path, { paths: paths[i], token: result.token });
            else throw new Error('Incomplete selection. Try again.');
          }
          batch.done += chunk.length;
          if (batch.done < batch.total) cx.notify();
        }
        if (!active()) return;
        const next = new Map([...this.selected, ...additions]);
        if (JSON.stringify(['commit', scope, [...next.values()], '', null]).length > 60000) {
          throw new Error('Too many paths for one commit. Select smaller folders instead.');
        }
        this.selected = next;
        if (skipped.length) this.notice = `${skipped.length} skipped · ${skipped.join('\n')}`;
      } catch (e) { if (active()) this.notice = String(e); }
      finally {
        if (this.busy === batch) {
          if (this.active() && this.view.data !== snapshot) this.notice = 'Git refreshed during selection. Check the files and try again.';
          this.busy = null;
          cx.notify();
        }
      }
    });
  }

  toggle(file, cx) {
    if (!this.active() || this.busy) return;
    this.confirm = this.notice = null;
    if (this.selected.delete(file.path)) { cx.notify(); return; }
    const paths = pathsFor(file);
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
    if (!this.active() || this.busy || this.uncertain || !files.length || !message || (push && (this.pushHold || !this.view.data.upstream))) return;
    const target = push && this.confirm?.message === message ? this.confirm.target : null;
    this.confirm = this.notice = null;
    this.busy = true;
    cx.notify();
    cx.spawn(async cx => {
      let head;
      try {
        if (push && !target) {
          const destination = await helper('destination', this.scope, []);
          if (this.active() && this.input.value().trim() === message) this.confirm = { message, target: destination };
          return;
        }
        if (!this.active()) return;
        const receipt = await helper('commit', this.scope, files, message, target);
        head = target ? receipt.head : receipt;
        this.selected.clear();
        if (this.input.value().trim() === message) this.input.set_value('');
        this.scope.head = head;
        if (target && receipt.verified !== true) {
          try { setShared(this.holdKey, head); }
          catch {
            this.unsavedHold = head;
            this.notice = 'Could not persist the push warning. Review the commit before reloading.';
          }
          return;
        }
        this.notice = `Committed ${head.slice(0, 8)}`;
        if (target && this.pushHold) {
          this.notice += ' · Push held. Review the earlier commit first.';
          return;
        }
        if (target) {
          await helper('push', this.scope, [], '', target);
          this.notice += ` · Pushed to ${target.remote}`;
        }
      } catch (e) {
        if (e instanceof UnconfirmedCommit) {
          this.selected.clear();
          this.uncertain = `Commit outcome unknown. Wait for hooks, then check git log -1 and git status before retrying. No push attempted. ${e.message}`;
        } else this.notice = (head ? this.notice + ' · Push not confirmed. Check the remote before retrying. ' : '') + String(e);
      } finally {
        this.busy = null;
        if (this.view.commit === this) { this.view.request = null; this.view.sync(cx, true); }
        cx.notify();
      }
    });
  }

  checkbox(file, t) {
    return div().id('check:' + file.path).w(18).text_size(16).when(!this.busy, el => el.cursor_pointer())
      .tooltip('Include the whole working file, including staged and unstaged edits')
      .on_click((_, cx) => { cx.stop_propagation(); this.toggle(file, cx); })
      .child(this.busy === file.path ? '…' : this.selected.has(file.path) ? '☑' : '☐');
  }

  render(t, hidden = 0) {
    const n = this.selected.size, target = this.confirm?.target, held = this.pushHold;
    const can = Boolean(!this.busy && !this.uncertain && n && this.input.value().trim());
    const upstream = this.view.data.upstream;
    return v_flex().gap(6).px(8).flex_none()
      .when(Boolean(this.uncertain), el => el.child(pickerList('commit-unknown', 92, [div().flex_none().whitespace_normal().child(this.uncertain)]))
        .child(button('I checked Git', cx => { this.uncertain = null; cx.notify(); }, t, !this.busy)))
      .when(Boolean(held), el => el.child(pickerList('git-held', 92, [div().flex_none().whitespace_normal().child(held)]))
        .child(button('I reviewed the commit', cx => this.acknowledgeHold(held, cx), t, !this.busy)))
      .when(Boolean(this.notice), el => el.child(pickerList('git-result', 84, [div().flex_none().whitespace_normal().child(this.notice)])))
      .when(Boolean(this.busy?.total), el => el.child(this.busy.waiting ? 'Waiting for previous check…' : `Checking files… ${this.busy.done}/${this.busy.total}`))
      .when(Boolean(n || this.busy?.total), el => el.child(h_flex().items_center().gap(4)
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).tooltip(this.scope.branch)
          .child(`${n} selected${hidden ? ` · ${hidden} not shown` : ''} · ${this.scope.branch}`))
        .child(control('clear-commit-selection', 'Clear', cx => this.clear(cx), t, { enabled: !this.busy || Boolean(this.busy.total), tip: 'Clear commit selection and cancel pending selection' }))))
      .child(Input.new(this.input).w_full().h(32).px(8).rounded(6).bg(t.raised))
      .when(Boolean(n && !upstream && !this.uncertain), el => el.child(div().whitespace_normal().text_size(12).text_color(t.muted)
        .child('No upstream. Commit locally, then set a tracking branch in Git to enable push.')))
      .when(Boolean(target), el => el.child(div().whitespace_normal().child(`Push ${this.scope.branch} and earlier unpushed commits to ${target.remote}/${target.ref.slice(11)}?${target.separatePushUrl ? ' Push URL differs from fetch. Check the remote in Git first.' : ''}`)))
      .child(h_flex().gap(5).flex_wrap()
        .child(control(target ? 'Cancel' : 'Commit', target ? 'Cancel' : n ? `Commit ${n} ${n === 1 ? 'file' : 'files'}` : 'Commit', cx => {
          if (target) { this.confirm = null; cx.notify(); } else this.submit(false, cx);
        }, t, { enabled: Boolean(target || can), kind: target ? 'secondary' : 'primary', icon: target ? 'close' : 'commit' }))
        .child(div().flex_1()).child(button(target ? 'Confirm commit & push' : 'Commit and Push', cx => this.submit(true, cx), t, Boolean(can && upstream && !held))));
  }
}

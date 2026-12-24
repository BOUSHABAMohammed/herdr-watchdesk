import { div } from 'gpui-kit';
import { Input, InputState, Textarea, TextareaState, h_flex, v_flex } from 'gpui-base';
import { appHome, closeOverlay, openOverlay, props, setShared, shared } from 'herdr';
import { exec } from './context.js';
import { libraryKey, preferenceKey, profile, runtimes, standard, updateLibrary } from './presets.js';

export const reviewerFor = data => shared(preferenceKey(data)) ?? standard;
export const settings = data => openOverlay({ mod: 'herdr-watchdesk-git', kind: 'dialog', modal: true,
  width: 610, height: 0.90, props: { reviewerSettings: preferenceKey(data) } });
const row = () => h_flex().items_center().gap(5).flex_wrap();
const note = text => div().whitespace_normal().child(text);
const chip = (id, title, fn, t, on = false) => div().id(id).rounded(5).px(8).py(5).cursor_pointer()
  .bg(on ? t.solid : t.raised).text_color(on ? t.solid_foreground : t.foreground)
  .hover(s => s.opacity(0.8)).on_click((_, cx) => fn(cx)).child(title);

export class ReviewerSettings {
  init(cx) {
    this.key = props().reviewerSettings;
    this.original = shared(this.key);
    this.library = shared(libraryKey) ?? [];
    this.customID = InputState.new({ placeholder: 'Exact model ID, e.g. claude-sonnet-4-6' });
    this.customID.on('change', (_, cx) => this.change(cx));
    this.search = InputState.new({ placeholder: 'Search models…' });
    this.search.on('change', (_, cx) => { this.limit = 40; cx.notify(); });
    this.limit = 40;
    this.load(this.original ?? standard, cx);
  }

  load(p, cx) {
    const runtime = p.runtime ?? 'pi';
    if (runtime !== this.runtime) this.refresh(cx, runtime);
    this.custom = runtime === 'claude' && p.custom === true;
    this.customID.set_value(this.custom ? p.model.slice('anthropic/'.length) : '');
    this.model = p.model;
    this.effort = p.effort;
    this.name = InputState.new({ placeholder: 'Preset name', value: p.name });
    this.instructions = TextareaState.new({ rows: 3, value: p.instructions, placeholder: 'Optional focus, e.g. check cancellation and data loss' });
    for (const field of [this.name, this.instructions]) field.on('change', (_, cx) => this.change(cx));
    this.search.set_value('');
    this.change(cx);
  }

  change(cx) { this.confirm = this.error = this.notice = null; cx.notify(); }

  refresh(cx, runtime = this.runtime) {
    if (this.loading && runtime === this.runtime) return;
    const request = this.request = {};
    this.runtime = runtime;
    this.info = null;
    this.loading = true;
    this.models = [];
    this.change(cx);
    cx.spawn(async cx => {
      try {
        const dir = `${appHome()}/mods/herdr-watchdesk-git`;
        const r = await exec('/usr/bin/python3', ['-I', '-B', `${dir}/review_task.py`, 'models', runtime], { cwd: dir, on: null, timeout: 25000 });
        if (request !== this.request) return;
        if (runtime !== 'pi') {
          if (r.code !== 0) throw new Error();
          const { models, notice } = JSON.parse(r.stdout);
          if (!Array.isArray(models)) throw new Error();
          this.models = models;
          this.info = notice;
          if (!models.length && runtime !== 'claude') this.error = 'No models found. Check the native CLI installation and login.';
          return;
        }
        if (r.code === 20) { this.error = 'Pi launcher not found at ~/.pi/agent/bin/pi.'; return; }
        if (r.code === 21) { this.error = 'Pi did not return a model list. Check that Herdr can run Node.js and Pi 1.11.'; return; }
        if (r.code !== 0) throw new Error();
        const models = JSON.parse(r.stdout);
        if (!Array.isArray(models)) throw new Error();
        this.models = models;
        if (!models.length) this.error = 'Pi returned no models. Check provider logins in Pi. Running agents are not reviewer models.';
      } catch { if (request === this.request) this.error = 'Could not load the model list. Try Reload models.'; }
      finally { if (request === this.request) { this.loading = false; cx.notify(); } }
    });
  }

  apply(action, cx) {
    try {
      const name = this.name.value().trim();
      const existing = this.library.find(row => row.name === name);
      const slug = this.customID.value().trim().replace(/^anthropic\//, '');
      const value = action === 'delete' ? null : profile({ name: !name && action === 'use' ? 'Custom' : name, runtime: this.runtime,
        custom: this.custom, model: this.custom ? 'anthropic/' + slug : this.model,
        effort: this.custom ? 'default' : this.effort, instructions: this.instructions.value() }, this.models);
      if (action === 'use') {
        if (JSON.stringify(shared(this.key)) !== JSON.stringify(this.original)) throw new Error('Reviewer changed. Reopen settings.');
        setShared(this.key, value);
        closeOverlay(props().overlay);
        return;
      }
      const next = updateLibrary(shared(libraryKey) ?? [], name, value, existing);
      if (existing && this.confirm !== action) { this.confirm = action; cx.notify(); return; }
      setShared(libraryKey, next);
      this.library = next;
      this.change(cx);
      this.notice = value ? 'Preset saved. Use reviewer to apply it here.' : 'Removed from library. Active worktree copies are unchanged.';
    } catch (error) { this.error = error.message; this.confirm = null; }
    cx.notify();
  }

  render(t) {
    const q = this.search.value().trim().toLowerCase();
    const matches = this.models.filter(r => r.model.toLowerCase().includes(q));
    const levels = this.models.find(r => r.model === this.model)?.levels ?? [];
    const name = this.name.value().trim(), existing = this.library.find(p => p.name === name);
    const button = (id, title, fn, on) => chip(id, title, fn, t, on);
    const body = v_flex().id('reviewer-options').flex_1().min_h(0).overflow_y_scrollbar().gap(8)
      .child(note('Saved presets · choose one to edit a copy').text_color(t.muted))
      .child(row().children([standard, ...this.library].map((p, i) => button('preset-' + i, p.name, cx => this.load(p, cx)))))
      .child(row().child('Reviewer').children(Object.entries(runtimes).map(([id, name]) => button('runtime-' + id, name, cx => {
        if (id === this.runtime) return;
        this.custom = false; this.customID.set_value('');
        this.search.set_value(''); this.model = ''; this.name.set_value(''); this.limit = 40;
        this.refresh(cx, id);
      }, id === this.runtime))))
      .when(Boolean(this.info), el => el.child(note(this.info).text_color(t.muted)))
      .child(row().child('Model').child(div().flex_1()).child(button('reload', this.loading ? 'Loading…' : 'Reload models', cx => this.refresh(cx))))
      .when(this.runtime === 'claude', el => el.child(row()
        .child(button('custom-model', this.custom ? 'Back to discovered models' : 'Use custom ID…', cx => {
          this.custom = !this.custom; this.change(cx);
        })).when(!this.loading, r => r.child(`${this.models.length} discovered`))))
      .when(this.custom, el => el.child(Input.new(this.customID).w_full().h(30).px(8).rounded(5).bg(t.raised))
        .child(note('Unverified ID · Claude Code controls routing and uses its default effort.')))
      .when(!this.custom, el => el.child(Input.new(this.search).w_full().h(30).px(8).rounded(5).bg(t.raised))
      .child(v_flex().id('pi-models').h(145).flex_none().overflow_y_scrollbar().gap(2)
        .children(matches.slice(0, this.limit).map((r, i) => button('model-' + i, r.model, cx => {
          this.model = r.model;
          if (!r.levels.includes(this.effort)) this.effort = r.levels.includes('high') ? 'high' : r.levels[0];
          this.change(cx);
        }, r.model === this.model)))
        .when(matches.length > this.limit, el => el.child(button('more', 'Show more', cx => { this.limit += 40; cx.notify(); }))))
      .child(note(this.model || 'Choose a model').text_color(t.accent))
      .child(row().child('Effort').children(levels.map(level => button('effort-' + level, level, cx => {
        this.effort = level; this.change(cx);
      }, this.effort === level))))
      .when(!this.loading && Boolean(this.model) && this.models.length > 0 && !levels.includes(this.effort), el => el.child(note('Unavailable model or effort. Choose another.'))))
      .child(note(`Review instructions · ${this.instructions.value().length}/2000`))
      .child(Textarea.new(this.instructions).w_full().flex_none().p(8).rounded(6).border_1().border_color(t.muted).bg(t.raised))
      .child(note('Stored locally in plain text and sent with reviews and follow-ups. Do not include secrets.').text_color(t.muted))
      .child(Input.new(this.name).w_full().h(30).px(8).rounded(5).bg(t.raised))
      .child(row().child(button('save', this.confirm === 'save' ? 'Confirm overwrite' : existing ? 'Update preset…' : 'Save preset', cx => this.apply('save', cx)))
        .when(Boolean(existing), el => el.child(button('delete', this.confirm === 'delete' ? 'Confirm removal' : 'Remove preset…', cx => this.apply('delete', cx)))));
    return v_flex().size_full().p(16).gap(10).bg(t.surface).text_color(t.foreground).text_size(13)
      .child('Independent reviewer · read-only').child(body)
      .when(Boolean(this.error || this.notice), el => el.child(note(this.error || this.notice)))
      .child(row().child(button('close', 'Close', () => closeOverlay(props().overlay))).child(div().flex_1())
        .child(button('use', 'Use reviewer for this worktree', cx => this.apply('use', cx), true)));
  }
}

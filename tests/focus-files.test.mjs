import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { register } from 'node:module'
import test from 'node:test'
import { calls, pane, reset, timer } from './focus-host.mjs'

register('./focus-host.mjs', import.meta.url)
const { default: Files } = await import('../mods/herdr-watchdesk-files/main.js')
const { relativeDocument, visit } = await import('../mods/herdr-watchdesk-files/navigation.js')
const { guardReader, selection, openReader } = await import('../mods/herdr-watchdesk-files/reader.js')
const { lineReference } = await import('../mods/herdr-watchdesk-files/tools.js')
const { isMarkdown, prepareMarkdown } = await import('../mods/herdr-watchdesk-files/markdown.js')
const { default: Strip } = await import('../mods/herdr-watchdesk-tabs/main.js')
const { closeCommand } = await import('../mods/herdr-watchdesk/closing.js')
const { showTasks } = await import('../mods/herdr-watchdesk/reviewStack.js')
const { fileIcon, flatten, TOTAL } = await import('../mods/herdr-watchdesk-files/tree.js')

function find(el, id) {
  if (el.elementId === id) return el
  for (const child of el.childNodes ?? []) {
    const match = find(child, id)
    if (match) return match
  }
}

function setup() {
  const tasks = []
  const cx = { timer, notify() {}, spawn(fn) { tasks.push(fn(this)) } }
  const settle = async () => { while (tasks.length) await tasks.shift() }
  reset({ checking: false, spaces: [{ id: 'space', active: true, folder: '/work', machine: 'remote' }],
    exec: (cmd, args) => cmd === 'git' ? {code: 1} : { code: 0, stdout: args.at(-1) === '/work'
      ? 'f\0README.md\0d\0src\0' : 'f\0main.js\0' },
    readTextFile: async path => path })
  const view = new Files()
  view.init({}, cx)
  const get = id => find(view.render(cx), id)
  return {view, cx, settle, get, list: () => get('files-tree')}
}

test('icons prefer special files, recognize mixed case and never derive an asset path from a filename', () => {
  for (const [name, expected] of Object.entries({ 'package.json': 'package', 'data.json': 'data',
    'README.MD': 'markdown', '.env.local': 'lock', '.gitignore': 'git', 'app.d.ts': 'typescript',
    'test.PY': 'python', 'index.jsx': 'javascript', 'main.css': 'style', 'raw.png': 'picture',
    'cmd.sh': 'shell', 'abc.ini': 'config', 'go.rs': 'code', LICENSE: 'license',
    'constructor': 'file', '__proto__': 'file', 'unknown.ext': 'file' })) {
    assert.equal(fileIcon(name), expected)
    assert.ok(existsSync(new URL(`../mods/herdr-watchdesk-files/icons/${expected}.svg`, import.meta.url)))
  }
})

test('virtual rows are bounded, draw only the requested range and preserve Git marks', async () => {
  const {view, settle, list} = setup()
  await settle()
  view.entries.set('', Array.from({length: TOTAL + 20}, (_, i) => ({name: `file-${i}.js`, dir: false})))
  view.marks['/work/file-4999.js'] = 'M'
  const tree = list(), snapshot = view.rows
  assert.equal(tree.itemCount, TOTAL)
  assert.equal(tree.itemKey(4999), 'file-4999.js')
  const rows = tree.drawRange({start: 4998, end: 5000})
  assert.equal(rows.length, 2)
  assert.equal(rows[1].childNodes.at(-1).text, 'M')
  assert.equal(Object.hasOwn(rows[1], 'click'), false)
  list()
  assert.equal(view.rows, snapshot)
  const entries = new Map(), folders = new Set()
  for (let path = '', i = 0; i < 60; i++) {
    entries.set(path, [{name: 'a', dir: true}])
    path = path ? `${path}/a` : 'a'
    folders.add(path)
  }
  assert.equal(flatten(entries, folders).length, 41)
})

test('folders load on demand, collapse discards descendants, stale clicks cannot open a different project', async () => {
  const {view, cx, settle, get, list} = setup()
  await settle()
  const root = list()
  assert.equal(root.itemCount, 2)
  assert.equal(root.itemKey(0), 'src')
  assert.equal(calls.filter(c => c[1] === 'sh').length, 1)
  root.clickItem('src', cx)
  await settle()
  const expanded = list()
  assert.equal(expanded.itemKey(1), 'src/main.js')
  assert.equal(expanded.drawRange({start: 0, end: 2}).length, 2)
  get('files-collapse').click({}, cx)
  assert.equal(list().itemCount, 2)
  assert.equal(view.entries.size, 1)
  expanded.clickItem('src/main.js', cx)
  assert.equal(view.file, null)
  const latest = list()
  pane.spaces[0].folder = '/other'
  latest.clickItem('README.md', cx)
  assert.equal(view.file, null)
})

test('preview remains bounded, rejects binary, releases state and ignores superseded reloads', async () => {
  const {view, cx, settle, get, list} = setup()
  await settle()
  let finish
  pane.readTextFile = () => new Promise(resolve => { finish = resolve })
  list().clickItem('README.md', cx)
  pane.readTextFile = async () => 'x'.repeat(400001)
  get('files-refresh').click({}, cx)
  finish('obsolete')
  await settle()
  get('reader-source').click({}, cx)
  const code = view.code
  assert.equal(code.readonly, true)
  assert.equal(code.value, 'x'.repeat(400000) + '\n… (file truncated)')
  get('files-back').click({}, cx)
  assert.equal(code.released, true)
  pane.readTextFile = async () => 'bin\0ary'
  list().clickItem('README.md', cx)
  await settle()
  assert.match(view.fileError, /Binary/)
  assert.equal(view.code, null)
})

async function center(t) {
  const fixture = setup()
  const {cx, settle, list} = fixture
  await settle()
  const stack = {id: 'review-stack', type: 'stack', active: 'main', children: [
    {id: 'main'}, {id: 'reader-preview', content: {mod: 'herdr-watchdesk-files', props: {reader: true}}},
  ]}
  pane.layout = {children: [stack]}
  pane.shared = {layout: 'fixture', 'watchdesk.git.selection': 'keep'}
  pane.spaces[0].tabs = [{id: 'task', active: true, name: '1', panes: 1}]
  pane.bindings = [
    {keys: 'cmd-w', action: 'herdr-watchdesk.close-tab', section: 'layout:fixture'},
    {keys: 'cmd-shift-w', action: 'herdr-watchdesk.close-pane', section: 'layout:fixture'},
  ]
  pane.onRun = (name, args) => { if (name === 'layout.select') stack.active = args.child }
  const reads = []
  pane.readTextFile = async (path, opts) => { reads.push([path, opts]); return path }
  const strip = new Strip(), copy = new Files()
  const init = {...cx, spawn() {}, focus_handle: () => ({focus() {}})} // no live command loops
  strip.init({}, init)
  pane.props = {reader: true}
  copy.init({}, init)
  pane.props = {bare: true}
  t.after(() => { copy.close(); selection()?.discard() })
  const open = path => list().clickItem(path, cx)
  return {...fixture, open, stack, reads, reader: copy.reader, draw: () => copy.render(cx), bar: () => strip.render(cx)}
}

test('one Reader reuses the center, keeps the tree, reads remotely only on demand and clears old buffers', async t => {
  const {view, cx, settle, reader, draw, bar, list, open, stack, reads} = await center(t)
  open('README.md')
  assert.equal(stack.active, 'reader-preview')
  assert.equal(view.file, null)
  assert.ok(list())
  draw(); await settle(); draw()
  assert.deepEqual(reads, [['/work/README.md', {on: 'remote'}]])
  assert.equal(reader.code, null)
  find(draw(), 'reader-source').click({}, cx)
  assert.equal(reader.code.readonly, true)
  const first = reader.code
  assert.equal(find(bar(), 'reader-tab').hint, 'README.md')
  assert.equal(find(bar(), 'close-task'), undefined)
  open('src'); await settle(); open('src/main.js')
  assert.equal(first.value, '')
  assert.equal(find(bar(), 'reader-tab').hint, 'src/main.js')
  draw(); await settle()
  assert.ok(first.released)
  assert.equal(reader.code.language, 'js')
  assert.equal(reader.code.value, '/work/src/main.js')
  find(draw(), 'reader-refresh').click({}, cx)
  await settle()
  assert.equal(reads.length, 3)
  assert.deepEqual(pane.shared, {layout: 'fixture', 'watchdesk.git.selection': 'keep'})
  assert.ok(!calls.some(([name]) => ['tab.new', 'pane.split', 'terminal.send_key'].includes(name)))
})

test('navigation reveals the task without losing the Reader; closing it never closes the task', async t => {
  const {cx, open, stack, draw, bar, reads, settle} = await center(t)
  for (const command of ['close-tab', 'close-pane', 'escape', 'button', 'tab']) {
    open('README.md'); draw(); await settle()
    const doc = selection(), count = reads.length
    showTasks()
    assert.equal(stack.active, 'main')
    assert.equal(selection(), doc)
    find(bar(), 'reader-tab').click({}, cx)
    assert.equal(stack.active, 'reader-preview')
    const tree = draw()
    assert.equal(reads.length, count)
    if (command === 'escape') tree.keydown({key: 'escape'}, {stop_propagation() {}})
    else if (command === 'button') find(tree, 'reader-close').click({}, cx)
    else if (command === 'tab') find(bar(), 'reader-tab-close').click({}, {...cx, stop_propagation() {}})
    else closeCommand(command, () => assert.fail('must not load terminal close state'))
    assert.equal(selection(), undefined)
    assert.equal(stack.active, 'main')
    assert.equal(pane.shared['watchdesk.git.selection'], 'keep')
  }
  assert.ok(!calls.some(([name]) => ['tab.close', 'pane.close', 'space.close'].includes(name)))
})

test('a late read cannot replace a new file or resurrect a dismissed document', async t => {
  const {open, draw, settle, reader} = await center(t)
  const pending = []
  pane.readTextFile = () => new Promise(resolve => pending.push(resolve))
  open('README.md'); draw()
  open('src'); await new Promise(resolve => setImmediate(resolve))
  open('src/main.js'); draw()
  pending[1]('latest'); pending[0]('stale'); await settle()
  assert.equal(reader.code.value, 'latest')
  open('README.md'); draw(); selection().close()
  pending[2]('closed'); await settle()
  assert.equal(reader.code, null)
  assert.equal(selection(), undefined)
})

test('task changes never steal focus back, removed tasks and unsafe bindings retire the Reader', async t => {
  const {open, stack, view, settle, draw} = await center(t)
  open('README.md'); draw(); await settle()
  const task = pane.spaces[0].tabs[0]
  task.active = false
  guardReader()
  assert.equal(stack.active, 'main')
  selection().show()
  assert.equal(stack.active, 'main')
  task.active = true
  guardReader()
  assert.equal(stack.active, 'main')
  selection().show()
  pane.bindings.pop()
  guardReader()
  assert.equal(selection(), undefined)
  assert.equal(stack.active, 'main')
  open('README.md'); await settle()
  assert.equal(view.file, 'README.md')
  assert.equal(view.code, null)
  find(view.render({}), 'reader-source').click({}, {notify() {}})
  assert.equal(view.code.readonly, true)
})

test('relative links resolve from the current file and reject unsafe or unsupported destinations', () => {
  const resolve = url => relativeDocument('docs/Intro.md', url)
  assert.equal(resolve('./Next%20steps.MD#install'), 'docs/Next steps.MD')
  assert.equal(resolve('../readme.markdown'), 'readme.markdown')
  assert.equal(resolve('概览.md'), 'docs/概览.md')
  for (const url of ['#topic', 'Intro.md', 'a.js', '/tmp/a.md', '//example.org/a.md', '../..%2Fx.md',
    '%2e%2e/../a.md', '../.git/x.md', 'http://test/a.md', 'file:///x.md', 'A%3Ax.md', 'bad%00.md',
    'x%5cy.md', 'a.md?raw', '%FF.md', 'sub/'.repeat(40) + 'x.md']) assert.equal(resolve(url), null, url)
})

test('history bounds paths, drops forward branches, and never stores document bodies', () => {
  let history
  for (let n = 0; n < 25; n++) history = visit(history, `${n}.md`)
  assert.equal(history.entries.length, 20)
  assert.deepEqual(history.entries[0], {path: '5.md', linked: false})
  assert.equal(visit(history, '24.md'), history)
  const branch = visit({...history, index: 1}, 'other.md', true)
  assert.deepEqual(branch.entries.map(x => x.path), ['5.md', '6.md', 'other.md'])
  assert.equal(branch.index, 2)
})

test('relative navigation uses the owning machine, rechecks on revisit, and ignores stale controls', async t => {
  const {open, reader, draw, settle, reads, cx, view} = await center(t)
  open('README.md'); draw(); await settle()
  const checks = []
  pane.exec = async (...args) => { checks.push(args); return {code: checks.length === 1 ? 0 : 1} }
  const link = find(draw(), `markdown-${reader.markdown.id}`)
  link.follow('docs/Next%20steps.md#intro', cx); draw(); await settle()
  assert.equal(selection().path, 'docs/Next steps.md')
  assert.deepEqual(checks[0][1].slice(-3), ['/work', 'docs', 'Next steps.md'])
  assert.deepEqual(checks[0][2], {on: 'remote'})
  assert.deepEqual(reads.at(-1), ['/work/docs/Next steps.md', {on: 'remote'}])
  link.follow('old.md', cx)
  assert.equal(selection().path, 'docs/Next steps.md')
  find(draw(), 'reader-back').click({}, cx); draw(); await settle()
  assert.equal(selection().path, 'README.md')
  assert.equal(reads.length, 3)
  find(draw(), 'reader-forward').click({}, cx); draw(); await settle()
  assert.match(reader.fileError, /unavailable/)
  assert.equal(reads.length, 3)
  assert.equal(checks.length, 2)
  openReader({...view.context, cwd: '/different'}, 'new.md')
  assert.equal(selection().history.entries.length, 1)
  selection().close(); open('README.md')
  assert.equal(selection().history.entries.length, 1)
})

test('dismissing a pending link check cancels the subsequent file read', async t => {
  const {open, draw, reads, settle} = await center(t)
  open('README.md'); draw(); await settle()
  let finish
  pane.exec = () => new Promise(resolve => { finish = resolve })
  selection().follow('other.md'); draw()
  selection().close(); finish({code: 0}); await settle()
  assert.equal(reads.length, 1)
  assert.equal(selection(), undefined)
})

test('Markdown defaults to selectable native text, blocks HTML and opens only explicit web links', async t => {
  const {open, reader, draw, settle} = await center(t)
  pane.readTextFile = async () => '# Hello\n<img src="file:///private">\n![a](https://example.org/img)\n![b][ref]'
  open('README.md'); draw(); await settle()
  const md = find(draw(), `markdown-${reader.markdown.id}`)
  assert.equal(md.canSelect, true)
  assert.equal(md.htmlEnabled, false)
  assert.ok(!reader.markdown.preview.includes('!['))
  const opened = [], context = {open_url: url => opened.push(url)}
  for (const url of ['file:///tmp/x', 'javascript:alert(1)', 'guide.md', '#topic', 'https://example.org']) md.follow(url, context)
  assert.deepEqual(opened, ['https://example.org'])
})

test('switching modes uses the original read; reload keeps Source and invalidates old controls', async t => {
  const {open, reader, cx, draw, settle} = await center(t)
  let count = 0
  pane.readTextFile = async () => `![image](img.png) ${++count}`
  open('README.md'); draw(); await settle()
  const toggle = find(draw(), 'reader-source')
  toggle.click({}, cx)
  const code = reader.code
  assert.equal(code.language, 'markdown')
  assert.equal(code.value, '![image](img.png) 1')
  find(draw(), 'reader-preview').click({}, cx)
  assert.equal(reader.markdown.source, false)
  find(draw(), 'reader-source').click({}, cx)
  assert.equal(reader.code, code)
  assert.equal(count, 1)
  find(draw(), 'reader-refresh').click({}, cx); await settle()
  toggle.click({}, cx)
  assert.equal(reader.markdown.source, true)
  assert.equal(reader.code.value, '![image](img.png) 2')
  assert.ok(code.released)
  selection().close()
  assert.equal(reader.markdown, null)
})

test('Reader keeps close and mode controls accessible when resized, without rereading or notifying on every pixel', async t => {
  const {open, draw, settle, reads, cx} = await center(t)
  open('README.md'); draw(); await settle()
  pane.zoom = 2
  let updates = 0
  const resize = width => draw().resize({width}, {notify: () => updates++})
  resize(1100)
  assert.equal(find(draw(), 'reader-actions'), undefined)
  resize(840); resize(810)
  assert.equal(updates, 1)
  const actions = find(draw(), 'reader-actions')
  for (const id of ['reader-source', 'reader-preview', 'reader-copy', 'reader-refresh']) assert.ok(find(actions, id))
  assert.equal(find(actions, 'reader-close'), undefined)
  resize(460)
  assert.equal(find(draw(), 'reader-preview'), undefined)
  find(draw(), 'reader-source').click({}, cx)
  assert.ok(find(draw(), 'reader-preview'))
  resize(1100)
  assert.equal(updates, 3)
  assert.equal(find(draw(), 'reader-actions'), undefined)
  assert.equal(reads.length, 1)
  find(draw(), 'reader-close').click({}, cx)
  assert.equal(selection(), undefined)
})

test('contents respects fences and duplicate slugs, opens sections and returns to top without a read', async t => {
  const {open, reader, draw, settle, cx} = await center(t)
  let reads = 0
  pane.readTextFile = async () => {
    reads++
    return '# Intro\n## Café!\n```js\n# hidden\n```\n### Café! ###\nEnd'
  }
  open('README.md'); draw(); await settle()
  const md = reader.markdown
  assert.deepEqual(md.headings.map(h => h.slug), ['intro', 'café', 'café-1'])
  find(draw(), 'reader-contents').click({}, cx)
  const list = find(draw(), 'reader-contents-list')
  assert.equal(list.drawRange({start: 1, end: 3}).length, 2)
  list.clickItem('1', cx)
  assert.ok(md.section.startsWith('## Café!'))
  assert.equal(reader.panel, null)
  find(draw(), `markdown-${md.id}-2`).follow('#caf%C3%A9-1', cx)
  assert.equal(md.section, '### Café! ###\nEnd')
  find(draw(), 'reader-top').click({}, cx)
  assert.equal(md.section, null)
  assert.equal(reads, 1)
  assert.equal(selection().history.entries.length, 1)
})

test('linked headings survive history and missing fragments fall back to the top', async t => {
  const {open, reader, draw, settle, cx} = await center(t)
  pane.readTextFile = async () => '# Title\n## Install\nsteps'
  open('README.md'); draw(); await settle()
  const follow = url => find(draw(), `markdown-${reader.markdown.id}`).follow(url, cx)
  follow('other.md#install'); draw(); await settle()
  assert.equal(reader.markdown.section, '## Install\nsteps')
  selection().move(-1); draw(); await settle()
  selection().move(1); draw(); await settle()
  assert.equal(reader.markdown.heading.slug, 'install')
  find(draw(), `markdown-${reader.markdown.id}-2`).follow('last.md#missing', cx); draw(); await settle()
  assert.equal(reader.markdown.heading, undefined)
})

test('Copy uses the original fenced text, paths and selection, not transformed preview markup', async t => {
  const {open, reader, draw, settle, cx} = await center(t)
  pane.readTextFile = async () => '> [!TIP]\r\n![example](x)\r\n~~~md\r\n![literal](y)\r\n~~~\r\n```\nunfinished'
  open('README.md'); draw(); await settle()
  const copied = []
  const copy = {...cx, write_to_clipboard: s => copied.push(s)}
  const menu = () => {
    find(draw(), 'reader-copy').click({}, cx)
    return find(draw(), 'reader-copy-list')
  }
  const list = menu()
  assert.equal(list.itemCount, 3)
  list.clickItem('2', copy)
  list.clickItem('1', copy) // stale menu
  menu().clickItem('0', copy)
  menu().clickItem('1', copy)
  find(draw(), `markdown-${reader.markdown.id}`).selectText({text: 'example'})
  menu().clickItem('0', copy)
  assert.deepEqual(copied, ['![literal](y)\r\n', 'README.md', '/work/README.md', 'example'])
  menu()
  draw().keydown({key: 'escape'}, {...cx, stop_propagation() {}})
  assert.equal(reader.panel, null)
  assert.ok(selection())
})

test('Source copy references use UTF-16, exclusive ends, CRLF and cursor lines', async t => {
  const text = '😀\r\nline 2\nline 3\n'
  assert.equal(lineReference('x', text, {start: 0, end: 4}), 'x:1')
  assert.equal(lineReference('x', text, {start: 4, end: 4}), 'x:2')
  const {open, reader, draw, settle, cx} = await center(t)
  open('src'); await settle(); open('src/main.js'); draw(); await settle()
  reader.code.value = () => text
  reader.code.selected_range = () => ({start: 4, end: text.length})
  find(draw(), 'reader-copy').click({}, cx)
  const list = find(draw(), 'reader-copy-list')
  assert.equal(list.itemCount, 4)
  let copied
  list.clickItem('3', {...cx, write_to_clipboard: value => { copied = value }})
  assert.equal(copied, 'src/main.js:2-3')
})

test('bounded Markdown preview never clips a surrogate pair or reduces the Source budget', async t => {
  assert.ok(isMarkdown('Notes.MARKDOWN') && isMarkdown('README.Md'))
  assert.ok(!isMarkdown('doc.md.js'))
  assert.ok(!prepareMarkdown('> ```\n```\n> ```\n![x](file:///tmp/x)').preview.includes('!['))
  assert.equal(prepareMarkdown('a'.repeat(65535) + '😀').preview.length, 65535)
  assert.equal(prepareMarkdown('> [!NOTE]\n> hello').preview, '> **Note** ·\n> hello')
  assert.equal(prepareMarkdown('```\n> [!NOTE]\n```').preview, '```\n> [!NOTE]\n```')
  const {open, reader, draw, cx, settle} = await center(t)
  pane.readTextFile = async () => 'x\n'.repeat(210000)
  open('README.md'); draw(); await settle()
  assert.ok(reader.markdown.limited)
  assert.equal(reader.markdown.preview.split('\n').length, 1600)
  find(draw(), 'reader-source').click({}, cx)
  assert.equal(reader.code.value, 'x\n'.repeat(200000) + '\n… (file truncated)')
})

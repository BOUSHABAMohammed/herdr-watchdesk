import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

HELPER = Path(__file__).resolve().parents[1] / 'mods/herdr-watchdesk-git/commit.py'


class CommitTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.repo = self.home / 'repo'
        self.repo.mkdir()
        self.env = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
        self.env.update(HOME=str(self.home), XDG_CONFIG_HOME=str(self.home), GIT_CONFIG_NOSYSTEM='1')
        self.git('init', '-q', '-b', 'feature/new')
        self.git('config', 'user.name', 'Watchdesk Fixture')
        self.git('config', 'user.email', 'fixture@example.invalid')
        for key in ('GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'):
            self.assertIn('Watchdesk Fixture <fixture@example.invalid>', self.git('var', key))
        self.scope = dict(cwd=str(self.repo), branch='feature/new', head='(initial)')
        for name in ['a', 'b']:
            (self.repo / name).write_text('initial\n')
        self.scope['head'] = self.call('commit', [self.pick('a'), self.pick('b')], 'initial')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, env=self.env, text=True).strip()

    def call(self, action, files, message='', target=None, error=None):
        result = subprocess.run([sys.executable, '-I', '-B', str(HELPER), json.dumps([action, self.scope, files, message, target])],
                                env=self.env, cwd=self.repo, text=True, capture_output=True)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr)
            return result.stdout.strip()
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def pick(self, *paths):
        return dict(paths=paths, token=self.call('select', paths))

    def test_background_hook_does_not_hold_commit_or_push_open(self):
        self.git('init', '-q', '--bare', str(self.home / 'remote.git'))
        self.git('remote', 'add', 'origin', str(self.home / 'remote.git'))
        self.git('push', '-q', '-u', 'origin', 'feature/new')
        target = self.call('destination', [])
        (self.repo / 'a').write_text('changed\n')
        for hook in ('post-commit', 'pre-push'):
            path = self.repo / '.git/hooks' / hook
            path.parent.mkdir(exist_ok=True)
            # Keep the hook descriptors open until the helper returns, with a bounded fallback.
            path.write_text('''#!/bin/sh
(
  i=0
  while [ ! -e "$HOME/release" ] && [ "$i" -lt 100 ]; do
    sleep 0.05
    i=$((i+1))
  done
  if [ ! -e "$HOME/release" ]; then touch "$HOME/blocked"; fi
  touch "$HOME/finished"
) &
''')
            path.chmod(0o700)
            try:
                if hook == 'post-commit':
                    result = self.call('commit', [self.pick('a')], 'change', target)
                    self.scope['head'] = result['head']
                else:
                    self.assertEqual(self.call('push', [], target=target), 'Pushed')
                self.assertFalse((self.home / 'blocked').exists(), hook)
            finally:
                (self.home / 'release').touch()
                for _ in range(100):
                    if (self.home / 'finished').exists():
                        break
                    time.sleep(0.02)
                (self.home / 'finished').unlink()
                (self.home / 'release').unlink()

    def test_hooks_keep_glob_pathspecs_while_commit_paths_stay_literal(self):
        self.check_hook_pathspecs()

    def test_inherited_literal_pathspecs_do_not_affect_commit_or_hooks(self):
        self.env['GIT_LITERAL_PATHSPECS'] = '1'
        self.check_hook_pathspecs()

    def check_hook_pathspecs(self):
        remote = self.home / 'remote.git'
        self.git('init', '-q', '--bare', str(remote))
        self.git('remote', 'add', 'origin', str(remote))
        self.git('push', '-q', '-u', 'origin', 'feature/new')
        log = self.home / 'hooks.log'
        for hook, command in [('pre-commit', "git diff --cached --name-only -- '*.js'"),
                              ('pre-push', "git ls-files -- '*.js'")]:
            path = self.repo / '.git/hooks' / hook
            path.parent.mkdir(exist_ok=True)
            path.write_text(f'#!/bin/sh\n(echo "{hook} [$GIT_LITERAL_PATHSPECS]"; {command}) >> "{log}"\n')
            path.chmod(0o700)
        for name in ('*.js', 'other.js', ':(glob)*'):
            (self.repo / name).write_text('one\n')
        self.git('add', '--', 'other.js')
        target = self.call('destination', [])
        result = self.call('commit', [self.pick('*.js'), self.pick(':(glob)*')], 'literal', target)
        self.assertTrue(result['verified'])
        changed = self.git('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD').splitlines()
        self.assertEqual(sorted(changed), ['*.js', ':(glob)*'])
        self.scope['head'] = result['head']
        self.assertEqual(self.call('push', [], target=target), 'Pushed')
        self.assertEqual(log.read_text().splitlines(), ['pre-commit []', '*.js', 'pre-push []', '*.js', 'other.js'])

    def test_bulk_select_68_untracked_files_is_read_only_and_commit_rechecks_every_token(self):
        paths = [['research/%03d.md' % i] for i in range(68)]
        (self.repo / 'research').mkdir()
        for path, in paths:
            (self.repo / path).write_text('test')
        before = (self.repo / '.git/index').read_bytes()
        results = self.call('selectMany', paths + [['../outside']])
        self.assertEqual((self.repo / '.git/index').read_bytes(), before)
        self.assertIn('error', results.pop())
        self.assertEqual(len(results), 68)
        items = [dict(paths=p, token=r['token']) for p, r in zip(paths, results)]
        (self.repo / paths[0][0]).write_text('changed')
        self.call('commit', items, 'stale', error='Selected files changed')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.scope['head'])
        items[0] = self.pick(*paths[0])
        self.call('commit', items, 'bulk')
        self.assertEqual(len(self.git('ls-tree', '-r', '--name-only', 'HEAD', 'research').splitlines()), 68)

    def test_bulk_git_reads_are_bounded_and_match_single_file_tokens(self):
        self.git('mv', 'a', 'z renamed')
        (self.repo / 'z renamed').write_text('newer\n')
        (self.repo / 'b').write_text('stage\n')
        self.git('add', 'b')
        (self.repo / 'b').write_text('work\n')
        groups = [['a', 'z renamed'], ['b']]
        for path in ['new\nname', 'tab\there', ':(glob)*', '-dash', 'file with spaces']:
            (self.repo / path).write_text('data')
            groups.append([path])
        expected = [self.pick(*paths)['token'] for paths in groups]
        for i in range(100):
            name = 'change-%03d' % i
            (self.repo / name).write_text('extra')
            groups.append([name])
        trace = self.home / 'git.jsonl'
        self.env['GIT_TRACE2_EVENT'] = str(trace)
        results = self.call('selectMany', groups)
        self.assertEqual([r['token'] for r in results[:len(expected)]], expected)
        self.assertTrue(all('token' in r for r in results))
        starts = [json.loads(line) for line in trace.read_text().splitlines() if json.loads(line)['event'] == 'start']
        self.assertLessEqual(len(starts), 24)
        self.assertEqual(sum('status' in s['argv'] for s in starts), 1)

    def test_bulk_rejects_replacements_net_zero_and_directory_pathspecs_individually(self):
        self.git('rm', '-q', 'a')
        (self.repo / 'a').write_text('replacement')
        (self.repo / 'b').write_text('staged')
        self.git('add', 'b')
        (self.repo / 'b').write_text('initial\n')
        (self.repo / 'safe').write_text('selected')
        safe = self.pick('safe')['token']
        result = self.call('selectMany', [['a'], ['b'], ['safe']])
        self.assertIn('replacement', result[0]['error'])
        self.assertIn('No net', result[1]['error'])
        self.assertEqual(result[2]['token'], safe)
        (self.repo / 'dir').mkdir()
        (self.repo / 'dir/file').write_text('not selected')
        result = self.call('selectMany', [['dir'], ['safe']])
        self.assertIn('error', result[0])
        self.assertEqual(result[1]['token'], safe)

    def test_ambiguous_directory_does_not_force_every_file_through_slow_fallback(self):
        (self.repo / 'folder').mkdir()
        (self.repo / 'folder/extra').write_text('not selected')
        groups = [['folder']]
        for i in range(63):
            name = 'added-%02d' % i
            (self.repo / name).write_text('new')
            groups.append([name])
        expected = self.pick('added-62')['token']
        trace = self.home / 'git.jsonl'
        self.env['GIT_TRACE2_EVENT'] = str(trace)
        results = self.call('selectMany', groups)
        self.assertIn('error', results[0])
        self.assertTrue(all('token' in r for r in results[1:]))
        self.assertEqual(results[-1]['token'], expected)
        self.assertLess(sum(json.loads(line)['event'] == 'start' for line in trace.read_text().splitlines()), 80)

    def test_bulk_initial_branch_matches_single_file_selection(self):
        self.git('switch', '--orphan', 'empty')
        self.scope.update(branch='empty', head='(initial)')
        for name in ['tracked', 'untracked']:
            (self.repo / name).write_text('new')
        self.git('add', 'tracked')
        groups = [['tracked'], ['untracked']]
        self.assertEqual(self.call('selectMany', groups), [{'token': self.pick(*p)['token']} for p in groups])

    def test_mixed_and_untracked_preserve_unrelated_index(self):
        for name in ('a', 'b'):
            (self.repo / name).write_text('staged\n')
        self.git('add', 'a', 'b')
        (self.repo / 'a').write_text('working\n')
        (self.repo / 'b').write_text('other\n')
        (self.repo / ':(glob)*').write_text('new')
        self.call('commit', [self.pick('a'), self.pick(':(glob)*')], 'chosen files')
        self.assertEqual(self.git('show', 'HEAD:a'), 'working')
        self.assertEqual(self.git('show', 'HEAD:b'), 'initial')
        self.assertEqual(self.git('show', ':b'), 'staged')
        self.assertEqual(self.git('status', '--porcelain'), 'MM b')

    def test_rename_and_deleted_files(self):
        self.git('mv', 'a', 'new name')
        (self.repo / 'b').unlink()
        self.call('commit', [self.pick('a', 'new name'), self.pick('b')], 'rename')
        self.assertEqual(self.git('ls-tree', '--name-only', 'HEAD'), 'new name')

    def test_rename_replacement_and_reverted_staged_edits_are_blocked(self):
        self.git('mv', 'a', 'renamed')
        chosen = self.pick('a', 'renamed')
        (self.repo / 'a').write_text('untracked private file')
        self.call('commit', [chosen], 'rename', error='replacement file')
        self.call('select', ['a', 'renamed'], error='replacement file')
        (self.repo / 'b').write_text('staged')
        self.git('add', 'b')
        (self.repo / 'b').write_text('initial\n')
        self.call('select', ['b'], error='No net working change')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.scope['head'])

    def test_changed_selection_branch_and_hooks(self):
        (self.repo / 'a').write_text('changed')
        picked = self.pick('a')
        (self.repo / 'a').write_text('another edit')
        self.assertEqual(self.call('commit', [picked], 'test', error='Selected files changed'), 'watchdesk:before-write')
        self.call('select', ['../a'], error='Invalid path')
        hook = self.repo / '.git/hooks/pre-commit'
        hook.write_text('#!/bin/sh\necho rejected >&2\nexit 1\n')
        hook.chmod(0o700)
        self.assertEqual(self.call('commit', [self.pick('a')], 'test', error='rejected'), '')
        self.git('switch', '-q', '-c', 'elsewhere')
        self.call('commit', [picked], 'test', error='Branch changed')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.scope['head'])

    def test_push_refuses_different_upstream_name_and_ambiguous_configuration(self):
        remote = str(self.home / 'remote.git')
        self.git('init', '-q', '--bare', remote)
        self.git('remote', 'add', 'origin', remote)
        self.git('push', '-q', 'origin', 'HEAD:refs/heads/main')
        self.git('branch', '--set-upstream-to=origin/main')
        self.call('destination', [], error='different branch')
        self.git('push', '-qu', 'origin', 'HEAD')
        target = self.call('destination', [])
        original = self.scope['head']
        (self.repo / 'b').write_text('local ahead')
        self.scope['head'] = self.call('commit', [self.pick('b')], 'local ahead')
        (self.repo / 'a').write_text('changed')
        chosen = self.pick('a')
        for key, value in [('branch.feature/new.pushRemote', 'fork'), ('remote.pushDefault', 'fork'),
                           ('remote.origin.push', 'HEAD:main'), ('push.default', 'nothing'),
                           ('branch.feature/new.merge', 'refs/heads/main')]:
            with self.subTest(key=key):
                self.git('config', '--add', key, value)
                self.call('destination', [], error='push')
                self.call('commit', [chosen], 'unsafe', target, error='push')
                self.call('push', [], '', target, error='push')
                self.assertEqual(self.git('rev-parse', 'HEAD'), self.scope['head'])
                self.assertEqual(self.git('--git-dir', remote, 'rev-parse', 'feature/new'), original)
                self.git('config', '--unset-all', key, '^' + value + '$')
        self.git('config', 'branch.feature/new.pushRemote', 'origin')
        self.assertEqual(self.call('destination', []), target)
        self.call('push', [], '', target)
        self.assertEqual(self.git('--git-dir', remote, 'rev-parse', 'feature/new'), self.scope['head'])
        self.assertEqual(self.git('--git-dir', remote, 'rev-parse', 'main'), original)

    def test_unborn_branch_has_a_clear_local_commit_fallback(self):
        self.git('switch', '--orphan', 'first')
        self.scope.update(branch='first', head='(initial)')
        self.call('destination', [], error='tracking branch')

    def push_target(self):
        remote = self.home / 'bare'
        self.git('clone', '-q', '--bare', '.', str(remote))
        self.git('remote', 'add', 'origin', str(remote))
        self.git('fetch', '-q', 'origin')
        self.git('branch', '--set-upstream-to=origin/feature/new')
        return self.call('destination', [])

    def test_rewriting_hook_keeps_local_commit_without_push_permit(self):
        target = self.push_target()
        hook = self.repo / '.git/hooks/pre-commit'
        for change in ('printf "reformatted\\n" > a', 'chmod +x a'):
            (self.repo / 'a').write_text('selected\n')
            hook.write_text('#!/bin/sh\nset -e\n' + change + '\ngit add -- a\n')
            hook.chmod(0o700)
            result = self.call('commit', [self.pick('a')], 'formatted', target)
            self.assertEqual(result, {'head': self.git('rev-parse', 'HEAD'), 'verified': False})
            self.scope['head'] = result['head']
            self.assertNotEqual(self.git('rev-parse', '@{u}'), result['head'])

    def test_tree_verification_covers_absence_rename_links_and_mixed_changes(self):
        target = self.push_target()
        self.git('mv', 'a', 'renamed')
        (self.repo / 'renamed').write_text('working version\n')
        (self.repo / 'b').unlink()
        (self.repo / 'link').symlink_to('renamed')
        (self.repo / 'new\tfile').write_text('new\n')
        result = self.call('commit', [self.pick('a', 'renamed'), self.pick('b'), self.pick('link'),
                                      self.pick('new\tfile')], 'checked paths', target)
        self.assertEqual(result, {'head': self.git('rev-parse', 'HEAD'), 'verified': True})
        self.assertEqual(self.git('show', 'HEAD:renamed'), 'working version')

    def test_normalization_does_not_silently_authorize_different_bytes(self):
        target = self.push_target()
        self.git('config', 'core.autocrlf', 'true')
        (self.repo / 'a').write_bytes(b'new line\r\n')
        chosen = self.pick('a')
        self.call('commit', [chosen], 'normalized', target, error='different bytes')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.scope['head'])
        self.call('commit', [chosen], 'normalized')
        self.assertEqual(self.git('show', 'HEAD:a'), 'new line')

    def test_filter_refusal_precedes_commit_and_ignored_file_mode_follows_head(self):
        target = self.push_target()
        (self.repo / 'a').write_text('changed\n')
        (self.repo / '.gitattributes').write_text('a filter=example\n')
        self.call('commit', [self.pick('a')], 'filtered', target, error='Git filter')
        self.assertEqual(self.git('rev-parse', 'HEAD'), self.scope['head'])
        (self.repo / '.gitattributes').unlink()
        self.git('config', 'core.fileMode', 'false')
        (self.repo / 'a').chmod(0o755)
        self.git('update-index', '--chmod=+x', 'a')
        self.assertTrue(self.git('ls-files', '--stage', 'a').startswith('100755'))
        (self.repo / 'a').write_text('additional work\n')
        result = self.call('commit', [self.pick('a')], 'text only', target)
        self.assertTrue(result['verified'])
        self.assertTrue(self.git('ls-tree', 'HEAD', 'a').startswith('100644'))

    def test_push_only_confirmed_commit_to_local_upstream(self):
        remote = str(self.home / 'origin.git')
        self.git('init', '-q', '--bare', remote)
        self.git('remote', 'add', 'origin', remote)
        self.call('destination', [], error='tracking branch')
        self.git('push', '-qu', 'origin', 'HEAD')
        target = self.call('destination', [])
        (self.repo / 'a').write_text('changed')
        receipt = self.call('commit', [self.pick('a')], 'push test', target)
        self.assertIs(receipt['verified'], True)
        self.scope['head'] = receipt['head']
        self.assertFalse(target['separatePushUrl'])
        self.git('remote', 'set-url', '--push', 'origin', remote + '.elsewhere')
        self.assertTrue(self.call('destination', [])['separatePushUrl'])
        self.call('push', [], '', target, error='destination changed')
        self.git('remote', 'set-url', '--push', 'origin', remote)
        self.call('push', [], '', target)
        self.assertEqual(self.git('--git-dir=' + remote, 'rev-parse', 'feature/new'), self.scope['head'])

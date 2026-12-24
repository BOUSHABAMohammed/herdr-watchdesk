import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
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
        self.git('config', 'user.name', 'BOUSHABAMohammed')
        self.git('config', 'user.email', '15806599+BOUSHABAMohammed@users.noreply.github.com')
        for key in ('GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'):
            self.assertIn('BOUSHABAMohammed <15806599+BOUSHABAMohammed@users.noreply.github.com>', self.git('var', key))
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

    def test_push_only_confirmed_commit_to_local_upstream(self):
        remote = str(self.home / 'origin.git')
        self.git('init', '-q', '--bare', remote)
        self.git('remote', 'add', 'origin', remote)
        self.call('destination', [], error='tracking branch')
        self.git('push', '-qu', 'origin', 'HEAD')
        target = self.call('destination', [])
        (self.repo / 'a').write_text('changed')
        self.scope['head'] = self.call('commit', [self.pick('a')], 'push test', target)
        self.git('remote', 'set-url', '--push', 'origin', remote + '.elsewhere')
        self.call('push', [], '', target, error='destination changed')
        self.git('remote', 'set-url', '--push', 'origin', remote)
        self.call('push', [], '', target)
        self.assertEqual(self.git('--git-dir=' + remote, 'rev-parse', 'feature/new'), self.scope['head'])

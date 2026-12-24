import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


HELPER = Path(__file__).resolve().parents[1] / 'mods/herdr-watchdesk-git/checkpoint.py'


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name).resolve()
        self.tool = self.home / 'mods/git/checkpoint.py'
        self.tool.parent.mkdir(parents=True)
        self.tool.write_bytes(HELPER.read_bytes())
        self.cache = self.home / 'cache/watchdesk-checkpoints'
        self.env = dict(PATH=os.environ['PATH'], HOME=str(self.home), GIT_CONFIG_NOSYSTEM='1', LC_ALL='C')
        self.repo = self.home / 'repo'
        self.repo.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'BOUSHABAMohammed')
        self.git('config', 'user.email', '15806599+BOUSHABAMohammed@users.noreply.github.com')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, env=self.env)

    def commit(self):
        for key in ('GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT'):
            self.assertIn(b'15806599+BOUSHABAMohammed@users.noreply.github.com', self.git('var', key))
        self.git('commit', '-qm', 'fixture')

    def run_helper(self, action, token='', path='', branch='main', space='space', error=None, code=''):
        result = subprocess.run([sys.executable, '-I', '-B', self.tool, action, space, branch, token, path, '1000000', code],
                                cwd=self.repo, env=self.env, capture_output=True)
        if error:
            self.assertNotEqual(result.returncode, 0)
            self.assertIn(error, result.stderr.decode())
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout

    def test_mixed_edits_in_linked_worktree_survive_staging_and_commits(self):
        (self.repo / 'app.ts').write_text('original\n')
        self.git('add', '.')
        self.commit()
        self.git('worktree', 'add', '-q', '-b', 'review', '../linked')
        git_dir = self.repo / '.git'
        self.repo = self.home / 'linked'
        index = Path(self.git('rev-parse', '--git-path', 'index').decode().strip())
        path = self.repo / 'app.ts'
        path.write_text('staged\n')
        self.git('add', 'app.ts')
        path.write_text('already reviewed\n57\n')
        before = index.read_bytes(), set((git_dir / 'objects').rglob('*')), self.git('rev-parse', 'HEAD')
        token = self.run_helper('save', branch='review').decode()
        self.assertEqual(self.run_helper('list', token, branch='review'), b'')
        path.write_text('already reviewed\n64\n')
        patch = self.run_helper('patch', token, 'app.ts', 'review')
        self.assertIn(b'-57\n+64\n', patch)
        self.assertNotIn(b'staged', patch)
        self.assertEqual(before, (index.read_bytes(), set((git_dir / 'objects').rglob('*')), self.git('rev-parse', 'HEAD')))
        self.git('add', 'app.ts')
        self.assertEqual(self.run_helper('patch', token, 'app.ts', 'review'), patch)
        self.commit()
        self.assertEqual(self.run_helper('patch', token, 'app.ts', 'review'), patch)
        self.run_helper('clear', token, branch='review')
        self.assertFalse((self.cache / token).exists())
        self.assertEqual(self.git('status', '--porcelain'), b'')

    def test_unborn_untracked_binary_ignored_deleted_and_literal_paths(self):
        (self.repo / '.gitignore').write_text('ignored\n')
        (self.repo / 'ignored').write_text('do not store')
        odd = self.repo / ':(glob)*\tname\n'
        odd.write_text('old\n')
        gone = self.repo / 'gone'
        gone.write_text('gone\n')
        token = self.run_helper('save').decode()
        self.assertEqual((self.cache / token).stat().st_mode & 0o077, 0)
        meta = json.loads((self.cache / token / 'checkpoint.json').read_text())
        listing = self.git('--git-dir=' + str(self.cache / token), 'ls-tree', '-r', meta['tree'])
        self.assertNotIn(b'ignored', listing)
        odd.write_text('new\n')
        gone.unlink()
        (self.repo / 'bin').write_bytes(b'\x00\x01')
        (self.repo / 'ignored').write_text('changed secret')
        listing = self.run_helper('list', token)
        self.assertIn(b'1\t1\t' + os.fsencode(odd.name) + b'\x00', listing)
        self.assertIn(b'0\t1\tgone\x00', listing)
        self.assertIn(b'-\t-\tbin\x00', listing)
        self.assertNotIn(b'ignored', listing)
        self.assertIn(b'-old\n+new', self.run_helper('patch', token, odd.name))
        self.assertFalse((self.repo / '.git/index').exists())

    def test_detached_checkpoint_can_be_compared_and_cleared_after_commit(self):
        path = self.repo / 'file'
        path.write_text('initial\n')
        self.git('add', '.')
        self.commit()
        self.git('switch', '--detach', '-q')
        token = self.run_helper('save', branch='(detached)').decode()
        path.write_text('new\n')
        self.git('add', '.')
        self.commit()
        self.assertIn(b'+new', self.run_helper('patch', token, 'file', '(detached)'))
        self.run_helper('clear', token, branch='(detached)')
        self.assertFalse((self.cache / token).exists())

    def test_staged_blob_is_retained_when_source_discards_it(self):
        path = self.repo / 'file'
        path.write_text('first staged value\n')
        self.git('add', '.')
        oid = self.git('rev-parse', ':file').decode().strip()
        token = self.run_helper('save').decode()
        path.write_text('replacement\n')
        self.git('add', '.')
        self.git('prune', '--expire=now')
        self.assertFalse((self.repo / '.git/objects' / oid[:2] / oid[2:]).exists())
        self.assertIn(b'-first staged value', self.run_helper('patch', token, 'file'))

    def test_directory_replaced_by_file_or_symlink_and_ignored_replacement(self):
        sub = self.repo / 'dir'
        sub.mkdir()
        (sub / 'file').write_text('tracked\n')
        secret = self.repo / 'hidden'
        secret.write_text('old\n')
        self.git('add', '.')
        self.commit()
        token = self.run_helper('save').decode()
        self.git('rm', '-qr', 'dir')
        sub.write_text('replacement\n')
        self.git('add', 'dir')
        patch = self.run_helper('patch', token, 'dir', code='A')
        self.assertIn(b'+replacement', patch)
        self.assertNotIn(b'dir/file', patch)
        sub.unlink()
        sub.symlink_to(self.home)
        self.git('rm', '-q', '--cached', 'hidden')
        (self.repo / '.gitignore').write_text('hidden\n')
        secret.write_text('ignored private text\n')
        self.assertIn(b'120000', self.run_helper('list', token))
        self.assertNotIn(b'private text', self.run_helper('patch', token, 'hidden'))

    def test_normalize_crlf_and_reject_clean_filters(self):
        self.git('config', 'core.autocrlf', 'true')
        path = self.repo / 'file.txt'
        path.write_bytes(b'one\r\ntwo\r\n')
        self.git('add', '.')
        token = self.run_helper('save').decode()
        self.commit()
        self.assertEqual(self.run_helper('list', token), b'')
        path.write_bytes(b'one\r\nthree\r\n')
        self.assertIn(b'1\t1\tfile.txt', self.run_helper('list', token))
        (self.repo / '.gitattributes').write_text('*.txt filter=example\n')
        self.run_helper('save', error='clean filters')

    def test_preserve_already_committed_crlf_when_autocrlf_is_enabled_later(self):
        path = self.repo / 'file.txt'
        self.git('config', 'core.autocrlf', 'false')
        path.write_bytes(b'one\r\ntwo\r\n')
        self.git('add', '.')
        self.commit()
        self.git('config', 'core.autocrlf', 'true')
        token = self.run_helper('save').decode()
        path.write_bytes(b'one\r\nthree\r\n')
        self.assertIn(b'1\t1\tfile.txt', self.run_helper('list', token))
        patch = self.run_helper('patch', token, 'file.txt')
        self.assertNotIn(b'-one', patch)
        self.assertIn(b'+three\r\n', patch)

    def test_stash_tree_is_retained_even_after_source_prune(self):
        directory = self.repo / 'src'
        directory.mkdir()
        path = directory / 'file.txt'
        path.write_text('original\n')
        self.git('add', '.')
        self.commit()
        path.write_text('saved\n')
        self.git('stash', 'push', '-q')
        self.git('stash', 'pop', '-q')
        token = self.run_helper('save').decode()
        self.git('gc', '--prune=now', '-q')
        path.write_text('later\n')
        self.assertIn(b'-saved\n+later', self.run_helper('patch', token, 'src/file.txt'))

    def test_external_eol_attributes_match_the_source_index(self):
        custom = self.home / 'custom-attributes'
        custom.write_text('*.bat text eol=crlf\n')
        self.git('config', 'core.attributesFile', str(custom))
        (self.repo / '.git/info/attributes').write_text('*.cmd text eol=crlf\n')
        paths = [self.repo / 'run.bat', self.repo / 'run.cmd']
        for path in paths:
            path.write_bytes(b'one\r\ntwo\r\n')
        self.git('add', '.')
        self.commit()
        token = self.run_helper('save').decode()
        for path in paths:
            path.write_bytes(b'one\r\nthree\r\n')
        listing = self.run_helper('list', token)
        for path in paths:
            self.assertIn(b'1\t1\t' + os.fsencode(path.name), listing)

    def test_owner_and_limits_fail_closed(self):
        token = self.run_helper('save').decode()
        self.run_helper('list', token, space='other', error='another worktree')
        self.run_helper('clear', token, branch='different', error='another worktree')
        self.run_helper('clear', '../repo', error='Invalid checkpoint')
        self.assertTrue((self.cache / token).exists())
        with (self.repo / 'big').open('wb') as f:
            f.truncate(33 * 1024 * 1024)
        self.run_helper('save', error='32 MiB')
        self.assertEqual(list(self.cache.iterdir()), [self.cache / token])
        self.run_helper('clear', token)
        self.run_helper('list', token, error='missing')

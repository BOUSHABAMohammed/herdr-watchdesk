from contextlib import redirect_stdout
from io import StringIO
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
import install


class SetupTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.agent = self.root / '.pi/agent'
        self.agent.mkdir(parents=True, mode=0o700)
        self.extensions = self.agent / 'extensions'
        self.target = self.extensions / install.PI_NAME
        self.receipt = self.agent / install.PI_RECEIPT
        self.app = self.root / 'app'
        (self.app / 'mods').mkdir(parents=True)
        (self.app / 'layouts').mkdir()

    def manage(self, action):
        with patch.object(install.sys, 'platform', 'darwin'), patch.object(install.os, 'geteuid', return_value=self.agent.stat().st_uid, create=True):
            install.companion(self.agent, action)

    def test_separate_explicit_action_required(self):
        env = dict(os.environ, HOME=str(self.root), HERDR_APP_HOME=str(self.app))
        for args in (['--pi', 'install'], ['--pi-agent-dir', str(self.agent)],
                     ['--pi', 'install', '--pi-agent-dir', str(self.agent), '--home', str(self.app)],
                     ['--keys', '--pi', 'install', '--pi-agent-dir', str(self.agent)], ['--pi', 'remove']):
            result = subprocess.run([sys.executable, '-B', install.__file__, *args], env=env, capture_output=True)
            self.assertEqual(result.returncode, 2)
        self.assertEqual(list(self.agent.iterdir()), [])
        self.assertEqual(list((self.app / 'mods').iterdir()), [])

    @unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() != 0, 'requires normal POSIX account')
    def test_companion_lifecycle_and_rollback_outside_discovery(self):
        self.extensions.mkdir(mode=0o700)
        (self.extensions / 'other.ts').write_text('unrelated')
        (self.agent / 'settings.json').write_text('unchanged')
        self.manage('install')
        before = self.receipt.read_bytes()
        (self.target / '.DS_Store').touch()
        (self.target / '__pycache__').mkdir()
        (self.target / '__pycache__/peer.pyc').touch()
        self.assertEqual(install.companion_files(self.target), install.companion_files(install.PI_SOURCE))
        source = self.root / 'updated'
        install.shutil.copytree(install.PI_SOURCE, source)
        (source / 'index.ts').write_text('// new version')
        with patch.object(install, 'PI_SOURCE', source):
            self.manage('upgrade')
        self.assertEqual((self.target / 'index.ts').read_text(), '// new version')
        self.assertEqual({p.name for p in self.extensions.iterdir()}, {'other.ts', install.PI_NAME})
        self.manage('rollback')
        self.assertEqual(before, self.receipt.read_bytes())
        self.assertEqual(install.companion_files(self.target), install.companion_files(install.PI_SOURCE))
        self.manage('uninstall')
        self.assertFalse(self.target.exists())
        self.assertFalse(self.receipt.exists())
        self.assertEqual((self.extensions / 'other.ts').read_text(), 'unrelated')
        self.assertEqual((self.agent / 'settings.json').read_text(), 'unchanged')
        self.assertEqual(len(list(self.agent.glob(install.PI_BACKUP + '*'))), 3)
        self.assertFalse((self.app / install.RECEIPT).exists())

    @unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() != 0, 'requires normal POSIX account')
    def test_refuse_manual_copies_symlinks_and_edits(self):
        self.extensions.symlink_to(self.app, target_is_directory=True)
        with self.assertRaises(SystemExit):
            self.manage('install')
        self.extensions.unlink()
        self.extensions.mkdir(mode=0o700)
        self.target.mkdir(mode=0o700)
        for action in ('install', 'upgrade', 'rollback', 'uninstall'):
            with self.assertRaises(SystemExit):
                self.manage(action)
        self.target.rmdir()
        self.manage('install')
        extra = self.target / 'extra.ts'
        extra.write_text('unmanaged')
        with self.assertRaises(SystemExit):
            self.manage('upgrade')
        extra.unlink()
        (self.target / 'index.ts').write_text('edited')
        with self.assertRaises(SystemExit):
            self.manage('uninstall')
        self.assertEqual((self.target / 'index.ts').read_text(), 'edited')

    @unittest.skipUnless(hasattr(os, 'geteuid') and os.geteuid() != 0, 'requires normal POSIX account')
    def test_failed_publication_and_altered_backup(self):
        self.manage('install')
        before = self.receipt.read_bytes()
        rename = Path.rename

        def fail(src, dest):
            if dest == self.target and src.parent.name == '.watchdesk-review-pending':
                raise OSError('publication failed')
            return rename(src, dest)

        with patch.object(Path, 'rename', fail), self.assertRaises(OSError):
            self.manage('upgrade')
        self.assertEqual(self.receipt.read_bytes(), before)
        self.assertEqual(install.companion_files(self.target), install.companion_files(install.PI_SOURCE))
        self.manage('upgrade')
        backup = self.agent / install.read(self.receipt)['previous'][0]
        (backup / install.PI_NAME / 'peer.py').write_text('edited')
        with self.assertRaises(SystemExit):
            self.manage('rollback')
        self.assertEqual(install.companion_files(self.target), install.companion_files(install.PI_SOURCE))

    def test_missing_dependencies_and_no_path_execution(self):
        tool = self.root / 'git'
        tool.write_text('#!/bin/sh\nexit 1\n')
        tool.chmod(0o700)
        out = StringIO()
        with patch.dict(os.environ, HOME=str(self.root), PATH=str(self.root)), patch.object(install.sys, 'platform', 'linux'), \
                patch.object(subprocess, 'run', side_effect=AssertionError('unexpected execution')), redirect_stdout(out):
            self.assertFalse(install.check_runtime(self.app))
        self.assertIn('python3', out.getvalue())
        self.assertIn('not found at ~/.pi/agent/bin/pi', out.getvalue())
        self.assertEqual(list(self.agent.iterdir()), [])
        self.assertFalse((self.app / install.RECEIPT).exists())

    def test_only_fixed_apple_tools_and_current_nvm_default(self):
        alias = self.root / '.nvm/alias/default'
        alias.parent.mkdir(parents=True)
        alias.write_text('v22.3.4\n')
        node = self.root / '.nvm/versions/node/v22.3.4/bin/node'
        node.parent.mkdir(parents=True)
        node.touch()
        node.chmod(0o700)
        self.assertEqual(install.node_location(self.root, str(self.root)), str(node))
        alias.write_text('relative/path')
        self.assertNotEqual(install.node_location(self.root, str(self.root)), str(node))
        responses = [subprocess.CompletedProcess([], 0, value) for value in ('tools', 'git version 2.54.0', 'Python 3.9.6')]
        text = StringIO()
        with patch.object(subprocess, 'run', side_effect=responses) as run, redirect_stdout(text):
            self.assertTrue(install.apple_versions())
        self.assertIn('backports', text.getvalue())
        self.assertIn('CVE-2026-113408', text.getvalue())
        self.assertIn('CVE-2026-12345', text.getvalue())
        self.assertEqual([c.args[0][0] for c in run.call_args_list], ['/usr/bin/xcode-select', '/usr/bin/git', '/usr/bin/python3'])
        patched = [subprocess.CompletedProcess([], 0, value) for value in ('tools', 'git version 2.54.1', 'Python 3.13.18')]
        with patch.object(subprocess, 'run', side_effect=patched), redirect_stdout(StringIO()) as output:
            self.assertTrue(install.apple_versions())
        self.assertNotIn('CVE-', output.getvalue())
        with patch.object(subprocess, 'run', side_effect=subprocess.TimeoutExpired('probe', 5)):
            self.assertFalse(install.apple_versions())

    def test_git_advisory_covers_every_release_before_its_fix(self):
        for version, affected in [('2.39.5', True), ('2.47.3', True), ('2.50.0', True), ('2.50.1', True), ('2.50.2', False),
                                  ('2.51.1', True), ('2.51.3', False), ('2.56.0', True), ('2.56.1', False), ('2.57.0', False)]:
            responses = [subprocess.CompletedProcess([], 0, value)
                         for value in ('tools', f'git version {version} (Apple Git-1)', 'Python 3.13.18')]
            with self.subTest(version), patch.object(subprocess, 'run', side_effect=responses), \
                    redirect_stdout(StringIO()) as output:
                self.assertTrue(install.apple_versions())
                self.assertEqual('CVE-2026-113408' in output.getvalue(), affected)


class InstallTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        (self.home / 'mods').mkdir()
        (self.home / 'layouts').mkdir()
        self.keys = self.home / 'keys.json'

    def test_conflict_and_restore(self):
        install.atomic(self.keys, {'global': {'cmd-shift-i':'mine'}, 'layout:herdr-watchdesk':{'cmd-shift-e':'custom'}})
        install.install(self.home, True)
        keys = install.read(self.keys)
        self.assertEqual(keys['layout:herdr-watchdesk'], {'cmd-shift-e':'custom','cmd-shift-j':'herdr-watchdesk.next',
            'cmd-w':'herdr-watchdesk.close-tab','cmd-shift-w':'herdr-watchdesk.close-pane'})
        self.assertTrue((self.home / 'mods/herdr-watchdesk-tabs/main.js').is_file())
        with self.assertRaises(SystemExit):
            install.install(self.home, False)
        install.uninstall(self.home)
        self.assertFalse((self.home / 'layouts/herdr-watchdesk.json').exists())
        self.assertEqual(install.read(self.keys)['layout:herdr-watchdesk'], {'cmd-shift-e':'custom'})
        self.assertTrue(next(self.home.glob('herdr-watchdesk-backup-*/mods/herdr-watchdesk/main.js')).is_file())

    def test_space_shortcuts_only_override_native_defaults_in_watchdesk(self):
        original = {'cmd-w': 'tab.close', 'cmd-shift-w': 'mine'}
        install.atomic(self.keys, {'global': original})
        install.install(self.home, True)
        keys = install.read(self.keys)
        self.assertEqual(keys['global'], original)
        self.assertEqual(keys['layout:herdr-watchdesk']['cmd-w'], 'herdr-watchdesk.close-tab')
        self.assertNotIn('cmd-shift-w', keys['layout:herdr-watchdesk'])
        install.uninstall(self.home)
        self.assertEqual(install.read(self.keys)['global'], original)

    def test_custom_keys_and_history_remain_unchanged(self):
        install.atomic(self.keys, {})
        history = self.home / 'data/herdr-watchdesk-history'
        history.mkdir(parents=True)
        (history / 'keep.json').write_text('keep')
        install.install(self.home, True)
        install.atomic(self.keys, {'layout:herdr-watchdesk':{'cmd-shift-j':'custom'}})
        install.uninstall(self.home)
        self.assertEqual(install.read(self.keys)['layout:herdr-watchdesk']['cmd-shift-j'], 'custom')
        self.assertEqual((history / 'keep.json').read_text(), 'keep')

    def test_copy_without_shortcuts(self):
        install.install(self.home, False)
        self.assertFalse(self.keys.exists())
        layout = json.loads((self.home / 'layouts/herdr-watchdesk.json').read_text(encoding='utf-8'))
        self.assertTrue((self.home / layout['preview']).exists())

    def test_distribution_contains_git_helpers_assets_and_license(self):
        install.install(self.home, False)
        git = self.home / install.GIT
        for name in ('main.js', 'fold-all.svg', 'unfold-all.svg', 'reviewer/LICENSE', 'reviewer/ORIGIN.md',
                     'commit.py', 'review_task.py', 'native_reviewers.py', 'verify_fixes.py', 'pi_client.py'):
            self.assertTrue((git / name).is_file(), name)
        self.assertNotIn('watchdesk-review-probe', [p.name for p in (self.home / 'mods').iterdir()])
        self.assertFalse((self.home / '.pi').exists())
        with self.assertRaises(SystemExit):
            install.rollback(self.home)

    def test_upgrade_and_rollback_keep_user_state_and_key_ownership(self):
        install.atomic(self.keys, {'global': {'cmd-w': 'custom'}})
        install.install(self.home, True)
        receipt = self.home / install.RECEIPT
        before = receipt.read_bytes()
        self.keys.write_bytes(b'{"layout:herdr-watchdesk":{"cmd-shift-i":"edited","cmd-shift-j":"herdr-watchdesk.next"}}')
        keep = [self.keys]
        for name in ('data/herdr-watchdesk/store.json', 'cache/watchdesk-independent/result.json',
                     'mods/herdr-watchdesk-custom/main.js', 'shared.json', 'layouts/personal.json'):
            path = self.home / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b'unchanged')
            keep.append(path)
        expected = [p.read_bytes() for p in keep]
        (self.home / install.GIT / 'gpui-kit.d.ts').write_text('generated')
        install.install(self.home, False, upgrade=True)
        self.assertNotEqual(receipt.read_bytes(), before)
        install.rollback(self.home)
        self.assertEqual(receipt.read_bytes(), before)
        self.assertEqual([p.read_bytes() for p in keep], expected)
        install.uninstall(self.home)
        self.assertEqual(install.read(self.keys)[install.SECTION], {'cmd-shift-i': 'edited'})
        self.assertEqual([p.read_bytes() for p in keep[1:]], expected[1:])
        self.assertFalse((self.home / install.GIT).exists())
        self.assertFalse((self.home / install.FILES).exists())

    def test_v16_upgrade_owns_files_only_after_upgrade(self):
        install.stage_files(self.home, parts=install.V16_PARTS)
        layout = self.home / 'layouts/herdr-watchdesk.json'
        layout.write_text(layout.read_text().replace('herdr-watchdesk-files', 'files'))
        receipt = self.home / install.RECEIPT
        old = {'format': 2, 'keys': {}, 'files': install.inventory(self.home, install.V16_PARTS)}
        install.atomic(receipt, old)
        files = self.home / install.FILES
        files.mkdir()
        with self.assertRaises(SystemExit):
            install.install(self.home, False, upgrade=True)
        files.rmdir()
        install.install(self.home, False, upgrade=True)
        self.assertEqual(install.read(receipt)['format'], 3)
        self.assertIn('herdr-watchdesk-files', layout.read_text())
        self.assertTrue((files / 'icons/markdown.svg').is_file())
        install.rollback(self.home)
        self.assertFalse(files.exists())
        self.assertEqual(install.read(receipt), old)
        self.assertNotIn('herdr-watchdesk-files', layout.read_text())
        files.mkdir()
        install.uninstall(self.home)
        self.assertTrue(files.is_dir())

    def test_legacy_upgrade_and_rollback_leave_unowned_git_alone(self):
        install.stage_files(self.home, parts=install.LEGACY)
        receipt = self.home / install.RECEIPT
        receipt.write_bytes(b'{}')
        files = install.inventory(self.home, install.LEGACY)
        with self.assertRaises(SystemExit):
            install.install(self.home, False, upgrade=True)  # Unknown legacy tree.
        fingerprint = install.hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()
        with patch.object(install, 'LEGACY_HASHES', {fingerprint}):
            git = self.home / install.GIT
            git.mkdir()
            with self.assertRaises(SystemExit):
                install.install(self.home, False, upgrade=True)
            git.rmdir()
            install.install(self.home, False, upgrade=True)
            self.assertTrue(git.is_dir())
            install.rollback(self.home)
            self.assertEqual(receipt.read_bytes(), b'{}')
            self.assertEqual(install.inventory(self.home, install.LEGACY), files)
            self.assertFalse(git.exists())
            git.mkdir()
            install.uninstall(self.home)
            self.assertTrue(git.is_dir())

    def test_refuse_modified_current_or_backup_and_untrusted_paths(self):
        install.install(self.home, False)
        install.install(self.home, False, upgrade=True)
        path = self.home / install.GIT / 'main.js'
        receipt = self.home / install.RECEIPT
        original = install.read(receipt)
        backup = self.home / original['previous'][0]
        (backup / install.GIT / 'main.js').write_bytes(b'edited')
        with self.assertRaises(SystemExit):
            install.rollback(self.home)
        install.atomic(receipt, {**original, 'previous': ['../outside', 'invalid']})
        with self.assertRaises(SystemExit):
            install.rollback(self.home)
        path.write_bytes(b'edited')
        for action in (install.rollback, lambda h: install.install(h, False, True)):
            with self.assertRaises(SystemExit):
                action(self.home)
            self.assertEqual(path.read_bytes(), b'edited')
        path.unlink()
        path.symlink_to(receipt)
        with self.assertRaises(SystemExit):
            install.uninstall(self.home)
        self.assertTrue(path.is_symlink())

    def test_uninstall_backs_up_edited_and_incomplete_installation(self):
        install.atomic(self.keys, {'global': {'cmd-w': 'custom'}})
        install.install(self.home, True)
        layout = self.home / 'layouts/herdr-watchdesk.json'
        layout.write_bytes(b'edited')
        (self.home / 'layouts/herdr-watchdesk.svg').unlink()
        install.uninstall(self.home)
        backup, = self.home.glob('herdr-watchdesk-backup-*')
        self.assertEqual((backup / 'layouts/herdr-watchdesk.json').read_bytes(), b'edited')
        self.assertTrue((backup / install.RECEIPT).is_file())
        for name in (*install.PARTS, install.RECEIPT):
            self.assertFalse((self.home / name).exists(), name)
        self.assertEqual(install.read(self.keys), {'global': {'cmd-w': 'custom'}, install.SECTION: {}})

    def test_malformed_legacy_receipts_leave_files_and_shortcuts_untouched(self):
        install.stage_files(self.home, parts=install.LEGACY)
        receipt = self.home / install.RECEIPT
        shortcuts = {'cmd-shift-j': 'herdr-watchdesk.next'}
        install.atomic(self.keys, {install.SECTION: shortcuts})
        for data in ({'keys': {}}, {'unexpected': 123}, {'cmd-w': 'herdr-watchdesk.next'},
                     {**shortcuts, 'unexpected': 'herdr-watchdesk.next'}):
            with self.subTest(data=data):
                install.atomic(receipt, data)
                with self.assertRaises(SystemExit):
                    install.uninstall(self.home)
                self.assertEqual(install.read(receipt), data)
                self.assertEqual(install.read(self.keys), {install.SECTION: shortcuts})
                self.assertTrue(all((self.home / path).exists() for path in install.LEGACY))
                self.assertFalse(list(self.home.glob('herdr-watchdesk-backup-*')))

    def test_uninstall_unknown_legacy_tree_but_not_unknown_receipt(self):
        install.stage_files(self.home, parts=install.LEGACY)
        (self.home / install.GIT).mkdir()  # Not owned by a two-mod receipt.
        receipt = self.home / install.RECEIPT
        install.atomic(self.keys, {install.SECTION: {'cmd-shift-j': 'herdr-watchdesk.next', 'cmd-shift-i': 'mine'}})
        install.atomic(receipt, {'format': 3, 'keys': {}})
        with self.assertRaises(SystemExit):
            install.uninstall(self.home)
        self.assertTrue((self.home / 'mods/herdr-watchdesk/main.js').is_file())
        install.atomic(receipt, {'cmd-shift-j': 'herdr-watchdesk.next', 'cmd-shift-i': 'herdr-watchdesk.inbox'})
        install.uninstall(self.home)
        self.assertFalse((self.home / 'mods/herdr-watchdesk').exists())
        self.assertTrue((self.home / install.GIT).is_dir())
        self.assertEqual(install.read(self.keys)[install.SECTION], {'cmd-shift-i': 'mine'})

    def test_refuse_linked_parent_and_interrupted_transaction(self):
        mods = self.home / 'mods'
        real = self.home / 'other'
        mods.rename(real)
        mods.symlink_to(real, target_is_directory=True)
        with self.assertRaises(SystemExit):
            install.install(self.home, False)
        self.assertEqual(list(real.iterdir()), [])
        mods.unlink()
        real.rename(mods)
        pending = self.home / install.PENDING
        pending.mkdir()
        with self.assertRaises(SystemExit):
            install.install(self.home, False)
        self.assertTrue(pending.is_dir())

    def test_publication_and_uninstall_failures_restore_code_and_shortcuts(self):
        install.atomic(self.keys, {})
        install.install(self.home, True)
        before = install.inventory(self.home, install.PARTS)
        keys = self.keys.read_bytes()
        receipt = (self.home / install.RECEIPT).read_bytes()
        rename = Path.rename

        def fail(src, dest):
            if install.PENDING in src.parts and dest == self.home / install.GIT:
                raise OSError('interrupted publish')
            return rename(src, dest)

        with patch.object(Path, 'rename', fail), self.assertRaises(OSError):
            install.install(self.home, False, upgrade=True)
        with patch.object(install.os, 'replace', side_effect=OSError('write failed')), self.assertRaises(OSError):
            install.uninstall(self.home)
        self.assertEqual(install.inventory(self.home, install.PARTS), before)
        self.assertEqual((self.home / install.RECEIPT).read_bytes(), receipt)
        self.assertEqual(self.keys.read_bytes(), keys)
        self.assertFalse((self.home / install.PENDING).exists())
        self.assertFalse(list(self.home.glob('herdr-watchdesk-backup-*')))

    def test_malformed_key_sections_stop_before_any_move(self):
        install.atomic(self.keys, {'global': []})
        with self.assertRaises(SystemExit):
            install.install(self.home, True)
        self.assertFalse((self.home / install.RECEIPT).exists())
        self.assertFalse((self.home / install.GIT).exists())
        self.assertEqual(install.read(install.SOURCE / 'keys.json')[install.SECTION], install.KNOWN_KEYS)

    def test_generated_files_travel_with_backup_without_blocking_lifecycle(self):
        install.atomic(self.keys, {})
        self.keys.chmod(0o640)
        install.install(self.home, True)
        self.assertEqual(self.keys.stat().st_mode & 0o777, 0o640)
        git = self.home / install.GIT
        (git / '__pycache__').mkdir()
        generated = ['__pycache__/helper.pyc', '.DS_Store', 'jsconfig.json']
        for name in generated:
            (git / name).write_bytes(b'generated')
        install.install(self.home, False, upgrade=True)
        backup = self.home / install.read(self.home / install.RECEIPT)['previous'][0]
        for name in generated:
            self.assertFalse((git / name).exists())
            self.assertEqual((backup / install.GIT / name).read_bytes(), b'generated')
        install.rollback(self.home)
        self.keys.write_bytes(b'invalid json')
        install.uninstall(self.home)
        self.assertEqual(self.keys.read_bytes(), b'invalid json')
        self.assertFalse(git.exists())

    def test_default_install_leaves_keys_byte_identical(self):
        original = b'{"global":{"ctrl-shift-t":"tab.new"}}'
        self.keys.write_bytes(original)
        install.install(self.home, False)
        install.uninstall(self.home)
        self.assertEqual(self.keys.read_bytes(), original)

    def test_keys_refused_when_missing_or_symlinked(self):
        with self.assertRaises(SystemExit):
            install.install(self.home, True)
        self.assertFalse((self.home / 'layouts/herdr-watchdesk.json').exists())
        real = self.home / 'real-keys.json'
        real.write_text('{}')
        self.keys.symlink_to(real)
        with self.assertRaises(SystemExit):
            install.install(self.home, True)
        self.assertEqual(real.read_text(), '{}')
        self.assertFalse((self.home / 'mods/herdr-watchdesk').exists())

    def test_uninstall_still_removes_files_when_keys_json_was_removed(self):
        install.atomic(self.keys, {})
        install.install(self.home, True)
        self.keys.unlink()
        install.uninstall(self.home)
        self.assertFalse(self.keys.exists())
        self.assertFalse((self.home / 'mods/herdr-watchdesk').exists())

    def test_default_install_ignores_unreadable_keys_json(self):
        self.keys.write_text('not json')
        install.install(self.home, False)
        self.assertEqual(self.keys.read_text(), 'not json')

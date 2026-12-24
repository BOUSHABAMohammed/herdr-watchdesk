import json
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path
import install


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
                     'mods/herdr-watchdesk-beta/main.js', 'shared.json', 'layouts/personal.json'):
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
        for action in (install.uninstall, install.rollback, lambda h: install.install(h, False, True)):
            with self.assertRaises(SystemExit):
                action(self.home)
            self.assertEqual(path.read_bytes(), b'edited')
        path.unlink()
        path.symlink_to(receipt)
        with self.assertRaises(SystemExit):
            install.uninstall(self.home)
        self.assertTrue(path.is_symlink())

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

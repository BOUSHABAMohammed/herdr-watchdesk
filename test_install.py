import json
import tempfile
import unittest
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

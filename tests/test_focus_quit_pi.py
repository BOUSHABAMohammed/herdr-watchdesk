import importlib.util
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock, patch


spec = importlib.util.spec_from_file_location('quit_pi', Path(__file__).parents[1] / 'mods/herdr-watchdesk/quit_pi.py')
helper = importlib.util.module_from_spec(spec)


@unittest.skipUnless(sys.platform == 'darwin', 'macOS process observation')
class QuitPiTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec.loader.exec_module(helper)

    def test_checks_parent_group_tty_user_and_program(self):
        uid = helper.os.getuid()
        parent = f'11 1 11 22 ttys001 {uid} Tue Dec 22 01:00:00 2026 -zsh'
        child = f'22 11 22 22 ttys001 {uid} Tue Dec 22 02:00:00 2026 pi'
        with patch.object(helper.subprocess, 'check_output') as ps:
            ps.return_value = parent + '\n' + child
            self.assertEqual(helper.foreground(11, 22), 'Tue Dec 22 02:00:00 2026')
            for wrong in ('12 22 22 ttys001', '11 23 22 ttys001', '11 22 23 ttys001', '11 22 22 ttys002'):
                ps.return_value = parent + '\n' + child.replace('11 22 22 ttys001', wrong)
                self.assertFalse(helper.foreground(11, 22))
            ps.return_value = parent + '\n' + child.replace(' pi', ' node')
            self.assertFalse(helper.foreground(11, 22))

    @patch.object(helper, 'childless', return_value=True, create=True)
    def test_timeout_retry_observes_without_signalling_twice(self, childless):
        with tempfile.TemporaryDirectory() as folder, patch.object(helper.tempfile, 'gettempdir', return_value=folder), \
                patch.object(helper, 'foreground', return_value='start') as probe, \
                patch.object(helper.select, 'kqueue') as queue, patch.object(helper.os, 'kill') as send:
            queue.return_value.control.return_value = []
            childless.return_value = False
            self.assertFalse(helper.request(11, 22))
            childless.return_value = True
            probe.side_effect = ['start', None]
            self.assertFalse(helper.request(11, 22))
            send.assert_not_called()
            probe.side_effect = None
            self.assertFalse(helper.request(11, 22))
            self.assertFalse(helper.request(11, 22))
            send.assert_called_once_with(22, helper.signal.SIGTERM)
            probe.return_value = 'different start'
            event = Mock(fflags=helper.select.KQ_NOTE_EXIT)
            queue.return_value.control.side_effect = [[], [], [], [event]]
            self.assertTrue(helper.request(11, 22))
            self.assertEqual(send.call_count, 2)
            self.assertFalse(list(Path(folder).iterdir()))

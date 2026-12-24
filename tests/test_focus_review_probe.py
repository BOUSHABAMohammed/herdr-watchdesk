import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / 'prototypes/review/stage.py'


def nodes(node):
    yield node
    for child in node.get('children', []):
        yield from nodes(child)


class ReviewProbe(unittest.TestCase):
    def test_layout_preserves_active_terminal_and_right_panel(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / 'probe'
            subprocess.run([sys.executable, '-B', STAGE, home], check=True)
            app = home / '.cache/wd-dev/app'
            name = json.loads((app / 'shared.json').read_text())['layout']
            keys = json.loads((app / 'keys.json').read_text())['layout:' + name]
            self.assertEqual(keys['cmd-w'], 'herdr-watchdesk.close-tab')
            self.assertEqual(keys['cmd-shift-w'], 'herdr-watchdesk.close-pane')
            tree = json.loads((app / f'layouts/{name}.json').read_text())
            original = json.loads((ROOT / 'layouts/herdr-watchdesk.json').read_text())
            self.assertEqual(tree, original)
            after = {n['id']: n for n in nodes(tree)}
            self.assertEqual(len(after), len(list(nodes(tree))))
            self.assertEqual([c['id'] for c in after['review-stack']['children']], ['main', 'review-preview'])
            self.assertEqual(after['review-stack']['active'], 'main')
            self.assertEqual(after['main']['content']['tab'], 'active')
            self.assertEqual(after['files']['content']['mod'], 'files')
            self.assertEqual(after['changes']['content']['mod'], 'herdr-watchdesk-git')
            self.assertEqual(after['review-preview']['content']['mod'], 'herdr-watchdesk-git')
            self.assertTrue(after['review-preview']['content']['props']['preview'])
            mod = after['review-preview']['content']['mod']
            self.assertTrue((app / 'mods' / mod / 'main.js').is_file())

    def test_never_overwrite_an_existing_home(self):
        with tempfile.TemporaryDirectory() as tmp:
            result = subprocess.run([sys.executable, '-B', STAGE, tmp], capture_output=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(list(Path(tmp).iterdir()), [])

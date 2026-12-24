import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'mods/herdr-watchdesk-git/review_task.py'
FINDING = dict(file=0, severity='medium', title='Example', detail='Trigger.\nFix.', anchor='after:2')


class ReviewerTaskTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name).resolve()
        self.repo = self.home / 'checkout'
        self.repo.mkdir()
        self.script = self.home / 'app/mods/git/review_task.py'
        self.script.parent.mkdir(parents=True)
        shutil.copyfile(SOURCE, self.script)
        self.env = dict(HOME=str(self.home), PATH=os.environ['PATH'], HC_TERMINAL_ID='t4', PI_CODING_AGENT_DIR='not-shared')
        pi = self.home / '.pi/agent/bin/pi'
        pi.parent.mkdir(parents=True)
        pi.write_text('''#!/usr/bin/env python3
import json, os, sys, time
from pathlib import Path
assert 'HC_TERMINAL_ID' not in os.environ and 'PI_CODING_AGENT_DIR' not in os.environ
assert all(flag in sys.argv for flag in ['-nt','-nbt','-ne','-na','-nc','-ns','-np','--no-mcp','--no-session','-p'])
assert 'FROZEN' not in str(sys.argv)
assert not Path('.git').exists() and Path.cwd().name == 'watchdesk-independent'
if (Path.home() / 'slow-reader').exists(): time.sleep(2)
body=sys.stdin.read()
assert 'FROZEN' in body
if (Path.home() / 'slow-reader').exists(): assert 'x'*90000 in body
with (Path.home() / 'calls').open('a') as f: print('call',file=f)
reply=(Path.home() / 'reply').read_text()
if reply=='delay': time.sleep(15)
print(reply)
''')
        pi.chmod(0o700)
        self.token = self.call('prepare').stdout.strip()
        self.folder = self.home / 'app/cache/watchdesk-independent' / self.token
        self.input = self.folder / 'input.json'
        self.input.write_text(json.dumps([dict(path='a.js', group='Unstaged', diff='FROZEN', lines=['after:2'])]))

    def call(self, *args, check=True, question=''):
        return subprocess.run([sys.executable, '-I', '-B', str(self.script), *args], cwd=self.repo,
                              env=self.env, input=question, text=True, capture_output=True, timeout=8, check=check)

    def result(self):
        return json.loads((self.folder / 'result.json').read_text())

    def test_single_claim_structured_snapshot_and_discussion(self):
        (self.home / 'reply').write_text(json.dumps(dict(reviewed=[0], findings=[FINDING, dict(FINDING, anchor='before:99', title='x' * 200)])))
        output = self.call('run', self.token, question='why?\n/exit\n')
        self.assertIn('Trigger. Fix.', output.stdout)
        self.assertFalse(self.input.exists())
        self.assertEqual(self.result()['state'], 'complete')
        a, b = self.result()['findings']
        self.assertEqual(a['anchor'], 'after:2')
        self.assertIsNone(b['anchor'])
        self.assertTrue(b['unplaced'])
        self.assertEqual(len(b['title']), 120)
        self.assertNotEqual(self.call('run', self.token, check=False).returncode, 0)
        self.assertEqual((self.home / 'calls').read_text().count('call'), 2)
        self.assertEqual(list(self.repo.iterdir()), [])
        self.assertEqual(self.folder.stat().st_mode & 0o077, 0)
        self.assertNotEqual(self.call('run', '../outside', check=False).returncode, 0)

    def test_invalid_or_incomplete_response_never_means_no_findings(self):
        for content in ['not JSON', '{"reviewed":[],"findings":[]}',
                        json.dumps(dict(reviewed=[0], findings=[dict(FINDING, file=5)])),
                        json.dumps(dict(reviewed=[0], findings=[dict(FINDING, severity='maybe')])),
                        json.dumps(dict(reviewed=[0], findings=[dict(FINDING, title='unsafe\x1b')]))]:
            with self.subTest(content=content):
                (self.home / 'reply').write_text(content)
                token = self.call('prepare').stdout.strip()
                folder = self.folder.parent / token
                shutil.copyfile(self.input, folder / 'input.json')
                self.call('run', token)
                result = json.loads((folder / 'result.json').read_text())
                self.assertEqual(result['state'], 'failed')
                self.assertNotIn('findings', result)

    def test_cancellation_during_review_does_not_report_success(self):
        (self.home / 'reply').write_text('delay')
        with subprocess.Popen([sys.executable, '-I', '-B', str(self.script), 'run', self.token], cwd=self.repo,
                              env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as process:
            for _ in range(100):
                if (self.home / 'calls').exists(): break
                time.sleep(0.03)
            self.call('cancel', self.token)
            process.communicate(timeout=5)
        self.assertEqual(self.result()['state'], 'failed')
        self.assertIn('cancelled', self.result()['error'])

    def test_slow_reader_gets_large_prompt_past_first_poll(self):
        (self.home / 'slow-reader').touch()
        data = json.loads(self.input.read_text())
        data[0]['diff'] += 'x' * 90000
        self.input.write_text(json.dumps(data))
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')

    def test_valid_zero_findings_and_discard(self):
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')
        self.assertEqual(self.result()['findings'], [])
        self.call('discard', self.token)
        self.assertFalse((self.folder / 'result.json').exists())

import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

SOURCE = Path(__file__).resolve().parents[1] / 'mods/herdr-watchdesk-git/review_task.py'
PROFILE = dict(model='trusted/model-v2', effort='high', instructions='Focus on PRIVATE_CONTEXT')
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
assert all(flag in sys.argv for flag in ['-nt','-nbt','-ne','-na','-nc','-ns','-np','--no-mcp','--no-session','--offline','--mode','rpc'])
assert 'FROZEN' not in str(sys.argv) and 'PRIVATE_CONTEXT' not in str(sys.argv)
assert not Path('.git').exists() and Path.cwd().name == 'watchdesk-independent'
def emit(**msg): print(json.dumps(msg),flush=True)
def respond(req,**data): emit(type='response',id=req['id'],command=req['type'],success=True,data=data)
first=json.loads(input())
model=dict(provider='trusted',id='model-v2',reasoning=True,thinkingLevelMap={'off':None,'max':'max'},headers={'key':'NEVER_EXPOSE'})
if first['type']=='get_available_models':
    respond(first,models=[model,dict(provider='plain',id='simple',reasoning=False),dict(provider='cloud',id='@cf/meta/v~1',reasoning=False)])
    sys.exit(0)
assert first['type']=='get_state'
for flag,value in [('--provider','trusted'),('--model','model-v2'),('--thinking','high')]: assert sys.argv[sys.argv.index(flag)+1]==value
if (Path.home() / 'wrong-model').exists(): model['id']='model-v3'
respond(first,model=model,thinkingLevel='medium' if (Path.home() / 'wrong-effort').exists() else 'high')
if (Path.home() / 'slow-reader').exists(): time.sleep(2)
req=json.loads(input())
assert req['type']=='prompt'
body=req['message']
assert 'FROZEN' in body and 'PRIVATE_CONTEXT' in body
if 'Discuss this frozen review' in body:
    review=json.loads(body.splitlines()[-1])
    assert review['question']=='Why #1?' and [f['number'] for f in review['findings']]==[1,2]
if (Path.home() / 'slow-reader').exists(): assert 'x'*90000 in body
with (Path.home() / 'calls').open('a') as f: print('call',file=f)
reply=(Path.home() / 'reply').read_text()
if reply=='delay': time.sleep(15)
respond(req,disposition='started')
if (Path.home() / 'retry').exists(): emit(type='message_end',message=dict(role='assistant',stopReason='error'))
emit(type='message_end',message=dict(role='assistant',content=[dict(type='text',text=reply)],stopReason='stop'))
emit(type='agent_settled',aborted=(Path.home() / 'abort').exists())
if (Path.home() / 'slow-close').exists(): time.sleep(5)
''')
        pi.chmod(0o700)
        self.token = self.call('prepare').stdout.strip()
        self.folder = self.home / 'app/cache/watchdesk-independent' / self.token
        self.input = self.folder / 'input.json'
        self.input.write_text(json.dumps(dict(reviewer=PROFILE, files=[dict(path='a.js', group='Unstaged', diff='FROZEN', lines=['after:2'])])))

    def call(self, *args, check=True, question=''):
        return subprocess.run([sys.executable, '-I', '-B', str(self.script), *args], cwd=self.repo,
                              env=self.env, input=question, text=True, capture_output=True, timeout=8, check=check)

    def result(self):
        return json.loads((self.folder / 'result.json').read_text())

    def batched(self, second_size=1):
        file = json.loads(self.input.read_text())['files'][0]
        batches = [[dict(file, index=0)], [dict(file, index=i, path=f'{i}.js') for i in range(1, second_size + 1)]]
        self.input.write_text(json.dumps(dict(reviewer=PROFILE, batches=batches)))
        (self.home / 'reply').write_text(json.dumps(dict(reviewed=[0], findings=[FINDING])))

    def test_batch_findings_use_global_ids_and_follow_up_uses_only_its_batch(self):
        self.batched()
        pi = self.home / '.pi/agent/bin/pi'
        pi.write_text(pi.read_text().replace("assert review['question']=='Why #1?' and [f['number'] for f in review['findings']]==[1,2]",
            "assert [f['number'] for f in review['findings']]==[2] and [f['index'] for f in review['changes']]==[1]"))
        self.call('run', self.token, question='Why #2?\n/exit\n')
        self.assertEqual([(f['id'], f['file']) for f in self.result()['findings']], [(0, 0), (1, 1)])
        self.assertEqual(len((self.home / 'calls').read_text().splitlines()), 3)

    def test_fenced_json_completes_all_batches_without_retries(self):
        self.batched()
        reply = self.home / 'reply'
        reply.write_text('  ```json\r\n' + reply.read_text() + '\r\n```\n')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')
        self.assertEqual([f['file'] for f in self.result()['findings']], [0, 1])
        self.assertEqual((self.home / 'calls').read_text().splitlines(), ['call', 'call'])

    def test_fenced_verification_validates_decisions_and_findings_together(self):
        payload = json.loads(self.input.read_text())
        payload['issues'] = [dict(number=2, path='a.js', detail='Boundary')]
        self.input.write_text(json.dumps(payload))
        decisions = [dict(number=2, status='resolved', detail='Fixed')]
        reply = json.dumps(dict(reviewed=[0], decisions=decisions, findings=[FINDING]))
        (self.home / 'reply').write_text(f'```\n{reply}\n```')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')
        self.assertEqual(self.result()['decisions'], decisions)
        self.assertEqual(self.result()['findings'][0]['title'], FINDING['title'])

    def test_review_format_errors_reject_extra_text_and_multiple_fences(self):
        block = '```json\n{"reviewed":[0],"findings":[]}\n```'
        for content in ['Here:\n' + block, block + '\n' + block, block + '\nmore', block[:-3], '```json\n{}\n```']:
            with self.subTest(content=content):
                (self.home / 'reply').write_text(content)
                token = self.call('prepare').stdout.strip()
                folder = self.folder.parent / token
                shutil.copyfile(self.input, folder / 'input.json')
                self.call('run', token)
                result = json.loads((folder / 'result.json').read_text())
                self.assertEqual(result['state'], 'failed')
                self.assertIn('Invalid reviewer response', result['error'])
                self.assertNotIn('findings', result)

    def test_incomplete_second_batch_never_publishes_partial_verdict(self):
        self.batched(2)
        output = self.call('run', self.token).stdout
        self.assertIn('1/2 batches validated', output)
        self.assertIn('Example', output)
        self.assertEqual(len((self.home / 'calls').read_text().splitlines()), 2)
        self.assertEqual(self.result()['state'], 'failed')
        self.assertNotIn('findings', self.result())

    def test_report_over_sidebar_budget_preserves_terminal_findings(self):
        self.batched()
        self.input.write_text(json.dumps(dict(json.loads(self.input.read_text()), reportBudget=100)))
        output = self.call('run', self.token).stdout
        self.assertIn('Example', output)
        self.assertEqual(self.result()['state'], 'failed')
        self.assertIn('sidebar limit', self.result()['error'])

    def test_cancel_between_batches_stops_before_next_request(self):
        self.batched()
        module = runpy.run_path(str(self.script))
        calls = []
        def ask(profile, prompt, folder):
            calls.append(prompt)
            (folder / 'cancel').touch()
            return json.dumps(dict(reviewed=[0], findings=[]))
        from unittest.mock import patch
        with patch.dict(module['run'].__globals__, ask=ask, report=lambda state: None), patch('sys.stdin.isatty', return_value=False):
            module['run'](self.folder)
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.result()['state'], 'failed')
        self.assertIn('cancelled', self.result()['error'])

    def test_catalog_contains_only_model_names_and_supported_levels(self):
        rows = json.loads(self.call('models').stdout)
        self.assertEqual(rows, [dict(model='cloud/@cf/meta/v~1', levels=['off']), dict(model='plain/simple', levels=['off']),
                                dict(model='trusted/model-v2', levels=['minimal', 'low', 'medium', 'high', 'max'])])
        self.assertFalse((self.home / 'calls').exists())

    def test_gui_path_uses_nvm_default_for_catalog_and_review(self):
        # Exclude the host's node even on systems that ship /usr/bin/node.
        self.env['PATH'] = str(self.home / 'empty-bin')
        pi = self.home / '.pi/agent/bin/pi'
        pi.write_text(pi.read_text().replace('/usr/bin/env python3', '/usr/bin/env node'))
        nvm = self.home / '.nvm'
        (nvm / 'alias').mkdir(parents=True)
        (nvm / 'alias/default').write_text('26.15.1\n')
        node = nvm / 'versions/node/v26.15.1/bin/node'
        node.parent.mkdir(parents=True)
        node.symlink_to(sys.executable)
        self.assertIn('trusted/model-v2', self.call('models').stdout)
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')

    def test_catalog_distinguishes_missing_launcher_from_failed_rpc(self):
        pi = self.home / '.pi/agent/bin/pi'
        pi.write_text('#!/bin/sh\nexit 127\n')
        self.assertEqual(self.call('models', check=False).returncode, 21)
        pi.unlink()
        self.assertEqual(self.call('models', check=False).returncode, 20)

    def native_fixture(self, runtime):
        shutil.copyfile(SOURCE.with_name('native_reviewers.py'), self.script.with_name('native_reviewers.py'))
        binary = self.home / '.local/bin' / runtime
        binary.parent.mkdir(parents=True)
        binary.write_text('#!' + sys.executable + '\n' + '''
import json, os, sys, time
from pathlib import Path
home = Path.home()
if '--input-format' in sys.argv:
    assert '--restricted' in sys.argv and '--no-session-persistence' in sys.argv
    assert sys.argv[sys.argv.index('--tools')+1] == '' and '--model' not in sys.argv
    request = json.loads(sys.stdin.read())
    assert request['type'] == 'control_request' and request['request'] == {'subtype': 'initialize'}
    rows = [dict(value='default', resolvedModel='claude-future-7', supportedEffortLevels=['high','max']),
            dict(value='opus', resolvedModel='claude-future-7'), dict(value='claude-small-9', supportsEffort=False),
            dict(value='--bad'), dict(value='claude-bad path')]
    if (home / 'slow-init').exists():
        (home / 'initializing').touch()
        time.sleep(15)
    if (home / 'empty').exists(): rows = []
    print(json.dumps(dict(type='control_response',response=dict(request_id=request['request_id'],subtype='success',
         response=dict(models=rows,account='SECRET_METADATA')))))
    sys.exit(0)
assert Path.cwd().parent.name == 'watchdesk-independent'
assert 'FROZEN' not in str(sys.argv) and 'PRIVATE_CONTEXT' not in str(sys.argv)
assert not any(k.startswith(('HC_', 'GIT_', 'PI_', 'CODEX_', 'CLAUDE_')) for k in os.environ)
body = sys.stdin.read()
assert 'FROZEN' in body and 'PRIVATE_CONTEXT' in body
args = sys.argv[1:]
(home / 'native-pid').write_text(str(os.getpid()))
if (home / 'delay').exists(): time.sleep(20)
reply = json.dumps(dict(reviewed=[0], findings=[]))
failed = (home / 'failed').exists()
if Path(sys.argv[0]).name == 'codex':
    assert '--ignore-user-config' in args and '--ephemeral' in args and '--no-subagents' in args
    assert args[args.index('--sandbox')+1] == 'read-only' and args[args.index('--web-search')+1] == 'disabled'
    assert 'shell_tool' in args and 'hooks' in args and 'plugins' in args
    print(json.dumps(dict(type='item.completed', item=dict(type='agent_message', text=reply))))
    if not failed: print(json.dumps(dict(type='turn.completed')))
else:
    assert '--restricted' in args and '--strict-mcp-config' in args and '--no-session-persistence' in args
    if args[args.index('--model')+1] != 'claude-future-7': assert '--effort' not in args
    assert args[args.index('--tools')+1] == '' and '--disable-slash-commands' in args
    print(json.dumps(dict(type='result', subtype='success', is_error=failed, result=reply, stop_reason='end_turn')))
''')
        binary.chmod(0o700)
        cache = self.home / '.codex/models_cache.json'
        cache.parent.mkdir()
        cache.write_text(json.dumps(dict(models=[dict(slug='fixture', visibility='list', supported_reasoning_levels=[dict(effort='high')])])))
        self.env.update(CODEX_HOME='other', CLAUDE_CONFIG_DIR='other')
        catalog = json.loads(self.call('models', runtime).stdout)['models']
        data = json.loads(self.input.read_text())
        data['reviewer'].update(runtime=runtime, model=catalog[0]['model'])
        self.input.write_text(json.dumps(data))

    def test_native_codex_review(self):
        self.native_fixture('codex')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')

    def test_native_claude_review(self):
        self.native_fixture('claude')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')

    def test_native_claude_discovery_deduplicates_and_filters_private_metadata(self):
        self.native_fixture('claude')
        raw = self.call('models', 'claude').stdout
        self.assertNotIn('SECRET_METADATA', raw)
        self.assertEqual(json.loads(raw)['models'], [dict(model='anthropic/claude-future-7', levels=['high','max']),
                                                       dict(model='anthropic/claude-small-9', levels=['default'])])
        self.assertFalse((self.home / 'native-pid').exists())
        (self.home / 'empty').touch()
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'failed')
        self.assertFalse((self.home / 'native-pid').exists())

    def test_cancel_during_claude_discovery_does_not_start_review(self):
        self.native_fixture('claude')
        (self.home / 'slow-init').touch()
        with subprocess.Popen([sys.executable, '-I', '-B', str(self.script), 'run', self.token], cwd=self.repo,
                              env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as process:
            for _ in range(100):
                if (self.home / 'initializing').exists(): break
                time.sleep(.03)
            self.assertTrue((self.home / 'initializing').exists())
            self.call('cancel', self.token)
            process.wait(timeout=3)
        self.assertIn('cancelled', self.result()['error'])
        self.assertFalse((self.home / 'native-pid').exists())

    def test_native_claude_custom_id_explicit_only_omits_effort(self):
        self.native_fixture('claude')
        data = json.loads(self.input.read_text())
        data['reviewer'].update(custom=True, model='anthropic/claude-personal-9', effort='default')
        self.input.write_text(json.dumps(data))
        (self.home / 'empty').touch()
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')

    def test_native_partial_result_is_not_clean(self):
        self.native_fixture('codex')
        (self.home / 'failed').touch()
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'failed')

    def test_native_withdrawn_model_never_sends(self):
        self.native_fixture('codex')
        (self.home / '.codex/models_cache.json').unlink()
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'failed')
        self.assertFalse((self.home / 'native-pid').exists())

    def test_native_supervisor_stops_cli_on_wrapper_loss(self):
        self.native_fixture('claude')
        (self.home / 'delay').touch()
        marker = self.home / 'native-pid'
        with subprocess.Popen([sys.executable, '-I', '-B', str(self.script), 'run', self.token], cwd=self.repo,
                              env=self.env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE) as process:
            try:
                for _ in range(100):
                    if marker.exists() and marker.stat().st_size: break
                    time.sleep(.04)
                pid = int(marker.read_text())
            finally:
                process.kill()
        for _ in range(100):
            try: os.kill(pid, 0)
            except ProcessLookupError: return
            time.sleep(.04)
        self.fail('Native CLI survived helper loss')

    def check_refused(self, marker):
        (self.home / marker).touch()
        self.call('run', self.token)
        self.assertIn('No diff sent', self.result()['error'])
        self.assertFalse((self.home / 'calls').exists())

    def test_fuzzy_resolution_rejected_before_prompt(self):
        self.check_refused('wrong-model')

    def test_effort_clamping_rejected_before_prompt(self):
        self.check_refused('wrong-effort')

    def test_pi_retry_and_delayed_shutdown_preserve_settled_result_without_resending(self):
        (self.home / 'retry').touch()
        (self.home / 'slow-close').touch()
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')
        self.assertEqual((self.home / 'calls').read_text().count('call'), 1)

    def test_abort_overrides_valid_result(self):
        (self.home / 'abort').touch()
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'failed')

    def test_single_claim_structured_snapshot_and_discussion(self):
        (self.home / 'reply').write_text(json.dumps(dict(reviewed=[0], findings=[dict(FINDING, decision='accepted', request='spoofed'), dict(FINDING, anchor='before:99', title='x' * 200)])))
        output = self.call('run', self.token, question='Why #1?\n/exit\n')
        self.assertIn('Trigger. Fix.', output.stdout)
        self.assertFalse(self.input.exists())
        self.assertEqual(self.result()['state'], 'complete')
        a, b = self.result()['findings']
        self.assertNotIn('decision', a)
        self.assertNotIn('request', a)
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
        data['files'][0]['diff'] += 'x' * 90000
        self.input.write_text(json.dumps(data))
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')

    def test_failed_followup_keeps_one_explicitly_historical_verdict(self):
        update = runpy.run_path(str(self.script))['discussion_verdict']
        successful = {'decisions': [{'status': 'resolved'}]}
        failed = update(successful, None)
        self.assertIn('No current verdict', failed['status'])
        self.assertEqual(failed['previous_verification_only'], successful)
        self.assertNotIn('decisions', failed)
        self.assertEqual(update(failed, None), failed)
        self.assertEqual(update(failed, successful), successful)

    def test_verification_requires_exact_coverage_and_reports_new_findings_separately(self):
        payload = json.loads(self.input.read_text())
        payload['issues'] = [dict(number=2, path='a.js', detail='Boundary'), dict(number=5, path='a.js', detail='Regression')]
        resolved = dict(number=2, status='resolved', detail='Fixed')
        unresolved = dict(number=5, status='unresolved', detail='Still present')
        for decisions in [[], [resolved], [resolved, resolved], [resolved, dict(unresolved, number=6)],
                          [resolved, dict(unresolved, status='maybe')], [resolved, unresolved]]:
            with self.subTest(decisions=decisions):
                token = self.call('prepare').stdout.strip()
                folder = self.folder.parent / token
                (folder / 'input.json').write_text(json.dumps(payload))
                (self.home / 'reply').write_text(json.dumps(dict(reviewed=[0], decisions=decisions, findings=[FINDING])))
                output = self.call('run', token)
                result = json.loads((folder / 'result.json').read_text())
                if decisions == [resolved, unresolved]:
                    self.assertEqual(result['state'], 'complete')
                    self.assertEqual(result['decisions'], decisions)
                    self.assertEqual(result['findings'][0]['path'], 'a.js')
                    self.assertIn('#5 UNRESOLVED', output.stdout)
                    self.assertIn('New #1', output.stdout)
                else:
                    self.assertEqual(result['state'], 'failed')
                    self.assertNotIn('decisions', result)

    def test_queued_check_can_be_cancelled_before_any_provider_request(self):
        token = self.call('prepare').stdout.strip()
        folder = self.folder.parent / token
        shutil.copyfile(self.input, folder / 'input.json')
        self.call('enqueue', self.token, token)
        self.assertEqual(json.loads((folder / 'result.json').read_text())['state'], 'queued')
        self.call('cancel', token)
        self.call('run', token)
        self.assertEqual(json.loads((folder / 'result.json').read_text())['state'], 'failed')
        self.assertFalse((self.home / 'calls').exists())

    def test_valid_zero_findings_and_discard(self):
        (self.home / 'reply').write_text('{"reviewed":[0],"findings":[]}')
        self.call('run', self.token)
        self.assertEqual(self.result()['state'], 'complete')
        self.assertEqual(self.result()['findings'], [])
        self.call('discard', self.token)
        self.assertFalse((self.folder / 'result.json').exists())

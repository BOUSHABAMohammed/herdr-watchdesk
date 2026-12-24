"""Trusted native adapters. No executable paths or flags come from presets or projects."""
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import tempfile
import time


class Native:
    @classmethod
    def executable(cls):
        for root in (Path.home() / '.local/bin', Path('/opt/homebrew/bin'), Path('/usr/local/bin')):
            binary = root / cls.command
            if binary.is_file() and os.access(binary, os.X_OK):
                return str(binary)
        raise RuntimeError(f'{cls.name} is not installed in a supported location.')


class Claude(Native):
    name, command = 'Claude Code', 'claude'
    notice = 'Restricted Claude Code · tools off. Model choices are CLI requests, not a login check.'

    @staticmethod
    def models():
        return [dict(model='anthropic/' + name, levels=levels) for name, levels in (
            ('claude-opus-5-6', ['low', 'medium', 'high', 'xhigh', 'max']),
            ('claude-sonnet-4-6', ['low', 'medium', 'high']))]

    @staticmethod
    def arguments(model, effort):
        return ['--print', '--restricted', '--tools', '', '--permission-mode', 'dontAsk',
                '--disable-slash-commands', '--strict-mcp-config', '--no-chrome', '--no-session-persistence',
                '--settings', '{"disableAllHooks":true}', '--model', model, '--effort', effort, '--output-format', 'json']

    @staticmethod
    def answer(text):
        row = json.loads(text)
        if (row.get('type') == 'result' and row.get('subtype') == 'success' and row.get('is_error') is False
                and row.get('stop_reason') in ('end_turn', 'stop_sequence') and not row.get('permission_denials')):
            return row.get('result')


class Codex(Native):
    name, command = 'Codex', 'codex'
    notice = 'Read-only Codex · shell and search disabled. Models from the local Codex cache; availability can change.'

    @staticmethod
    def models():
        source = Path.home() / '.codex/models_cache.json'
        if not source.is_file():
            return []
        rows = []
        for item in json.loads(source.read_text())['models']:
            slug = item.get('slug', '')
            if item.get('visibility') != 'list' or not re.fullmatch('[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}', slug):
                continue
            supported = {r['effort'] for r in item.get('supported_reasoning_levels', [])}
            levels = [v for v in ('minimal', 'low', 'medium', 'high', 'xhigh', 'max') if v in supported]
            if levels:
                rows.append(dict(model='openai/' + slug, levels=levels))
        return rows

    @staticmethod
    def arguments(model, effort):
        return ['--ask-for-approval', 'never', 'exec', '--ignore-user-config', '--ignore-rules', '--ephemeral',
                '--sandbox', 'read-only', '--skip-git-repo-check', '--web-search', 'disabled', '--no-subagents',
                '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'plugins', '--disable', 'hooks',
                '--disable', 'apps', '--disable', 'shell_snapshot', '--disable', 'memories',
                '-c', 'project_doc_max_bytes=0', '-c', 'model_reasoning_effort=' + json.dumps(effort),
                '--model', model, '--json', '-']

    @staticmethod
    def answer(text):
        messages, done = [], False
        for line in text.splitlines():
            row = json.loads(line)
            kind = row['type']
            if done or kind not in ('thread.started', 'turn.started', 'item.started', 'item.completed', 'turn.completed'):
                return None
            if kind.startswith('item.'):
                item = row['item']
                if item['type'] not in ('agent_message', 'reasoning'):
                    return None
                if kind == 'item.completed' and item['type'] == 'agent_message':
                    messages.append(item['text'])
            done = kind == 'turn.completed'
        if done and len(messages) == 1:
            return messages[0]


# Register only adapters with enforced read-only execution and a final-response parser.
ADAPTERS = {'claude': Claude, 'codex': Codex}


def catalog(runtime):
    adapter = ADAPTERS[runtime]
    try:
        adapter.executable()
        return dict(models=adapter.models(), notice=adapter.notice)
    except RuntimeError as error:
        return dict(models=[], notice=str(error))


def supervise(fd, command):
    # Only the Herdr wrapper has the pipe's write end. EOF also catches SIGKILL
    # or a crashed wrapper, where its Python finally blocks cannot run.
    deadline = time.monotonic() + 420
    if select.select([fd], [], [], 0)[0]:
        return 1
    with subprocess.Popen(command, start_new_session=True) as child:
        try:
            while child.poll() is None:
                if time.monotonic() >= deadline or select.select([fd], [], [], 0.15)[0]:
                    return 1
            return child.returncode
        finally:
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass


def ask(profile, prompt, cache, env, check):
    adapter = ADAPTERS[profile['runtime']]
    model, effort = profile['model'], profile['effort']
    if not any(m['model'] == model and effort in m['levels'] for m in adapter.models()):
        raise RuntimeError(f'{adapter.name} model or effort unavailable. Review settings. No diff sent.')
    args = [adapter.executable(), *adapter.arguments(model.split('/', 1)[1], effort)]
    # Keep CLI authentication in its normal location. Never inherit project overrides,
    # provider URLs, hooks, or arbitrary executable search paths from the terminal.
    keys = ('HOME', 'USER', 'TMPDIR', 'LANG', 'LC_ALL', 'LOGNAME', 'SHELL', 'TERM')
    child_env = {k: env[k] for k in keys if k in env}
    child_env['PATH'] = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin'
    check()
    with tempfile.TemporaryDirectory(dir=cache) as cwd, tempfile.TemporaryFile(dir=cwd) as source, tempfile.TemporaryFile(dir=cwd) as out:
        source.write(prompt.encode('utf-8'))
        source.seek(0)
        deadline = time.monotonic() + 420
        reader, writer = os.pipe()
        try:
            command = [sys.executable, '-I', '-B', str(Path(__file__).resolve()), str(reader), *args]
            child = subprocess.Popen(command, cwd=cwd, env=child_env, stdin=source, stdout=out,
                                     stderr=subprocess.DEVNULL, pass_fds=(reader,), start_new_session=True)
        except BaseException:
            os.close(writer)
            raise
        finally:
            os.close(reader)
        try:
            while child.poll() is None:
                check()
                if time.monotonic() >= deadline or out.tell() > 2000000:
                    raise RuntimeError(f'{adapter.name} timeout or output limit. No verdict.')
                time.sleep(0.15)
        finally:
            os.close(writer)
            child.wait(timeout=5)
        check()
        if child.returncode == 0 and out.tell() <= 2000000:
            out.seek(0)
            answer = adapter.answer(out.read().decode('utf-8'))
            if isinstance(answer, str) and answer.strip():
                return answer
    raise RuntimeError(f'{adapter.name} did not complete a restricted review. Check CLI version and login. No verdict.')


if __name__ == '__main__':
    sys.exit(supervise(int(sys.argv[1]), sys.argv[2:]))

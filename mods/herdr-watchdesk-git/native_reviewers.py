"""Trusted native adapters. No executable paths or flags come from presets or projects."""
import json
import os
import pwd
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import tempfile
import time


def native_env(env):
    # Use identical CLI login and settings for discovery and review.
    keys = ('HOME', 'USER', 'TMPDIR', 'LANG', 'LC_ALL', 'LOGNAME', 'SHELL', 'TERM')
    child_env = {k: env[k] for k in keys if k in env}
    # With no USER, Claude Code on macOS returns a reduced generic catalog.
    # Do not inject the login identity into a sandbox with a different HOME.
    if not child_env.get('USER'):
        try:
            account = pwd.getpwuid(os.getuid())
            if Path(account.pw_dir) == Path.home():
                child_env['USER'] = account.pw_name
        except KeyError:
            pass
    child_env['PATH'] = '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin'
    return child_env


class Native:
    @classmethod
    def models(cls, check=None):
        """Discover selectable IDs and efforts from the installed runtime, never a static list."""
        raise NotImplementedError

    @classmethod
    def accepts(cls, profile, check):
        return not profile.get('custom') and any(m['model'] == profile['model'] and profile['effort'] in m['levels']
                                                 for m in cls.models(check))

    @classmethod
    def executable(cls):
        for root in (Path.home() / '.local/bin', Path('/opt/homebrew/bin'), Path('/usr/local/bin')):
            binary = root / cls.command
            if binary.is_file() and os.access(binary, os.X_OK):
                return str(binary)
        raise RuntimeError(f'{cls.name} is not installed in a supported location.')


class Claude(Native):
    name, command = 'Claude Code', 'claude'
    notice = 'From Claude Code · tools off. Listed models may still have account or usage limits.'
    flags = ['--print', '--restricted', '--tools', '', '--permission-mode', 'dontAsk',
             '--disable-slash-commands', '--strict-mcp-config', '--no-chrome', '--no-session-persistence',
             '--settings', '{"disableAllHooks":true}']
    model_id = re.compile(r'claude-[a-zA-Z0-9][a-zA-Z0-9._-]{0,190}')

    @classmethod
    def models(cls, check=None):
        # SDK initialization only: no user message, repository context or inference.
        args = [cls.executable(), *cls.flags, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
        request = dict(type='control_request', request_id='watchdesk-models', request=dict(subtype='initialize'))
        try:
            with tempfile.TemporaryDirectory() as cwd, subprocess.Popen(
                    args, cwd=cwd, env=native_env(os.environ), stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as child:
                data = (json.dumps(request) + '\n').encode()
                deadline = time.monotonic() + 15
                try:
                    while True:
                        if check:
                            check()
                        try:
                            output, _ = child.communicate(data, timeout=0.25)
                            break
                        except subprocess.TimeoutExpired:
                            if time.monotonic() >= deadline:
                                raise
                            data = None  # resume reading, never repeat initialize
                finally:
                    if child.poll() is None:
                        child.kill()
                if child.returncode:
                    raise ValueError('Claude initialization failed')
            for line in output.splitlines():
                event = json.loads(line)
                if event.get('type') != 'control_response':
                    continue
                reply = event['response']
                if reply.get('request_id') == request['request_id'] and reply.get('subtype') == 'success':
                    return cls.choices(reply['response']['models'])
        except (ValueError, OSError, subprocess.SubprocessError, KeyError, TypeError, AttributeError):
            pass
        raise RuntimeError('Claude Code discovery failed. Reload models or enter a custom model ID.')

    @classmethod
    def choices(cls, models):
        # Resolve aliases once so saved presets cannot drift when the CLI default changes.
        rows = {}
        for item in models:
            slug = item.get('resolvedModel') or item.get('value')
            if not isinstance(slug, str) or not cls.model_id.fullmatch(slug):
                continue
            advertised = item.get('supportedEffortLevels')
            if not isinstance(advertised, list):
                advertised = []
            levels = [v for v in ('low', 'medium', 'high', 'xhigh', 'max') if v in advertised]
            if item.get('supportsEffort') is False or not levels:
                levels = ['default']
            if slug not in rows or rows[slug]['levels'] == ['default']:
                rows[slug] = dict(model='anthropic/' + slug, levels=levels)
        return list(rows.values())

    @classmethod
    def accepts(cls, profile, check):
        if profile.get('custom'):
            provider, _, slug = profile['model'].partition('/')
            return provider == 'anthropic' and cls.model_id.fullmatch(slug) and profile['effort'] == 'default'
        return super().accepts(profile, check)

    @classmethod
    def arguments(cls, model, effort):
        args = [*cls.flags, '--model', model, '--output-format', 'json']
        if effort != 'default':
            args.extend(['--effort', effort])
        return args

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
    def models(check=None):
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
    check()
    if not adapter.accepts(profile, check):
        raise RuntimeError(f'{adapter.name} model or effort unavailable. Review settings. No diff sent.')
    args = [adapter.executable(), *adapter.arguments(model.split('/', 1)[1], effort)]
    child_env = native_env(env)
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

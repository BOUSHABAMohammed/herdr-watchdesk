"""One local Pi request. Never pass the review text through the process list."""
import json
import os
from pathlib import Path
import re
import secrets
import socket
import stat
import sys
import time


def private(path, kind):
    info = path.lstat()
    if not kind(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('Unsafe Pi endpoint.')


def outbox():
    folder = Path(__file__).resolve().parents[2] / 'cache/watchdesk-pi-outbox'
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    private(folder, stat.S_ISDIR)
    return folder


def take(token):
    if not re.fullmatch('[0-9a-f]{48}', token):
        raise ValueError('Invalid request ID')
    path = outbox() / token
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), 'rb') as file:
        path.unlink()
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink or info.st_size > 24000:
            raise ValueError('Invalid request')
        os.fchmod(file.fileno(), 0o600)
        return json.load(file)


def request(payload):
    pid = payload['pid']
    if sys.platform != 'darwin' or type(pid) is not int or pid <= 1:
        raise ValueError('Unsupported Pi endpoint.')
    directory = Path.home() / '.cache/watchdesk-pi'
    path = directory / f'{pid}.sock'
    private(directory, stat.S_ISDIR)
    private(path, stat.S_ISSOCK)
    payload['root'] = os.path.realpath(os.getcwd())
    with socket.socket(socket.AF_UNIX) as channel:
        channel.settimeout(10)
        channel.connect(str(path))
        if channel.getsockopt(0, 2) != pid:  # SOL_LOCAL, LOCAL_PEERPID
            raise ValueError('Pi process changed.')
        data = (json.dumps(payload, ensure_ascii=False) + '\n').encode()
        try:
            channel.sendall(data)
            reply = channel.makefile('rb').readline(32768 if payload.get('action') == 'reply' else 8192)
            if reply.endswith(b'\n'):
                return json.loads(reply)
        except (OSError, ValueError):
            pass
        return {'status': 'unknown'}


def run(action, value):
    if action in ('completion', 'reply'):
        payload = json.loads(value)
        payload['action'] = action
        return request(payload)
    if action == 'probe':
        payload = json.loads(value)
        payload['action'] = 'probe'
        reply = request(payload)
        if reply.get('status') == 'ready':
            # Remove abandoned transfers only from our private outbox.
            for entry in outbox().iterdir():
                try:
                    if re.fullmatch('[0-9a-f]{48}', entry.name) and entry.lstat().st_mtime < time.time() - 600:
                        entry.unlink()
                except FileNotFoundError:
                    pass
            reply['ticket'] = secrets.token_hex(24)
        return reply
    payload = take(value)
    if action != 'send' or payload.get('action') != 'send':
        raise ValueError('Cancelled')
    return request(payload)


if __name__ == '__main__':
    try:
        response = run(*sys.argv[1:])
    except Exception:
        response = {'status': 'refused', 'error': 'Could not reach this Pi session. Recheck.'}
    print(json.dumps(response))

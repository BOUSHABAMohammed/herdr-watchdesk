"""Check post-images and optionally freeze just the approved paths outside Git."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import uuid

CACHE = Path(__file__).resolve().parents[2] / 'cache/watchdesk-verifications'
LIMIT = 8 * 1024 * 1024
ENV = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
ENV.update(GIT_NO_LAZY_FETCH='1', GIT_OPTIONAL_LOCKS='0', GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull)


def read(path, limit=LIMIT):
    parts = path.split('/')
    if any(p in ('', '.', '..') or p.casefold() == '.git' for p in parts):
        raise ValueError('Unsafe path')
    directory = os.open('.', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        entry = os.stat(parts[-1], dir_fd=directory, follow_symlinks=False)
        if not stat.S_ISREG(entry.st_mode) or entry.st_size > limit:
            raise ValueError('Unsupported file')
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return None, None, None
    finally:
        os.close(directory)
    with os.fdopen(fd, 'rb') as source:
        before = os.fstat(fd)
        if not os.path.samestat(entry, before) or not stat.S_ISREG(before.st_mode) or before.st_size > limit:
            raise ValueError('Unsupported file')
        content = source.read(limit + 1)
        after = os.stat(path, follow_symlinks=False)
        if not os.path.samestat(before, after) or before.st_ctime_ns != after.st_ctime_ns or len(content) != before.st_size:
            raise ValueError('File changed')
        return content, '100755' if before.st_mode & stat.S_IXUSR else '100644', after.st_ctime_ns // 1000000


def plain_blobs(paths):
    # Poll only. Never open symlink targets or apply filters here. Report no
    # match for CRLF (core.autocrlf), large files, races and special files.
    result = []
    remaining = LIMIT
    for path in paths:
        result.append(None)
        if remaining <= 0:
            break
        try:
            data, mode, _ = read(path, remaining)
        except (OSError, ValueError):
            continue
        if data is None:
            continue
        remaining -= len(data)
        if b'\r\n' in data:
            continue
        blob = b'blob %d\0' % len(data) + data
        result[-1] = [mode, hashlib.sha1(blob).hexdigest(), hashlib.sha256(blob).hexdigest()]
    return result


def capture(checks):
    files = {}
    size = 0
    for f in checks:
        path = f['path']
        data, mode, stamp = read(path)
        if data is None:
            if f['oid'] not in ('0' * 40, '0' * 64):
                raise ValueError('Missing file')
        else:
            size += len(data)
            if size > LIMIT:
                raise ValueError('Too large')
            oid = subprocess.check_output(['git', 'hash-object', '--stdin'], input=data, timeout=5, env=ENV).decode().strip()
            if mode != f['mode'] or oid != f['oid']:
                raise ValueError('File changed')
        files[path] = (data, mode, stamp)
    if not files:
        raise ValueError('No paths')
    return files


def private(directory):
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError('Unsafe directory')


def save(files):
    private(CACHE)
    key = uuid.uuid4().hex
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        rows = []
        for i, (path, (data, mode, _)) in enumerate(files.items()):
            if data is not None:
                (Path(temp) / str(i)).write_bytes(data)
            rows.append(dict(path=path, mode=mode))
        (Path(temp) / 'index').write_text(json.dumps(dict(root=str(Path.cwd()), files=rows)))
        os.rename(temp, CACHE / key)
    return key


def delta(directory, before, after):
    names = []
    for name, (data, mode) in zip(['before', 'after'], [before, after]):
        if data is None:
            names.append('/dev/null')
            continue
        if b'\0' in data:
            raise ValueError('Binary file')
        path = directory / name
        path.write_bytes(data)
        path.chmod(int(mode[-3:], 8) & 0o700)
        names.append(name)
    if before == after:
        return ''
    result = subprocess.run(['git', 'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--no-color', '--full-index', '-U5', '--', *names],
                            cwd=directory, capture_output=True, timeout=8, env=ENV)
    if result.returncode != 1 or not result.stdout.startswith(b'diff --git '):
        raise ValueError('Incomplete diff')
    return result.stdout.decode('utf-8')


def compare(folder, files):
    rows, states = [], []
    size = 0
    with tempfile.TemporaryDirectory(dir=CACHE) as temp:
        for i, f in enumerate(files):
            before = (folder / str(i)).read_bytes() if f['mode'] else None
            now = read(f['path'])
            size += len(now[0] or b'')
            if size > LIMIT:
                raise ValueError('Too large')
            diff = delta(Path(temp), (before, f['mode']), now[:2])
            rows.append(dict(path=f['path'], group='Correction', diff=diff, changedAt=now[2]))
            states.append(now)
    if any(read(f['path']) != s for f, s in zip(files, states)):
        raise ValueError('Unstable snapshot')
    digest = hashlib.sha256(json.dumps([(r['path'], r['diff']) for r in rows]).encode()).hexdigest()
    return dict(files=rows, digest=digest)


def main(arg, action='check'):
    os.umask(0o077)
    if action == 'plain-blobs':
        print(json.dumps(plain_blobs(json.loads(arg))))
        return
    if action == 'check':
        capture(json.loads(arg))
        return
    root = Path.cwd()
    if root == CACHE.resolve() or root in CACHE.resolve().parents:
        raise ValueError('Cache inside worktree')
    CACHE.mkdir(mode=0o700, parents=True, exist_ok=True)
    private(CACHE)
    if action == 'save':
        print(save(capture(json.loads(arg))))
        return
    if not re.fullmatch('[a-f0-9]{32}', arg):
        raise ValueError('Invalid baseline')
    folder = CACHE / arg
    private(folder)
    index = json.loads((folder / 'index').read_text())
    if index['root'] != str(root):
        raise ValueError('Wrong worktree')
    if action == 'compare':
        print(json.dumps(compare(folder, index['files'])))
    elif action == 'discard':
        shutil.rmtree(folder)
    else:
        raise ValueError('Invalid action')


if __name__ == '__main__':
    try:
        main(*sys.argv[1:])
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit(1)

"""Local-only review snapshots. Only the cache gets an index or new Git objects."""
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


LIMIT = 32 * 1024 * 1024
ENV = {k: v for k, v in os.environ.items() if not k.startswith('GIT_')}
# Read source status with the user's ignore settings. Private indexes must not run
# global filters or inherit template/hook configuration from the user's repository.
ENV.update(GIT_OPTIONAL_LOCKS='0', GIT_NO_LAZY_FETCH='1', LC_ALL='C')
PRIVATE = dict(ENV, GIT_CONFIG_NOSYSTEM='1', GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM='1')


def git(*args, env=ENV, stdin=b''):
    result = subprocess.run(['git', '--literal-pathspecs', '-c', 'core.fsmonitor=false',
                             '-c', 'diff.suppressBlankEmpty=false', '-c', 'core.hooksPath=/dev/null', *args], env=env, input=stdin,
                            capture_output=True, timeout=12)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors='replace').strip()[:500] or 'Git read failed')
    return result.stdout


def identity():
    root = Path(os.fsdecode(git('rev-parse', '--show-toplevel')[:-1]))
    if root != Path.cwd():
        raise ValueError('Reopen the worktree before reviewing.')
    status = git('status', '--porcelain=v2', '--branch', '--no-ahead-behind', '-z',
                 '--untracked-files=no').split(b'\0')
    branch = next(line[14:].decode() for line in status if line.startswith(b'# branch.head '))
    head = next(line[13:].decode() for line in status if line.startswith(b'# branch.oid '))
    return branch, head


def changes():
    records = git('status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all')
    paths, present = set(), set()
    size = 0
    for entry in records.split(b'\0'):
        if not entry:
            continue
        if entry[:2] in (b'UU', b'DD', b'AA', b'AU', b'UA', b'DU', b'UD'):
            raise ValueError('Resolve conflicts before taking a checkpoint.')
        path = entry[3:]
        paths.add(path)
        if len(paths) > 2000:
            raise ValueError('Checkpoint limit: 2,000 changed paths.')
        # Remove tracked deletions from the private index even if the old path now
        # points into a symlink or is ignored. A separate ?? record can re-add it.
        if b'D' in entry[:2]:
            continue
        try:
            info = os.lstat(path)
        except (FileNotFoundError, NotADirectoryError):
            continue
        if not (stat.S_ISREG(info.st_mode) or stat.S_ISLNK(info.st_mode)):
            raise ValueError('Nested repositories and special files are not supported.')
        present.add(path)
        size += info.st_size
        if size > LIMIT:
            raise ValueError('Checkpoint limit: 32 MiB or 2,000 changed paths.')
    if present:
        attrs = git('check-attr', '-z', '--stdin', 'filter', stdin=nul(present)).split(b'\0')
        if any(v not in (b'unspecified', b'unset') for v in attrs[2::3]):
            raise ValueError('Changed files with Git clean filters (including LFS) cannot be checkpointed.')
    return paths, present


def nul(paths):
    return b'\0'.join(paths) + b'\0'


def build(directory, head, alternate=None):
    # Explicit independent GIT_DIR and object store: even linked worktree indexes stay untouched.
    objects = os.path.realpath(os.fsdecode(git('rev-parse', '--git-path', 'objects')[:-1]))
    fmt = git('rev-parse', '--show-object-format').decode().strip()
    git('init', '-q', '--bare', '--template=', '--object-format=' + fmt, str(directory), env=PRIVATE)
    stores = [objects] + ([str(alternate / 'objects')] if alternate else [])
    if any(os.pathsep in path for path in stores):
        raise ValueError('Unsupported Git object directory name.')
    env = dict(PRIVATE, GIT_DIR=str(directory), GIT_WORK_TREE=str(Path.cwd()),
               GIT_ALTERNATE_OBJECT_DIRECTORIES=os.pathsep.join(stores))
    if head != '(initial)':
        git('read-tree', head, env=env)
    paths, present = changes()
    if paths - present:
        git('update-index', '--force-remove', '-z', '--stdin', env=env, stdin=nul(paths - present))
    if present:
        # Keep original indexed blobs visible: Git's automatic EOL policy checks them.
        attrs = Path(os.fsdecode(git('rev-parse', '--git-path', 'info/attributes')[:-1]))
        if attrs.is_file():
            (directory / 'info').mkdir(exist_ok=True)
            shutil.copyfile(attrs, directory / 'info/attributes')
        settings = [('core.autocrlf', 'false'), ('core.eol', 'native')]
        custom = os.fsdecode(git('config', '--path', '--default', '', '--get', 'core.attributesFile')[:-1])
        for i, (key, default) in enumerate(settings):
            value = git('config', '--default', default, '--get', key)
            env[f'GIT_CONFIG_KEY_{i}'] = key
            env[f'GIT_CONFIG_VALUE_{i}'] = value.decode().strip()
        if custom:
            env['GIT_CONFIG_KEY_2'] = 'core.attributesFile'
            env['GIT_CONFIG_VALUE_2'] = os.path.abspath(custom)
        env['GIT_CONFIG_COUNT'] = '3' if custom else '2'
        git('update-index', '--add', '--replace', '-z', '--stdin', env=env, stdin=nul(present))
    tree = git('write-tree', env=env).decode().strip()
    if alternate is None:
        # A dropped stash may have supplied even the root or intermediate trees.
        # Preserve those and changed blobs, without copying unchanged source files.
        borrowed = {tree}
        for entry in git('ls-tree', '-rtz', tree, env=env).split(b'\0'):
            info, _, path = entry.partition(b'\t')
            if not path:
                continue
            _, kind, digest = info.split()
            if kind == b'tree' or (kind == b'blob' and path in present):
                borrowed.add(digest.decode())
        borrowed = {oid for oid in borrowed if not (directory / 'objects' / oid[:2] / oid[2:]).is_file()}
        if borrowed:
            prefix = directory / 'objects/pack/pack'
            git('pack-objects', '-q', str(prefix), env=env, stdin=('\n'.join(sorted(borrowed)) + '\n').encode())
    # Never let diff-tree substitute a stat-matching worktree file for an object.
    env['GIT_INDEX_FILE'] = str(directory / 'empty-index')
    return tree, env


def run(cache, action, space, branch, token='', path='', context='0', code=''):
    os.umask(0o077)
    cache = cache.resolve()
    root = Path.cwd()
    if root == cache or root in cache.parents or cache in root.parents:
        raise ValueError('The checkpoint cache must be outside the worktree.')
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    owner = {'root': str(root), 'space': space, 'branch': branch}
    if action == 'save':
        current, head = identity()
        if current != branch:
            raise ValueError('Branch changed. Refresh Git.')
        token = uuid.uuid4().hex
        directory = cache / token
        with tempfile.TemporaryDirectory(dir=cache) as temp:
            tree, _ = build(Path(temp), head)
            if identity() != (branch, head):
                raise ValueError('HEAD changed while saving. Try again.')
            (Path(temp) / 'checkpoint.json').write_text(json.dumps(dict(owner, tree=tree)))
            os.rename(temp, directory)
        return token.encode()
    if not re.fullmatch('[0-9a-f]{32}', token):
        raise ValueError('Invalid checkpoint ID.')
    directory = cache / token
    if directory.is_symlink():
        raise ValueError('Invalid checkpoint folder.')
    metadata = directory / 'checkpoint.json'
    if not metadata.is_file():
        if action == 'clear':
            return b''
        raise ValueError('Checkpoint missing. Clear it and save a new one.')
    saved = json.loads(metadata.read_text())
    tree = saved.pop('tree')
    if saved != owner or not re.fullmatch('[0-9a-f]{40,64}', tree):
        raise ValueError('Checkpoint belongs to another worktree, branch or space.')
    if action == 'clear':
        shutil.rmtree(directory)
        return b''
    current, head = identity()
    if current != branch:
        raise ValueError('Branch changed. Reopen Git.')
    with tempfile.TemporaryDirectory(dir=cache) as temp:
        now, env = build(Path(temp), head, directory)
        if identity() != (branch, head):
            raise ValueError('HEAD changed during comparison. Refresh Git.')
        args = ['diff-tree', '-r', '--no-commit-id', '--no-ext-diff', '--no-textconv', '--no-renames']
        if action == 'list':
            return git(*args, '--raw', '--no-abbrev', '--numstat', '-z', tree, now, '--', env=env)
        if action == 'patch' and path and context in ('0', '5', '1000000'):
            diff_filter = ['--diff-filter=' + code] if code in ('A', 'D') else []
            return git(*args, *diff_filter, '-p', '--full-index', '--unified=' + context, tree, now, '--', path, env=env)
        raise ValueError('Invalid checkpoint request.')


if __name__ == '__main__':
    try:
        sys.stdout.buffer.write(run(Path(__file__).resolve().parents[2] / 'cache/watchdesk-checkpoints', *sys.argv[1:]))
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(error, file=sys.stderr)
        sys.exit(1)

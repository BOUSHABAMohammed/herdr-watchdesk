"""Local whole-file commits. No shell, inferred push destination or automatic retries."""
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import time


def git(*args, optional=False, literal=True):
    # Git exports --literal-pathspecs to hooks, where globs such as '*.js' would
    # then match nothing. Commands that run hooks must pass literal=False.
    env = {**os.environ, 'GIT_TERMINAL_PROMPT': '0'}
    if not literal:
        env.pop('GIT_LITERAL_PATHSPECS', None)
    command = ['git', *(['--literal-pathspecs'] if literal else []), '--no-optional-locks', *args]
    if args[0] in ('commit', 'push'):
        # A background hook can keep pipes open after Git exits. Wait for Git only;
        # neither caller uses stdout. Read a bounded snapshot without moving the writer's offset.
        with tempfile.TemporaryFile() as errors:
            r = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=errors, env=env)
            if r.returncode:
                detail = os.pread(errors.fileno(), 65536, 0).decode(errors='replace').strip()
                raise ValueError(detail or 'Git refused the operation.')
            return ''
    r = subprocess.run(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    if r.returncode and not (optional and r.returncode == 1):
        raise ValueError(r.stderr.decode(errors='replace').strip() or 'Git refused the operation.')
    return r.stdout.decode().removesuffix('\n')


def validate(scope):
    if not os.path.samefile(git('rev-parse', '--show-toplevel'), scope['cwd']):
        raise ValueError('Worktree changed.')
    if git('symbolic-ref', '--quiet', 'HEAD') != 'refs/heads/' + scope['branch']:
        raise ValueError('Branch changed.')
    head = git('rev-parse', '--verify', '--quiet', 'HEAD', optional=True) or '(initial)'
    if head != scope['head']:
        raise ValueError('HEAD changed. Select files again.')
    for name in ('MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply', 'sequencer'):
        if Path(git('rev-parse', '--git-path', name)).exists():
            raise ValueError('Finish the current Git operation first.')
    if git('ls-files', '-u', '-z'):
        raise ValueError('Resolve conflicts before committing.')


def validate_paths(paths):
    if not paths or len(paths) != len(set(paths)):
        raise ValueError('Select distinct changed files.')
    for path in paths:
        if not path or Path(path).is_absolute() or '..' in Path(path).parts or str(Path(path)) != path or path == '.':
            raise ValueError('Invalid path.')
    if len(paths) == 2 and paths[0].casefold() == paths[1].casefold():
        raise ValueError('Commit case-only renames in the terminal.')


def status_records(paths):
    return git('status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '-z', '--', *paths)


def index_records(paths):
    return git('ls-files', '--stage', '-z', '--', *paths)


def net_paths(paths):
    if git('rev-parse', '--verify', '--quiet', 'HEAD', optional=True):
        return git('diff', '--no-ext-diff', '--no-textconv', '--name-only', '--no-renames', '-z', 'HEAD', '--', *paths)
    return None


def bulk_inputs(groups):
    # Isolate ambiguous pathspecs without sending hundreds of unrelated files
    # through the single-file fallback. Small ambiguous groups use it directly.
    result = partition_inputs(groups)
    if result is not None:
        return result
    if len(groups) <= 4:
        return {}
    mid = len(groups) // 2
    return {**bulk_inputs(groups[:mid]), **bulk_inputs(groups[mid:])}


def partition_inputs(groups):
    # Only partition exact, independent literal paths. Git can also match a
    # directory's descendants; never attribute those records to a single file.
    owners = {}
    for group in groups:
        try:
            validate_paths(group)
        except ValueError:
            continue
        for path in group:
            if path in owners:
                return None
            owners[path] = tuple(group)
    if len(owners) < 2:
        return {}
    if any(str(parent) in owners for p in owners for parent in Path(p).parents):
        return None
    try:
        ordered = sorted(owners)
        records = status_records(ordered)
        index = index_records(ordered)
        net = net_paths(ordered)
    except (ValueError, OSError):
        return None
    # Preserve Git's order within rename pairs, including each NUL terminator.
    result = {group: ['', '', None if net is None else ''] for group in owners.values()}
    for column, raw in enumerate((records, index, net)):
        if not raw:
            continue
        for entry in raw.removesuffix('\0').split('\0'):
            if column == 0:
                path = entry[3:]
            elif column == 1:
                path = entry.partition('\t')[2]
            else:
                path = entry
            if path not in owners:
                return None
            result[owners[path]][column] += entry + '\0'
    return result


def fingerprint(paths, inputs=None, expected=None, algorithm=None):
    validate_paths(paths)
    records = inputs[0] if inputs is not None else status_records(paths)
    changes = {}
    for entry in records.rstrip('\0').split('\0'):
        path = entry[3:]
        if path in changes or (entry.startswith('D ') and os.path.lexists(path)):
            raise ValueError('A staged removal has a replacement file. Resolve it separately.')
        changes[path] = entry[:2]
    if set(changes) != set(paths):
        raise ValueError('Paths changed or contain a nested repository. Refresh Git.')
    index = inputs[1] if inputs is not None else index_records(paths)
    for entry in index.split('\0'):
        if entry and (entry.startswith('160000 ') or entry.partition('\t')[2] not in paths):
            raise ValueError('Review submodules and directory replacements separately.')
    net = inputs[2] if inputs is not None else net_paths(paths)
    if net is not None:
        if set(net.split('\0')) - {''} != {p for p, xy in changes.items() if xy != '??'}:
            raise ValueError('No net working change for a selected path. Review the index separately.')
    digest = hashlib.sha256((records + index).encode())
    for path in paths:
        p = Path(path)
        if any(parent.is_symlink() for parent in p.parents):
            raise ValueError('Path now crosses a symbolic link.')
        try:
            info = p.lstat()
        except FileNotFoundError:
            digest.update(b'deleted\0')
            continue
        digest.update(f'{info.st_mode}:{info.st_size}:'.encode())
        # For Commit and Push derive the expected tree from the very same bytes
        # as the selection token. The index may still contain a different version.
        blob = hashlib.new(algorithm) if expected is not None else None
        if stat.S_ISLNK(info.st_mode):
            mode = '120000'
            link = os.readlink(os.fsencode(path))
            digest.update(link)
            if blob:
                blob.update(f'blob {len(link)}\0'.encode() + link)
        elif stat.S_ISREG(info.st_mode):
            mode = '100755' if info.st_mode & stat.S_IXUSR else '100644'
            if blob:
                blob.update(f'blob {info.st_size}\0'.encode())
            with p.open('rb') as source:
                for block in iter(lambda: source.read(1024 * 1024), b''):
                    digest.update(block)
                    if blob:
                        blob.update(block)
        else:
            raise ValueError('Only regular files and symbolic links can be committed here.')
        if blob:
            expected[path] = (mode, blob.hexdigest())
    return digest.hexdigest(), [p for p, xy in changes.items() if xy == '??']


def config_values(key):
    raw = git('config', '--null', '--get-all', key, optional=True)
    return raw.split('\0')[:-1]


def destination(scope):
    # The explicit SHA:ref push below bypasses Git's default destination rules.
    # Support only a single, same-name upstream with no conflicting overrides.
    name = scope['branch']
    ref = 'refs/heads/' + name
    upstream = git('for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', ref)
    remote, _, branch = upstream.partition('\0')
    if not remote or remote == '.' or remote.startswith('-') or not branch.startswith('refs/heads/'):
        raise ValueError('Commit locally and set a same-name tracking branch before pushing.')
    if branch != ref or config_values(f'branch.{name}.merge') != [ref]:
        raise ValueError('Upstream names a different branch or multiple branches. Commit locally and push in the terminal.')
    preferred = config_values(f'branch.{name}.pushRemote') or config_values('remote.pushDefault')
    if preferred and preferred != [remote]:
        raise ValueError('Configured push remote differs from the upstream. Commit locally and push in the terminal.')
    mode = git('config', '--get', 'push.default', optional=True)
    if mode not in ('', 'simple', 'upstream', 'tracking', 'current') or config_values(f'remote.{remote}.push'):
        raise ValueError('Custom push rules require a terminal push. Commit locally instead.')
    urls = git('remote', 'get-url', '--push', '--all', remote).splitlines()
    if len(urls) != 1 or git('config', '--bool', '--get', f'remote.{remote}.mirror', optional=True) == 'true':
        raise ValueError('Use a single non-mirror push destination.')
    fetch = git('remote', 'get-url', remote)
    return {'remote': remote, 'ref': branch, 'urlId': hashlib.sha256(urls[0].encode()).hexdigest(),
            'separatePushUrl': urls[0] != fetch}


def preflight_tree(expected, head):
    regular = [path for path, (mode, _) in expected.items() if mode != '120000']
    if not regular:
        return
    # Do not run extra custom clean filters just to verify a push. For ordinary
    # files compare Git's would-be blob (including CRLF conversion) to raw bytes.
    attrs = git('check-attr', '-z', 'filter', '--', *regular).split('\0')[2::3]
    if len(attrs) != len(regular) or any(value not in ('unset', 'unspecified') for value in attrs):
        raise ValueError('Selected files use a Git filter. Commit locally and review before pushing.')
    if git('hash-object', '--', *regular).splitlines() != [expected[path][1] for path in regular]:
        raise ValueError('Git would store different bytes. Check normalization or changes; commit locally instead.')
    if git('config', '--get', '--bool', 'core.fileMode', optional=True) == 'false':
        # commit --only starts its temporary index at HEAD, not the user's index.
        prior = committed_entries(head, regular)
        for path in regular:
            mode = prior.get(path, ('100644',))[0]
            expected[path] = ('100755' if mode == '100755' else '100644', expected[path][1])


def run(action, scope, selected, message='', target=None):
    validate(scope)
    if action == 'select':
        return fingerprint(selected)[0]
    if action == 'selectMany':
        # Selection is read-only. Reuse the exact single-file and rename checks;
        # never turn a directory or an unvalidated path into a commit pathspec.
        inputs = bulk_inputs(selected)
        results = []
        for paths in selected:
            try:
                raw = inputs.get(tuple(paths))
                results.append({'token': fingerprint(paths, raw)[0]})
            except (ValueError, OSError) as error:
                results.append({'error': str(error)[:240]})
        validate(scope)
        return results
    if action == 'destination':
        return destination(scope)
    if action == 'push':
        if not target or destination(scope) != target:
            raise ValueError('Push destination changed.')
        git('push', '--no-follow-tags', '--recurse-submodules=no', '--', target['remote'], scope['head'] + ':' + target['ref'],
            literal=False)
        return 'Pushed'
    if action != 'commit' or not selected or not message.strip():
        raise ValueError('Select files and enter a commit message.')
    # Reserve time for hooks and Git itself. A slow bulk recheck must stop
    # before intent-to-add rather than consume the host's entire 180s timeout.
    deadline = time.monotonic() + 90
    paths, fresh = [], []
    expected = {} if target else None
    # A push always has an existing, validated HEAD.
    algorithm = {40: 'sha1', 64: 'sha256'}.get(len(scope['head'])) if target else None
    if target and not algorithm:
        raise ValueError('Cannot verify Git object format. Commit locally instead.')
    for item in selected:
        token, new = fingerprint(item['paths'], expected=expected, algorithm=algorithm)
        if time.monotonic() >= deadline:
            raise ValueError('Checking files took too long. Commit smaller groups instead.')
        if token != item['token']:
            raise ValueError('Selected files changed. Reselect them before committing.')
        paths.extend(item['paths'])
        fresh.extend(new)
    if len(paths) != len(set(paths)):
        raise ValueError('Overlapping paths. Refresh Git.')
    if target:
        if destination(scope) != target:
            raise ValueError('Push destination changed.')
        preflight_tree(expected, scope['head'])
        if time.monotonic() >= deadline:
            raise ValueError('Checking files took too long. Commit smaller groups instead.')
    validate(scope)
    # Anything after this boundary may have written to Git, including on timeout.
    try:
        return commit(scope, paths, fresh, message, expected)
    except Exception as error:
        raise UnconfirmedCommit(str(error)) from error


class UnconfirmedCommit(Exception):
    pass


def committed_entries(head, paths):
    # Missing paths (including the source of a rename) represent deletions.
    entries = {}
    for line in git('ls-tree', '-r', '-z', head, '--', *paths).split('\0'):
        if line:
            meta, path = line.split('\t', 1)
            mode, kind, oid = meta.split()
            if kind != 'blob' or path in entries:
                raise ValueError('Unexpected tree entry.')
            entries[path] = (mode, oid)
    return entries


def commit(scope, paths, fresh, message, expected):
    # --only ignores unrelated staged changes. Git needs an intent entry for new files.
    if fresh:
        git('add', '--intent-to-add', '--', *fresh)
    try:
        git('commit', '--only', '-m', message, '--', *(':(literal)' + path for path in paths), literal=False)
    except ValueError as e:
        if fresh:
            raise ValueError(f'{e} New files may remain marked intent-to-add.') from e
        raise
    head = git('rev-parse', 'HEAD')
    parents = git('rev-list', '--parents', '-n', '1', head).split()[1:]
    expected_parents = [] if scope['head'] == '(initial)' else [scope['head']]
    actual = git('diff-tree', '--root', '--no-renames', '--no-commit-id', '--name-only', '-r', '-z', head)
    if parents != expected_parents:
        raise ValueError('Unexpected commit history. Inspect Git before pushing.')
    same_paths = set(actual.rstrip('\0').split('\0')) == set(paths)
    if expected is not None:
        # The commit exists. Return a distinct receipt, never a push permit,
        # if hooks, concurrent writers, filters or normalization changed it.
        try:
            verified = same_paths and committed_entries(head, paths) == expected
        except (ValueError, OSError):
            verified = False
        return {'head': head, 'verified': verified}
    if not same_paths:
        raise ValueError('Commit completed with unexpected changes. Inspect Git before pushing.')
    return head


if __name__ == '__main__':
    try:
        print(json.dumps(run(*json.loads(sys.argv[1]))))
    except UnconfirmedCommit as error:
        sys.exit(str(error))
    except Exception as error:
        # Positive evidence that the commit helper never entered its write phase.
        print('watchdesk:before-write', flush=True)
        sys.exit(str(error))

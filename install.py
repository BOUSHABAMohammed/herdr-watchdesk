"""Install, upgrade or roll back Watchdesk. Quit Herdr before changing files."""
import argparse
from contextlib import contextmanager, suppress
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

SOURCE = Path(__file__).resolve().parent
LEGACY = ('mods/herdr-watchdesk', 'mods/herdr-watchdesk-tabs', 'layouts/herdr-watchdesk.svg', 'layouts/herdr-watchdesk.json')
GIT = 'mods/herdr-watchdesk-git'
PARTS = (*LEGACY[:2], GIT, *LEGACY[2:])
RECEIPT = '.herdr-watchdesk-install.json'
PENDING = '.herdr-watchdesk-pending'
SECTION = 'layout:herdr-watchdesk'
# Keep previously shipped bindings here even if future defaults change.
KNOWN_KEYS = {
    'cmd-w': 'herdr-watchdesk.close-tab', 'cmd-shift-w': 'herdr-watchdesk.close-pane',
    'cmd-shift-i': 'herdr-watchdesk.inbox', 'cmd-shift-j': 'herdr-watchdesk.next',
    'cmd-shift-e': 'herdr-watchdesk.reveal',
}
# Exact file inventories from the two-mod v1.5.0 and quiet-status trees.
LEGACY_HASHES = {
    '52ba87c579ee17572e9299feb5a9e46592692e2c6d9da5eb68d8bee0d9afac87',
    '742daee61225fc142a7646d4f2bce02411eaf57a923c5b4b808df60106c313d6',
}


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def atomic(path, data):
    payload = json.dumps(data, indent=2, ensure_ascii=False) + '\n'
    with tempfile.NamedTemporaryFile('w', dir=path.parent, encoding='utf-8', delete=False) as stream:
        stream.write(payload)
    try:
        if path.name == 'keys.json' and path.is_file() and not path.is_symlink():
            os.chmod(stream.name, path.stat().st_mode & 0o777)
        os.replace(stream.name, path)
    finally:
        Path(stream.name).unlink(missing_ok=True)


def bindings(path):
    data = read(path)
    if not isinstance(data, dict) or any(not isinstance(data.get(k, {}), dict) for k in ('global', SECTION)):
        raise ValueError(f'Invalid shortcut sections: {path}')
    return data


def writable_keys(home):
    prefs = home / 'keys.json'
    if prefs.is_symlink() or not prefs.is_file():
        raise SystemExit('keys.json is missing or a symbolic link. Merge shortcuts manually.')
    return prefs


def check_dirs(root):
    for directory in (root, root / 'mods', root / 'layouts'):
        if directory.is_symlink() or not directory.is_dir():
            raise SystemExit(f'Expected a real directory: {directory}')


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inventory(root, parts):
    files = {}
    for name in parts:
        part = root / name
        directory = name.startswith('mods/')
        if part.is_symlink() or not (part.is_dir() if directory else part.is_file()):
            raise SystemExit(f'Missing or unsafe component: {part}')
        for path in part.rglob('*') if directory else [part]:
            if path.is_symlink() or not (path.is_file() or path.is_dir()):
                raise SystemExit(f'Unsupported file or link: {path}')
            # Generated support files stay in the backup, not in new installs.
            if path.is_dir() or path.name == '.DS_Store' or path.suffix == '.pyc':
                continue
            if path.parent == part and path.name in ('gpui-kit.d.ts', 'jsconfig.json'):
                continue
            files[path.relative_to(root).as_posix()] = digest(path)
    return files


def installed(root):
    check_dirs(root)
    receipt = root / RECEIPT
    if receipt.is_symlink() or not receipt.is_file():
        raise SystemExit('No regular Watchdesk receipt. Manual installs require manual removal.')
    data = read(receipt)
    if not isinstance(data, dict):
        raise SystemExit('Invalid installer receipt.')
    if 'format' not in data:
        files = inventory(root, LEGACY)
        if hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest() not in LEGACY_HASHES:
            raise SystemExit('Unknown or edited legacy installation. Save your edits and migrate manually.')
        parts, keys, previous = LEGACY, data, None
    else:
        if data['format'] != 2 or inventory(root, PARTS) != data.get('files'):
            raise SystemExit('Unsupported receipt or modified Watchdesk files. Save edits and migrate manually.')
        parts, keys, previous = PARTS, data.get('keys'), data.get('previous')
    if not isinstance(keys, dict) or any(k not in KNOWN_KEYS or KNOWN_KEYS[k] != v for k, v in keys.items()):
        raise SystemExit('Unrecognized shortcut receipt.')
    return parts, keys, previous


def absent(path):
    if path.exists() or path.is_symlink():
        raise SystemExit(f'Already present, nothing overwritten — {path}')


@contextmanager
def transaction(home):
    check_dirs(home)
    stage = home / PENDING
    try:
        stage.mkdir(mode=0o700)
    except FileExistsError:
        raise SystemExit(f'Installer running or interrupted. Inspect {stage} and backups before retrying.')
    moves = []
    created = []

    def backup_dir():
        path = home / ('herdr-watchdesk-backup-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
        path.mkdir(mode=0o700)
        created.append(path)
        return path

    def move(src, dest):
        dest.parent.mkdir(parents=True, exist_ok=True)
        absent(dest)
        src.rename(dest)
        moves.append((src, dest))

    try:
        yield stage, move, backup_dir
    except BaseException:
        # If recovery itself fails, preserve staging and backup for manual recovery.
        for src, dest in reversed(moves):
            absent(src)
            dest.rename(src)
        for backup in created:
            for directory in (backup / 'mods', backup / 'layouts', backup):
                with suppress(OSError):
                    directory.rmdir()
        shutil.rmtree(stage)
        raise
    shutil.rmtree(stage)


def stage_files(stage, source=SOURCE, parts=PARTS):
    check_dirs(source)
    files = inventory(source, parts)
    for name in parts:
        if name.startswith('mods/') and not all(f'{name}/{f}' in files for f in ('main.js', 'mod.json')):
            raise SystemExit(f'Incomplete mod: {name}')
    for name in files:
        dest = stage / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / name, dest)


def save_previous(home, parts, move, backup_dir):
    backup = backup_dir()
    for name in (*reversed(parts), RECEIPT):
        move(home / name, backup / name)
    return backup


def publish(home, stage, parts, move):
    for name in (*parts, RECEIPT):
        move(stage / name, home / name)


def install(home, bind, upgrade=False):
    with transaction(home) as (stage, move, backup_dir):
        if upgrade:
            if bind:
                raise SystemExit('--keys is for fresh installs only. Upgrades preserve shortcuts.')
            old, additions, _ = installed(home)
        else:
            old, additions = (), {}
        for name in (*PARTS, RECEIPT):
            if name not in old and not (upgrade and name == RECEIPT):
                absent(home / name)
        if bind:
            try:
                keys = bindings(writable_keys(home))
                desired = bindings(SOURCE / 'keys.json').get(SECTION)
            except ValueError as error:
                raise SystemExit(f'Invalid shortcuts: {error}')
            target = keys.setdefault(SECTION, {})
            if not desired or not desired.items() <= KNOWN_KEYS.items():
                raise SystemExit('Invalid distribution shortcuts.')
            defaults = {'cmd-w': 'tab.close', 'cmd-shift-w': 'pane.close'}
            global_keys = keys.get('global', {})
            additions = {k: v for k, v in desired.items() if k not in target and
                         (k not in global_keys or (k in defaults and global_keys[k] == defaults[k]))}
            target.update(additions)
        stage_files(stage)
        receipt = {'format': 2, 'keys': additions, 'files': inventory(stage, PARTS)}
        if upgrade:
            backup = save_previous(home, old, move, backup_dir)
            installed(backup)
            receipt['previous'] = [backup.name, digest(backup / RECEIPT)]
        atomic(stage / RECEIPT, receipt)
        publish(home, stage, PARTS, move)
        if bind and additions:
            atomic(home / 'keys.json', keys)
    if upgrade:
        print('Upgraded Watchdesk. Previous code and receipt:', backup)
    else:
        print('Installed Watchdesk. Added shortcuts:', ', '.join(additions) or 'none')


def rollback(home):
    with transaction(home) as (stage, move, backup_dir):
        current, keys, previous = installed(home)
        if not (isinstance(previous, list) and len(previous) == 2 and isinstance(previous[0], str)
                and re.fullmatch(r'herdr-watchdesk-backup-[0-9]{8}-[0-9]{6}-[0-9]{6}', previous[0])):
            raise SystemExit('No valid previous installation recorded.')
        backup = home / previous[0]
        parts, original, _ = installed(backup)
        if digest(backup / RECEIPT) != previous[1] or keys != original:
            raise SystemExit('The backup receipt changed. Nothing restored.')
        stage_files(stage, backup, parts)
        shutil.copyfile(backup / RECEIPT, stage / RECEIPT)
        installed(stage)
        replaced = save_previous(home, current, move, backup_dir)
        installed(replaced)
        publish(home, stage, parts, move)
    print('Restored previous Watchdesk code. Replaced version saved in', replaced)


def uninstall(home):
    with transaction(home) as (_, move, backup_dir):
        parts, added, _ = installed(home)
        prefs = home / 'keys.json'
        changed = False
        if added and (prefs.is_symlink() or not prefs.is_file()):
            print('Missing or linked keys.json. Shortcuts left unchanged.')
        elif added:
            try:
                keys = bindings(prefs)
            except ValueError:
                print('Invalid keys.json. Shortcuts left unchanged.')
                keys = {}
            current = keys.get(SECTION, {})
            for key, command in added.items():
                if current.get(key) == command:
                    del current[key]
                    changed = True
        backup = save_previous(home, parts, move, backup_dir)
        if changed:
            atomic(prefs, keys)
    print('Moved Watchdesk files to', backup, 'and kept local history, preferences and caches.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, default=Path(os.environ.get('HERDR_APP_HOME', '~/.config/herdr-app')))
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument('--keys', action='store_true', help='Fresh install with unused shortcuts; Herdr stops updating default bindings')
    actions.add_argument('--upgrade', action='store_true', help='Replace a verified installation without changing shortcuts')
    actions.add_argument('--rollback', action='store_true', help='Restore the previous code, not user data')
    actions.add_argument('--uninstall', action='store_true', help='Move installed files to a backup folder')
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    try:
        if args.uninstall:
            uninstall(home)
        elif args.rollback:
            rollback(home)
        else:
            install(home, args.keys, args.upgrade)
    except (OSError, ValueError, TypeError) as error:
        raise SystemExit(f'Installer could not finish: {error}')


if __name__ == '__main__':
    main()

"""Install Herdr Watchdesk without replacing existing layouts or keyboard shortcuts."""
import argparse
import json
import os
from pathlib import Path
import shutil
import tempfile
from datetime import datetime

SOURCE = Path(__file__).resolve().parent
PARTS = ('mods/herdr-watchdesk', 'mods/herdr-watchdesk-tabs', 'layouts/herdr-watchdesk.svg', 'layouts/herdr-watchdesk.json')
RECEIPT = '.herdr-watchdesk-install.json'


def read(path):
    return json.loads(path.read_text(encoding='utf-8')) if path.exists() else {}


def atomic(path, data):
    payload = json.dumps(data, indent=2, ensure_ascii=False) + '\n'
    with tempfile.NamedTemporaryFile('w', dir=path.parent, encoding='utf-8', delete=False) as stream:
        stream.write(payload)
    os.replace(stream.name, path)


def writable_keys(home):
    prefs = home / 'keys.json'
    if prefs.is_symlink():
        raise SystemExit('keys.json is a symbolic link. Nothing changed. Merge the shortcuts by hand.')
    if not prefs.is_file():
        raise SystemExit('keys.json is missing. Open Herdr once, close it, then run again. Nothing changed.')
    return prefs


def install(home, bind):
    for name in (*PARTS, RECEIPT):
        if (home / name).exists() or (home / name).is_symlink():
            raise SystemExit(f'Already present, nothing overwritten — {name}')
    keys, additions = {}, {}
    if bind:
        keys = read(writable_keys(home))
        target = keys.setdefault('layout:herdr-watchdesk', {})
        desired = read(SOURCE / 'keys.json')['layout:herdr-watchdesk']
        defaults = {'cmd-w': 'tab.close', 'cmd-shift-w': 'pane.close'}
        global_keys = keys.get('global', {})
        additions = {k: v for k, v in desired.items() if k not in target and
                     (k not in global_keys or (k in defaults and global_keys[k] == defaults[k]))}
    with tempfile.TemporaryDirectory(dir=home) as tmp:
        stage = Path(tmp)
        stage_files(stage)
        activate(home, stage, additions, keys)
    print('Installed Herdr Watchdesk. Select Herdr Watchdesk in Herdr. Added keys', ', '.join(additions) or 'none')


def stage_files(stage):
    for name in PARTS:
        src, dest = SOURCE / name, stage / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dest, ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
        else:
            shutil.copyfile(src, dest)


def activate(home, stage, additions, keys):
    moved = []
    atomic(stage / RECEIPT, additions)
    try:
        for name in (*PARTS, RECEIPT):
            (stage / name).rename(home / name)
            moved.append(name)
        if additions:
            keys['layout:herdr-watchdesk'].update(additions)
            atomic(home / 'keys.json', keys)
    except Exception:
        for name in reversed(moved):
            (home / name).rename(stage / name)
        raise


def uninstall(home):
    receipt = home / RECEIPT
    if not receipt.is_file():
        raise SystemExit('No Herdr Watchdesk installer receipt. No files changed.')
    added = read(receipt)
    prefs = home / 'keys.json'
    if added and (prefs.is_symlink() or not prefs.is_file()):
        print('keys.json is missing or a symbolic link. Shortcuts left as they are:', ', '.join(added))
        added = {}
    keys = read(prefs) if added else {}
    current = keys.get('layout:herdr-watchdesk', {})
    changed = False
    for key, command in added.items():
        if current.get(key) == command:
            del current[key]
            changed = True
    backup = home / ('herdr-watchdesk-backup-' + datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
    backup.mkdir(mode=0o700)
    if changed:
        atomic(home / 'keys.json', keys)
    for name in (*reversed(PARTS), RECEIPT):
        if (home / name).exists():
            (backup / name).parent.mkdir(parents=True, exist_ok=True)
            (home / name).rename(backup / name)
    print('Moved Herdr Watchdesk files to', backup, 'and kept local history and preferences.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--home', type=Path, default=Path(os.environ.get('HERDR_APP_HOME', '~/.config/herdr-app')))
    parser.add_argument('--keys', action='store_true', help='Merge unused shortcuts. keys.json then counts as edited: Herdr stops upgrading its default shortcuts')
    parser.add_argument('--uninstall', action='store_true', help='Move installed files to a backup folder')
    args = parser.parse_args()
    home = args.home.expanduser().resolve()
    if not all((home / name).is_dir() for name in ('mods', 'layouts')):
        raise SystemExit('Use --home to select an existing Herdr app folder.')
    if args.uninstall:
        uninstall(home)
    else:
        install(home, args.keys)


if __name__ == '__main__':
    main()

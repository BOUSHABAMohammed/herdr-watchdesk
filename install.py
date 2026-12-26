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
import subprocess
import sys
import tempfile

SOURCE = Path(__file__).resolve().parent
LEGACY = ('mods/herdr-watchdesk', 'mods/herdr-watchdesk-tabs', 'layouts/herdr-watchdesk.svg', 'layouts/herdr-watchdesk.json')
GIT = 'mods/herdr-watchdesk-git'
FILES = 'mods/herdr-watchdesk-files'
V16_PARTS = (*LEGACY[:2], GIT, *LEGACY[2:])
PARTS = (*LEGACY[:2], GIT, FILES, *LEGACY[2:])
RECEIPT_PARTS = {2: V16_PARTS, 3: PARTS}
RECEIPT = '.herdr-watchdesk-install.json'
PENDING = '.herdr-watchdesk-pending'
SECTION = 'layout:herdr-watchdesk'
PI_NAME = 'watchdesk-review'
PI_FILES = ('index.ts', 'bridge.mjs', 'peer.py')
PI_RECEIPT = '.watchdesk-review-install.json'
PI_BACKUP = 'watchdesk-review-backup-'
PI_SOURCE = SOURCE / 'prototypes/review' / PI_NAME
HERDR = Path('/Applications/Herdr.app/Contents/MacOS/Herdr')
GUI_PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
# Keep previously shipped bindings here even if future defaults change.
KNOWN_KEYS = {
    'cmd-w': 'herdr-watchdesk.close-tab', 'cmd-shift-w': 'herdr-watchdesk.close-pane',
    'cmd-shift-i': 'herdr-watchdesk.inbox', 'cmd-shift-j': 'herdr-watchdesk.next',
    'cmd-shift-e': 'herdr-watchdesk.reveal',
}
# Exact inventories for compatible legacy two-mod receipts.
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


def receipt_parts(data):
    version = data['format']
    if type(version) is not int or version not in RECEIPT_PARTS or not isinstance(data.get('files'), dict):
        raise SystemExit('Unsupported installer receipt. Nothing changed.')
    return RECEIPT_PARTS[version]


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
        parts = receipt_parts(data)
        if inventory(root, parts) != data.get('files'):
            raise SystemExit('Unsupported receipt or modified Watchdesk files. Save edits and migrate manually.')
        keys, previous = data.get('keys'), data.get('previous')
    if not isinstance(keys, dict) or any(k not in KNOWN_KEYS or KNOWN_KEYS[k] != v for k, v in keys.items()):
        raise SystemExit('Unrecognized shortcut receipt.')
    return parts, keys, previous


def removable(root):
    # Removal only moves files to a backup, so edited and older installations
    # qualify. Still require our receipt and refuse links or unexpected types.
    check_dirs(root)
    receipt = root / RECEIPT
    if receipt.is_symlink() or not receipt.is_file():
        raise SystemExit('No regular Watchdesk receipt. Manual installs require manual removal.')
    data = read(receipt)
    if not isinstance(data, dict):
        raise SystemExit('Unsupported installer receipt. Nothing removed.')
    if 'format' not in data:
        # The shortcut map is the entire legacy receipt, including {} without --keys.
        if any(k not in KNOWN_KEYS or KNOWN_KEYS[k] != v for k, v in data.items()):
            raise SystemExit('Unrecognized shortcut receipt.')
        parts, keys = LEGACY, data
    else:
        parts, keys = receipt_parts(data), data.get('keys')
        if not isinstance(keys, dict):
            raise SystemExit('Unrecognized shortcut receipt.')
    parts = tuple(name for name in parts if (root / name).exists() or (root / name).is_symlink())
    inventory(root, parts)
    return parts, {k: v for k, v in keys.items() if isinstance(v, str) and v.startswith('herdr-watchdesk.')}


def absent(path):
    if path.exists() or path.is_symlink():
        raise SystemExit(f'Already present, nothing overwritten — {path}')


@contextmanager
def transaction(home, *, companion=False):
    if not companion:
        check_dirs(home)
    stage = home / ('.watchdesk-review-pending' if companion else PENDING)
    try:
        stage.mkdir(mode=0o700)
    except FileExistsError:
        raise SystemExit(f'Installer running or interrupted. Inspect {stage} and backups before retrying.')
    moves = []
    created = []

    def backup_dir():
        prefix = PI_BACKUP if companion else 'herdr-watchdesk-backup-'
        path = home / (prefix + datetime.now().strftime('%Y%m%d-%H%M%S-%f'))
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
        receipt = {'format': 3, 'keys': additions, 'files': inventory(stage, PARTS)}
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
        parts, added = removable(home)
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


def companion_files(folder):
    if folder.is_symlink() or not folder.is_dir():
        raise SystemExit(f'Missing or linked Pi companion directory: {folder}')
    for path in folder.iterdir():
        if path.name in PI_FILES:
            continue
        if not path.is_symlink():
            if path.name == '.DS_Store' and path.is_file():
                continue
            if path.name == '__pycache__' and path.is_dir() and all(
                    not p.is_symlink() and p.is_file() and p.suffix == '.pyc' for p in path.iterdir()):
                continue
        raise SystemExit(f'Unexpected Pi companion entry: {path}. Save custom files outside extensions.')
    files = {}
    for name in PI_FILES:
        path = folder / name
        if path.is_symlink() or not path.is_file():
            raise SystemExit(f'Unsafe Pi companion file: {name}')
        files[name] = digest(path)
    return files


def verified_companion(folder, receipt):
    if receipt.is_symlink() or not receipt.is_file():
        raise SystemExit('No managed Pi receipt. Handle a manual extension separately.')
    data = read(receipt)
    if not isinstance(data, dict) or data.get('format') != 1 or data.get('files') != companion_files(folder):
        raise SystemExit('Unsupported receipt or edited Pi companion. Save edits outside extensions first.')
    return data


def companion(agent, action):
    if action not in ('install', 'upgrade', 'rollback', 'uninstall'):
        raise SystemExit('Unknown Pi action.')
    if sys.platform != 'darwin' or os.geteuid() == 0:
        raise SystemExit('Use your normal macOS user account for the Pi companion.')
    agent = agent.expanduser()
    if not agent.is_absolute() or agent.is_symlink() or not agent.is_dir() or '..' in agent.parts:
        raise SystemExit('Specify an existing absolute Pi agent directory, not a link.')
    if agent.parent.is_symlink():
        raise SystemExit('Specify the real Pi agent path, not a linked parent.')
    agent = agent.resolve()
    if any(p.casefold() == 'extensions' for p in agent.parts):
        raise SystemExit('Use the agent directory, not an extensions directory.')
    extensions = agent / 'extensions'
    for folder in (agent, extensions):
        if folder.is_symlink() or (folder.exists() and (not folder.is_dir() or folder.stat().st_uid != os.geteuid()
                                                       or folder.stat().st_mode & 0o022)):
            raise SystemExit(f'Expected a user-owned directory without group or public write access: {folder}')
    dest, receipt = extensions / PI_NAME, agent / PI_RECEIPT
    with transaction(agent, companion=True) as (stage, move, backup_dir):
        if action == 'install':
            absent(dest)
            absent(receipt)
        else:
            current = verified_companion(dest, receipt)
        if action != 'uninstall':
            for suffix in ('.js', '.ts'):
                absent(extensions / (PI_NAME + suffix))
        if action in ('install', 'upgrade'):
            source = PI_SOURCE
            data = {'format': 1, 'files': companion_files(source)}
        elif action == 'rollback':
            previous = current.get('previous')
            if not (isinstance(previous, list) and len(previous) == 2 and isinstance(previous[0], str)
                    and re.fullmatch(PI_BACKUP + r'[0-9]{8}-[0-9]{6}-[0-9]{6}', previous[0])):
                raise SystemExit('No previous managed Pi companion recorded.')
            backup = agent / previous[0]
            if backup.is_symlink() or not backup.is_dir():
                raise SystemExit('Missing or linked Pi backup.')
            source = backup / PI_NAME
            data = verified_companion(source, backup / PI_RECEIPT)
            if digest(backup / PI_RECEIPT) != previous[1]:
                raise SystemExit('Pi backup receipt changed.')
        if action != 'uninstall':
            staged = stage / PI_NAME
            staged.mkdir(mode=0o700)
            for name in PI_FILES:
                shutil.copyfile(source / name, staged / name)
            if companion_files(staged) != data['files']:
                raise SystemExit('Pi companion changed while staging.')
        if action != 'install':
            saved = backup_dir()
            move(dest, saved / PI_NAME)
            move(receipt, saved / PI_RECEIPT)
            if action == 'upgrade':
                data['previous'] = [saved.name, digest(saved / PI_RECEIPT)]
        if action != 'uninstall':
            extensions.mkdir(mode=0o700, exist_ok=True)
            atomic(stage / PI_RECEIPT, data)
            move(stage / PI_RECEIPT, receipt)
            move(staged, dest)
    if action != 'install':
        print('Previous companion saved outside extensions:', saved)
    print('Pi companion:', action, 'complete. Restart Pi when idle. No running conversation was changed.')


def executable(path):
    return path.is_file() and os.access(path, os.X_OK)


def node_location(home, path):
    # Match review_task.reviewer_env: do not source user or project shell configuration.
    node = shutil.which('node', path=path)
    if node:
        return node
    roots = [Path('/opt/homebrew/bin'), Path('/usr/local/bin')]
    nvm = home / '.nvm'
    alias = nvm / 'alias/default'
    try:
        version = alias.read_text(encoding='ascii').strip() if alias.is_file() and alias.stat().st_size < 128 else ''
        if re.fullmatch(r'v?[0-9]+\.[0-9]+\.[0-9]+', version):
            roots.insert(0, nvm / 'versions/node' / ('v' + version.lstrip('v')) / 'bin')
    except (OSError, UnicodeError):
        pass
    return next((str(root / 'node') for root in roots if executable(root / 'node')), None)


def apple_versions():
    # Only fixed OS commands; never launch a PATH hit or an agent to check a version.
    def probe(*command):
        result = subprocess.run(command, cwd='/', env={'PATH': GUI_PATH, 'LC_ALL': 'C'},
                                stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=5)
        return result.stdout.strip() if result.returncode == 0 else ''

    try:
        if not probe('/usr/bin/xcode-select', '-p'):
            print('Missing Apple developer tools. Install current Command Line Tools for Git and Python.')
            return False
        git = probe('/usr/bin/git', '--version')
        python = probe('/usr/bin/python3', '-I', '-S', '-B', '--version')
    except (OSError, subprocess.SubprocessError):
        print('Cannot verify Apple developer tools. Check /usr/bin/git and /usr/bin/python3.')
        return False
    print('Apple tools:', git or 'Git unavailable', '/', python or 'Python unavailable')
    for label, output in [('Git', git), ('Python', python)]:
        match = re.search(r'(\d+)\.(\d+)\.(\d+)', output)
        if not match:
            print(f'Cannot verify {label}. Check Command Line Tools.')
            return False
        major, minor, patch = map(int, match.groups())
        if label == 'Python' and (major, minor) < (3, 9):
            print('Python 3.9 or newer required. Update Command Line Tools.')
            return False
        fixed_git = {(2, 51): 3, (2, 52): 1, (2, 53): 1, (2, 54): 1, (2, 55): 1, (2, 56): 1}
        if label == 'Git' and ((major, minor, patch) < (2, 50, 2) or
                               patch < fixed_git.get((major, minor), 0)):
            print('Git: upstream CVE-2026-113408 version match. Check Apple updates and backports.')
        fixed_python = {(3, 13): 18, (3, 14): 9}
        if label == 'Python' and ((major, minor, patch) < (3, 12, 16) or
                                  patch < fixed_python.get((major, minor), 0)):
            print('Python: upstream CVE-2026-12345 version match. Check Apple updates and backports.')
    return True


def check_runtime(home):
    user = Path.home()
    ready = True
    print('Installer Python:', sys.version.split()[0], '— use a maintained, security-patched build.')
    if sys.version_info < (3, 9):
        print('Run this installer with Python 3.9 or newer.')
        ready = False
    if not all((home / name).is_dir() and not (home / name).is_symlink() for name in ('mods', 'layouts')):
        print('Missing Herdr app directories. Open Herdr once or specify --home PATH.')
        ready = False
    gui = GUI_PATH if sys.platform == 'darwin' else os.environ.get('PATH', os.defpath)
    for command in ('git', 'python3'):
        shell = shutil.which(command)
        app = shutil.which(command, path=gui)
        print(command, '— shell:', shell or 'missing', '/ estimated app:', app or 'missing')
        if not app:
            print('Make', command, 'available to Herdr, not just your shell.')
            ready = False
    if sys.platform == 'darwin':
        ready = apple_versions() and ready
    else:
        print('Pi companion unavailable: macOS only. Review helpers also require /usr/bin/python3.')
    roots = (user / '.local/bin', Path('/opt/homebrew/bin'), Path('/usr/local/bin'))
    print('Optional reviewers (location only; no login or model checks):')
    print('  Pi:', 'found' if executable(user / '.pi/agent/bin/pi') else 'not found at ~/.pi/agent/bin/pi')
    managed = Path(os.environ.get('XDG_DATA_HOME') or user / '.local/share') / 'pi-node/current/bin/node'
    node = str(managed) if executable(managed) else node_location(user, gui)
    print('  Node for Pi:', node or 'not found; use Homebrew or an exact NVM default version')
    for name in ('claude', 'codex'):
        print(' ', name + ':', next((str(root / name) for root in roots if executable(root / name)),
                                    'not found in ~/.local/bin, /opt/homebrew/bin or /usr/local/bin'))
    if sys.platform == 'darwin' and not executable(HERDR):
        print('Optional Pi companion requires the standard /Applications/Herdr.app location.')
    print('This checks locations, not security clearance. No agent or project command was run.')
    return ready


def main():
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument('--home', type=Path, help='Herdr app directory (defaults to HERDR_APP_HOME or ~/.config/herdr-app)')
    parser.add_argument('--pi-agent-dir', type=Path, help='Explicit Pi agent directory for --pi only')
    actions = parser.add_mutually_exclusive_group()
    actions.add_argument('--keys', action='store_true', help='Fresh install with unused shortcuts; Herdr stops updating default bindings')
    actions.add_argument('--upgrade', action='store_true', help='Replace a verified installation without changing shortcuts')
    actions.add_argument('--rollback', action='store_true', help='Restore the previous code, not user data')
    actions.add_argument('--uninstall', action='store_true', help='Move installed files to a backup folder')
    actions.add_argument('--check', action='store_true', help='Check dependencies without installing or starting agents')
    actions.add_argument('--pi', choices=('install', 'upgrade', 'rollback', 'uninstall'), help='Manage only the optional global Pi extension')
    args = parser.parse_args()
    if bool(args.pi) != bool(args.pi_agent_dir) or (args.pi and args.home):
        parser.error('Use --pi ACTION together with --pi-agent-dir PATH, separately from --home.')
    try:
        if args.pi:
            return companion(args.pi_agent_dir, args.pi)
        home = (args.home or Path(os.environ.get('HERDR_APP_HOME', '~/.config/herdr-app'))).expanduser().resolve()
        if args.check:
            if not check_runtime(home):
                raise SystemExit('Some requirements are missing. No files changed.')
        elif args.uninstall:
            uninstall(home)
        elif args.rollback:
            rollback(home)
        else:
            install(home, args.keys, args.upgrade)
    except (OSError, ValueError, TypeError) as error:
        raise SystemExit(f'Installer could not finish: {error}')


if __name__ == '__main__':
    main()

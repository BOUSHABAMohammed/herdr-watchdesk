"""Fail closed unless live files still match the reviewed Git blob bytes."""
import json
import os
from pathlib import Path
import stat
import subprocess
import sys


def matches(path, oid, mode):
    parts = path.split('/')
    if any(p in ('', '.', '..') or p.casefold() == '.git' for p in parts):
        return False
    directory = os.open('.', os.O_RDONLY | os.O_DIRECTORY)
    try:
        for part in parts[:-1]:
            child = os.open(part, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
    except FileNotFoundError:
        return oid in ('0' * 40, '0' * 64)
    finally:
        os.close(directory)
    with os.fdopen(fd, 'rb') as source:
        before = os.fstat(fd)
        actual_mode = '100755' if before.st_mode & stat.S_IXUSR else '100644'
        if not stat.S_ISREG(before.st_mode) or actual_mode != mode:
            return False
        # --stdin without --path reads raw bytes, without clean filters or writes.
        actual = subprocess.check_output(['git', 'hash-object', '--stdin'], stdin=source, timeout=5).decode().strip()
        after = os.stat(path, follow_symlinks=False)
        return actual == oid and os.path.samestat(before, after) and before.st_ctime_ns == after.st_ctime_ns


if __name__ == '__main__':
    try:
        checks = json.loads(sys.argv[1])
        if not checks or not all(matches(f['path'], f['oid'], f['mode']) for f in checks):
            sys.exit(1)
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit(1)

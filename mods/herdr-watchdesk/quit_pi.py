"""macOS: request Pi's session_shutdown handler without touching the PTY."""
from contextlib import closing
import fcntl
import os
import select
import signal
import subprocess
import sys
import tempfile


def foreground(shell, pid):
    rows = subprocess.check_output([
        '/bin/ps', '-ww', '-p', f'{shell},{pid}', '-o', 'pid=,ppid=,pgid=,tpgid=,tty=,uid=,lstart=,comm='
    ], text=True, env={'LC_ALL': 'C'}).splitlines()
    processes = {int(row.split()[0]): row.split(None, 11) for row in rows}
    child, parent = processes[pid], processes[shell]
    if (child[1:4] == [str(shell), str(pid), str(pid)] and child[4] != '??' and
            child[3:6] == parent[3:6] and child[5] == str(os.getuid()) and child[11].strip() == 'pi' and
            os.path.basename(parent[11].strip()).lstrip('-') in ('zsh', 'bash', 'fish', 'sh')):
        return ' '.join(child[6:11])


def childless(pid):
    # Pi may still report idle while ! commands run. Fail closed on errors.
    return subprocess.run(['/usr/bin/pgrep', '-P', str(pid)], stdout=subprocess.DEVNULL).returncode == 1


def request(shell, pid):
    if sys.platform != 'darwin' or min(shell, pid) <= 1 or shell == pid:
        return False
    # Independent overlays can run in separate JS contexts. Never send a second
    # signal during cleanup. Register for exit *before* testing the foreground.
    path = os.path.join(tempfile.gettempdir(), f'watchdesk-pi-{os.getuid()}-{pid}.lock')
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'r+') as lock, closing(select.kqueue()) as queue:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        event = select.kevent(pid, filter=select.KQ_FILTER_PROC,
                              flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT,
                              fflags=select.KQ_NOTE_EXIT)
        queue.control([event], 0, 0)
        started = foreground(shell, pid)
        if not started or queue.control(None, 1, 0):
            return False
        # A retry after a timeout observes the pending exit instead of
        # interrupting a slow extension's cleanup with another signal.
        if lock.read() != started:
            lock.seek(0)
            lock.truncate()
            if not childless(pid) or foreground(shell, pid) != started or queue.control(None, 1, 0):
                return False
            os.kill(pid, signal.SIGTERM)
            lock.write(started)
            lock.flush()
        events = queue.control(None, 1, 8)
        if not events or not events[0].fflags & select.KQ_NOTE_EXIT:
            return False
        os.unlink(path)
        return True


if __name__ == '__main__':
    if not request(int(sys.argv[1]), int(sys.argv[2])):
        sys.exit(1)
    print('exited')

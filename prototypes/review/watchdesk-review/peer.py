"""macOS: accept only a local helper process launched directly by Herdr."""
import ctypes
import os
import socket
import subprocess


def executable(pid):
    path = ctypes.create_string_buffer(4096)
    if ctypes.CDLL('/usr/lib/libproc.dylib').proc_pidpath(pid, path, len(path)) <= 0:
        raise ValueError('Process exited')
    return path.value


with socket.socket(fileno=3) as peer:
    pid = peer.getsockopt(0, 2)  # SOL_LOCAL, LOCAL_PEERPID
    if pid <= 1 or executable(pid) != executable(os.getpid()):
        raise SystemExit(1)
    parent = int(subprocess.check_output(['/bin/ps', '-o', 'ppid=', '-p', str(pid)]))
    if executable(parent) != b'/Applications/Herdr.app/Contents/MacOS/Herdr':
        raise SystemExit(1)

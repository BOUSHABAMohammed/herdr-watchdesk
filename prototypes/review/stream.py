"""Finite alternate-screen fixture. Pass a fresh log path in the test home."""
import os
import signal
import sys
import time


with open(sys.argv[1], 'x', buffering=1) as log:
    def size(*_):
        cols, rows = os.get_terminal_size()
        print(os.getpid(), cols, rows, file=log)

    signal.signal(signal.SIGWINCH, size)
    size()
    print('Before review', flush=True)
    print('\033[?1049h', end='')
    try:
        for i in range(1200):
            print(f'frame {i:04d}', flush=True)
            time.sleep(0.05)
    finally:
        print('\033[?1049lAfter review', flush=True)
        size()

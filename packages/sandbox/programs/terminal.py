"""Runs one command on a terminal of its own, inside the command sandbox.

    terminal.py <columns> <rows> -- <command...>

It speaks frames on its standard input and output: one byte for the kind, four bytes for the length (big endian), then the content.

    d  both ways  bytes of the terminal
    r  in         columns and rows, two bytes each
    b  out        "1" when something other than the command itself runs in front, "0" when not. Only when it changes
    x  out        the exit code in four bytes, and then this program ends

A frame of another kind or above 1 MB ends the program. It is the first program in a sandbox, so everything that was started ends with it.
Nothing here waits for one side alone: what is typed still arrives while nobody reads the output.
"""

import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

LARGEST = 1024 * 1024
PIECE = 65536
LOOK_EVERY = 0.5
# What a command left in the background may print without end, so its last words are taken for this long only.
LAST_WORDS = 1.0


def set_size(terminal, columns, rows):
    fcntl.ioctl(terminal, termios.TIOCSWINSZ, struct.pack("HHHH", rows, columns, 0, 0))


def frame(kind, content):
    return kind + struct.pack(">I", len(content)) + content


def read_some(source):
    """Bytes, None when there is nothing now, and b"" when the other side is gone."""
    try:
        return os.read(source, PIECE)
    except BlockingIOError:
        return None
    except OSError:
        return b""


def write_some(target, waiting):
    try:
        del waiting[:os.write(target, waiting[:PIECE])]
    except BlockingIOError:
        pass


def start(columns, rows, command):
    child, terminal = pty.fork()
    if child:
        return child, terminal
    try:
        set_size(0, columns, rows)
        # Python passes over these, and a program would inherit that.
        for name in (signal.SIGPIPE, signal.SIGXFSZ):
            signal.signal(name, signal.SIG_DFL)
        os.execvp(command[0], command)
    except OSError as error:
        os.write(2, f"{command[0]}: {error.strerror}\r\n".encode())
    finally:
        os._exit(127)


def main():
    columns, rows = int(sys.argv[1]), int(sys.argv[2])
    if sys.argv[3] != "--" or not sys.argv[4:]:
        sys.exit("terminal.py <columns> <rows> -- <command...>")
    child, terminal = start(columns, rows, sys.argv[4:])
    woken, wake = os.pipe()
    for descriptor in (0, 1, terminal, woken, wake):
        os.set_blocking(descriptor, False)
    signal.signal(signal.SIGCHLD, lambda *_: None)
    signal.set_wakeup_fd(wake, warn_on_full_buffer=False)

    received, typed, printed = bytearray(), bytearray(), bytearray()
    is_open, busy, looked = True, False, 0.0
    code, over_at = None, 0.0
    while True:
        if code is None:
            ended, status = os.waitpid(child, os.WNOHANG)
            if ended:
                code = os.waitstatus_to_exitcode(status)
                code = 128 - code if code < 0 else code
                over_at = time.monotonic()
        if is_open and code is None and time.monotonic() - looked >= LOOK_EVERY:
            looked = time.monotonic()
            try:
                front = os.tcgetpgrp(terminal)
            except OSError:
                front = child
            if (front not in (0, child)) != busy:
                busy = not busy
                printed += frame(b"b", b"1" if busy else b"0")

        reading = [woken]
        if len(typed) < LARGEST:
            reading.append(0)
        if is_open and len(printed) < PIECE:
            reading.append(terminal)
        writing = ([1] if printed else []) + ([terminal] if typed and is_open else [])
        ready, free, _ = select.select(reading, writing, [], 0 if code is not None and len(printed) < PIECE else LOOK_EVERY)

        if woken in ready:
            read_some(woken)
        if 1 in free:
            write_some(1, printed)
        if terminal in free:
            try:
                write_some(terminal, typed)
            except OSError:
                typed.clear()
        if terminal in ready and (code is None or time.monotonic() - over_at < LAST_WORDS):
            content = read_some(terminal)
            if content:
                printed += frame(b"d", content)
            elif content is not None:
                # Nothing has the terminal open any more.
                is_open = False
                typed.clear()
        elif code is not None and len(printed) < PIECE:
            # The command is over and all that it printed was taken. What it left in the background may still hold the terminal.
            os.set_blocking(1, True)
            printed += frame(b"x", struct.pack(">i", code))
            while printed:
                write_some(1, printed)
            return
        if 0 in ready:
            content = read_some(0)
            if content == b"":
                return
            received += content or b""
            while len(received) >= 5:
                kind, length = received[:1], struct.unpack(">I", received[1:5])[0]
                if length > LARGEST or kind not in (b"d", b"r") or (kind == b"r" and length != 4):
                    sys.exit("That is not a frame.")
                if len(received) < 5 + length:
                    break
                content = bytes(received[5:5 + length])
                del received[:5 + length]
                if kind == b"d":
                    typed += content
                elif is_open:
                    set_size(terminal, *struct.unpack(">HH", content))


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        pass

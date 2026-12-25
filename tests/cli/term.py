"""Drives a terminal program in a pseudo-terminal and shows its screen.

Needs pyte. Used by capture.py; see the steps there.
"""

import codecs
import fcntl
import os
import pty
import select
import signal
import struct
import termios
import time

import pyte
from pyte.screens import Char, HistoryScreen

# pyte leaves out dim. Show it as blink, which nothing here uses.
pyte.graphics.TEXT[2] = "+blink"

KEYS = {
    "enter": "\r", "tab": "\t", "esc": "\x1b", "s-tab": "\x1b[Z", "up": "\x1b[A", "down": "\x1b[B",
    "right": "\x1b[C", "left": "\x1b[D", "home": "\x1b[H", "end": "\x1b[F", "bs": "\x7f", "del": "\x1b[3~",
    "pgup": "\x1b[5~", "pgdn": "\x1b[6~", "space": " ",
}


def key(name: str) -> str:
    if name in KEYS:
        return KEYS[name]
    if name.startswith("c-"):
        return chr(ord(name[2:].upper()) & 0x1F)
    if name.startswith("a-"):
        return "\x1b" + key(name[2:])
    return name


class Screen(HistoryScreen):
    """HistoryScreen with the alternate screen, which pyte leaves out."""

    saved = None

    def set_mode(self, *modes, **kw):
        super().set_mode(*modes, **kw)
        if kw.get("private") and 1049 in modes and self.saved is None:
            self.saved = (self.buffer.copy(), self.cursor.x, self.cursor.y, self.history)
            self.buffer.clear()
            self.history = self.history._replace(top=type(self.history.top)(maxlen=5000))

    def reset_mode(self, *modes, **kw):
        super().reset_mode(*modes, **kw)
        if kw.get("private") and 1049 in modes and self.saved is not None:
            buffer, self.cursor.x, self.cursor.y, self.history = self.saved
            self.buffer.clear()
            self.buffer.update(buffer)
            self.saved = None


class Term:
    def __init__(self, argv, cols, rows, env=None, cwd=None):
        self.cols, self.rows = cols, rows
        self.screen = Screen(cols, rows, history=5000)
        self.stream = pyte.Stream(self.screen)
        self.decode = codecs.getincrementaldecoder("utf-8")("replace").decode
        self.raw = b""
        self.status = None
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            time.sleep(0.05)
            if cwd:
                os.chdir(cwd)
            os.execvpe(argv[0], argv, env or os.environ)
        self.size(cols, rows)
        self.screen.write_process_input = lambda text: os.write(self.fd, text.encode())

    def size(self, cols, rows):
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))

    def resize(self, cols, rows):
        self.cols, self.rows = cols, rows
        self.size(cols, rows)
        self.screen.resize(rows, cols)

    def send(self, text):
        data = text.encode()
        while data:
            data = data[os.write(self.fd, data):]
            self.pump(0)

    def pump(self, wait):
        """Reads what is there within `wait` seconds. False once nothing came."""
        try:
            if not select.select([self.fd], [], [], wait)[0]:
                return False
            data = os.read(self.fd, 65536)
        except OSError:
            return False
        if not data:
            return False
        self.raw += data
        self.stream.feed(self.decode(data))
        return True

    def run(self, seconds):
        end = time.monotonic() + seconds
        while (left := end - time.monotonic()) > 0:
            if not self.pump(left) and not self.alive():
                return

    def until(self, text, seconds=15):
        """Waits until `text` is on the screen or in the scrollback."""
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if text in "\n".join(self.lines()):
                return True
            if not self.pump(0.05) and not self.alive():
                break
        return text in "\n".join(self.lines())

    def alive(self):
        if self.status is None:
            pid, status = os.waitpid(self.pid, os.WNOHANG)
            if pid:
                self.status = os.waitstatus_to_exitcode(status)
        return self.status is None

    def kill(self, sig=signal.SIGKILL):
        if self.alive():
            os.kill(self.pid, sig)

    def close(self):
        """Hangs up and gives the program, or the script around it, time to clean up."""
        os.close(self.fd)
        end = time.monotonic() + 8
        while self.alive() and time.monotonic() < end:
            time.sleep(0.02)
        self.kill()

    def _row(self, line):
        out, col = "", 0
        while col < self.cols:
            data = line[col].data
            out += data
            col += 1
        return out.rstrip()

    def lines(self, history=True):
        rows = list(self.screen.history.top) if history else []
        rows += [self.screen.buffer[y] for y in range(self.rows)]
        return [self._row(row) for row in rows]

    def styled(self, history=True):
        """Each row as text with <style> marks where the style changes."""
        rows = list(self.screen.history.top) if history else []
        rows += [self.screen.buffer[y] for y in range(self.rows)]
        out = []
        for row in rows:
            text, last = "", ""
            for col in range(self.cols):
                char: Char = row[col]
                flags = [n.replace("blink", "dim") for n in ("bold", "blink", "italics", "underscore", "strikethrough", "reverse") if getattr(char, n)]
                style = " ".join(flags + [char.fg if char.fg != "default" else "", "on " + char.bg if char.bg != "default" else ""]).strip()
                if char.data == " " and not char.reverse and not char.underscore and char.bg != "default":
                    style = "on " + char.bg
                    if last.endswith(style):
                        style = last
                if char.data == " " and not char.reverse and not char.underscore and char.bg == "default":
                    style = last
                if style != last:
                    text += f"<{style}>"
                    last = style
                text += char.data
            out.append(text.rstrip())
        return out

    def modes(self):
        """The private modes the program left on."""
        on = {}
        for part in self.raw.split(b"\x1b[?")[1:]:
            digits = part[: len(part) - len(part.lstrip(b"0123456789;"))]
            if digits and part[len(digits):][:1] in (b"h", b"l"):
                for mode in digits.split(b";"):
                    on[int(mode)] = part[len(digits):][:1] == b"h"
        return sorted(m for m, v in on.items() if v)

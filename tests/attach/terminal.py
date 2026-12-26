"""The prompt, transcript, resizing and rewinding in the real terminal. Needs pyte and the byoke binary."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests/daemon"), str(ROOT / "tests/cli")]
from parity import call, start
from term import Term, key

LONG = "words that fill a wide row and need several narrow ones to fit completely"
REPLIES = [
    {"text": "I will look at the notes.", "calls": [["read", {"path": "notes.txt"}], ["read", {"path": "missing.txt"}]]},
    {"text": LONG},
    {"text": "second answer"},
    {"text": "slow words " * 3, "chunks": 30, "delay": 0.3},
    {"text": "branch answer"},
]


def run(binary):
    with tempfile.TemporaryDirectory() as tmp:
        home, work = Path(tmp) / "home", Path(tmp) / "work"
        (work / "src").mkdir(parents=True)
        (work / "notes.txt").write_text("alpha\n")
        (work / "src/painter.txt").write_text("x\n")
        (work / "ignored.log").write_text("x\n")
        (work / ".gitignore").write_text("*.log\n")
        subprocess.run(["git", "init", "-q", work], check=True)
        editor = Path(tmp) / "editor"
        editor.write_text('#!/bin/sh\ntest -t 0 && printf " from outside" >> "$1"\n')
        editor.chmod(0o755)
        with start(binary, home, replies=REPLIES) as (_, rec):
            call(rec, "session", dict(id="root", title="Root", location=dict(directory=str(work)), startup=True))
            env = dict(os.environ, HOME=str(home), TERM="xterm-256color", OPENCODE_API_KEY="test-key",
                       YOKE_OPENCODE_GO_BASE_URL=rec["fake_url"], EDITOR=str(editor))
            env.pop("VISUAL", None)
            term = Term([str(Path(binary).resolve()), "resume", "root"], 100, 30, env=env, cwd=str(work))
            text = lambda: "\n".join(term.lines())
            requests = lambda: [r["body"] for r in map(json.loads, (home / "requests").read_text().splitlines()) if not r["title"]]

            def until(what, seconds=10):
                assert term.until(what, seconds), f"no {what!r} in\n{text()}"

            def gone(what):
                end = time.monotonic() + 5
                while what in text() and time.monotonic() < end:
                    term.run(0.05)
                assert what not in text(), text()

            try:
                until("deepseek")
                # Mentions come from the files Git knows.
                term.send("read @")
                until("painter.txt")
                assert "ignored.log" not in text() and ".git/" not in text(), text()
                term.send("pain" + key("enter"))
                until("read @src/painter.txt")
                assert not (home / "requests").exists() or not requests(), "a mention must not send"
                term.send(key("enter"))
                until("several narrow ones")
                screen = text()
                order = ["I will look at the notes.", "Read  notes.txt", "Read  missing.txt", "✗ Read · ", LONG]
                places = [screen.index(s) for s in order]
                assert places == sorted(places), screen
                assert requests()[0]["messages"][-1]["content"].strip() == "read @src/painter.txt", requests()[0]["messages"][-1]

                # A command runs at once, and the next prompt carries its output.
                term.send("!echo shell-$((20 + 22)); exit 3" + key("enter"))
                until("shell-42")
                until("✗ Exit 3")
                term.run(0.3)
                assert len(requests()) == 2
                term.send("next" + key("enter"))
                until("second answer")
                last = requests()[-1]["messages"]
                assert "Output:\n```\nshell-42\n```\nExit 3" in last[-2]["content"], last[-2]
                assert last[-1]["content"] == "next"

                # A command stops with one Esc.
                term.send("!sleep 30" + key("enter"))
                until("Running command")
                term.send(key("esc"))
                until("✗ Stopped")
                gone("Running command")

                # The output wraps again at the new width, and once only.
                term.resize(40, 30)
                term.run(0.8)
                rows = term.lines()
                assert LONG not in text() and " ".join(r.strip() for r in rows).count(LONG) == 1, text()
                assert text().count("Read  notes.txt") == 1, text()
                term.resize(100, 30)
                term.run(0.8)
                assert text().count(LONG) == 1 and text().count("second answer") == 1, text()

                # Ctrl+G edits the draft elsewhere.
                term.send("draft" + key("c-g"))
                until("draft from outside")
                term.send(key("c-a") + key("c-k"))

                # One Esc stops a turn. Two more, once idle, go back.
                term.send("slow one" + key("enter"))
                until("Thinking")
                term.send(key("esc"))
                until("Stopped current turn")
                gone("Thinking")
                term.run(0.7)
                term.send(key("esc") + key("esc"))
                # The conversation itself, with a mark that skips commands.
                until("▌ slow one")
                screen = "\n".join(term.lines(history=False))
                assert "Edit this prompt" in screen and "  second answer" in screen, screen
                term.send("k")
                until("▌ second answer")
                until("Continue from this answer")
                term.send("g")
                until("▌ read @src")
                term.send("G")
                until("▌ slow one")
                # A click marks a message.
                row = next(i for i, line in enumerate(term.lines(history=False)) if "  next" == line.rstrip()[:6])
                term.send(f"\x1b[<0;5;{row + 1}M\x1b[<0;5;{row + 1}m")
                until("▌ next")
                before = len(term.raw)
                term.send(key("enter"))
                gone("second answer")
                assert term.raw[before:].count(b"\x1b[?2026h") >= 6, "the later messages should dissolve"
                until("› next")
                assert LONG in text() and "slow one" not in text(), text()
                term.send(" again" + key("enter"))
                until("branch answer")
                sent = json.dumps(requests()[-1]["messages"])
                assert "next again" in sent and "second answer" not in sent and "slow one" not in sent
                print("commentary, tools, mentions, commands, resizing, editor, stop and rewind passed in the terminal")
            finally:
                term.close()


TABLE = "| Step | What it does | Cost |\n|---|---|---|\n| parse | reads one line at a time and keeps the state between calls | 12 |\n| check | compares lengths | 1,200 |"


def delegates(binary):
    """`/delegates`: starting, reading, prompting, opening and stopping them."""
    replies = [{"calls": [["command_exec", {"cmd": "sleep 4"}]]}, {"text": f"child done\n\n{TABLE}"},
               {"text": "a further answer"}, {"calls": [["command_exec", {"cmd": "sleep 60"}]]}, {"text": "unused"}]
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "home"
        with start(binary, home, replies=replies) as (_, rec):
            call(rec, "session", dict(id="root", title="Root", location=dict(directory=tmp), startup=True))
            env = dict(os.environ, HOME=str(home), TERM="xterm-256color", OPENCODE_API_KEY="test-key", YOKE_OPENCODE_GO_BASE_URL=rec["fake_url"])
            term = Term([str(Path(binary).resolve()), "resume", "root"], 120, 30, env=env, cwd=tmp)
            text = lambda: "\n".join(term.lines())
            tasks = lambda: call(rec, "session/root/task?view=panel&status=all")[1]["data"]["tasks"]

            def until(what, seconds=8):
                assert term.until(what, seconds), f"no {what!r} in\n{text()}"

            def eventually(check, seconds=6):
                end = time.monotonic() + seconds
                while not check() and time.monotonic() < end:
                    term.run(0.05)
                assert check(), text()

            def shot(name):
                if folder := os.environ.get("UI_TEXT"):
                    Path(folder, name).write_text(text())

            try:
                until("deepseek")
                term.send("/delegates" + key("enter"))
                until("No delegates yet")
                term.send("n")
                until("New delegate ›")
                term.send("Check the parser" + key("enter"))
                until("▌ Check the parser")
                until("Command Exec sleep 4")
                until("1 working")
                shot("working.txt")
                term.send(key("esc"))
                # The rows above the prompt still show it.
                until("↳ Check the parser")
                term.send(key("down"))
                until("› Check the parser")
                term.send(key("enter"))
                until("Delegated task from root")
                until("│ check │ compares lengths")
                until("╰───────┴")
                shot("table.txt")

                # Left shows the delegate among the others. It answers another prompt without being opened.
                term.send(key("left"))
                until("Delegates   Root")
                until("✓ ")
                term.send("j" + "k")
                child = tasks()[0]["childSessionID"]
                term.send(key("left"))
                until("▌ Root")
                term.send("d")
                until("Delegates   Root")
                until("▌ Check the parser")
                term.send("R")
                eventually(lambda: call(rec, f"session/{child}")[1]["data"]["title"] == "Fix the notes")
                until("▌ Fix the notes")
                term.send(key("left"))
                until("▌ Root")
                term.send(key("enter"))
                until("deepseek")
                eventually(lambda: "All folders" not in text())
                term.send("/delegates" + key("enter"))
                until("▌ Fix the notes")
                term.send("mGo on" + key("enter"))
                until("a further answer")
                shot("read.txt")

                # Stopping one that works.
                eventually(lambda: "● " not in text())
                term.run(1)
                term.send("nSleep long" + key("enter"))
                until("sleep 60", 12)
                term.send("gx")
                until("Press x again")
                term.send("x")
                eventually(lambda: any(t["status"] == "cancelled" for t in tasks()))
                until("Stopped")
                print("delegates passed in the terminal")
            finally:
                term.close()


def sidebar(binary):
    """`byoke resume` without an ID, then Left at the start of the prompt."""
    with tempfile.TemporaryDirectory() as tmp:
        home, work, other = Path(tmp) / "home", Path(tmp) / "work", Path(tmp) / "other"
        work.mkdir()
        other.mkdir()
        with start(binary, home, replies=[{"text": "the walrus answer"}, {"text": "slow words " * 5, "chunks": 50, "delay": 0.2}]) as (_, rec):
            for name, title, folder in (("one", "Fix the parser", work), ("two", "Write the notes", work), ("far", "Far away", other)):
                call(rec, "session", dict(id=name, title=title, location=dict(directory=str(folder)), startup=True))
            call(rec, "session/one/prompt", dict(prompt=dict(text="hello")))
            call(rec, "session/one/wait?timeoutMs=8000", {})
            env = dict(os.environ, HOME=str(home), TERM="xterm-256color", OPENCODE_API_KEY="test-key", YOKE_OPENCODE_GO_BASE_URL=rec["fake_url"])
            command = [str(Path(binary).resolve()), "resume"]
            term = Term(command, 120, 30, env=env, cwd=str(home))
            text = lambda: "\n".join(term.lines())
            saved = lambda name: call(rec, f"session/{name}")[1]["data"]

            def until(what):
                assert term.until(what, 8), f"no {what!r} in\n{text()}"

            def eventually(check):
                end = time.monotonic() + 5
                while not check() and time.monotonic() < end:
                    term.run(0.05)
                assert check(), text()

            opened = lambda: eventually(lambda: "All folders" not in text() and "deepseek" in text())

            def shot(name):
                if folder := os.environ.get("UI_TEXT"):
                    Path(folder, name).write_text(text())

            try:
                # Every folder, wherever it was started. The preview shows the conversation.
                until("the walrus answer")
                assert "▌ Fix the parser" in text() and "Write the notes" in text() and "Far away" in text(), text()
                shot("resume.txt")
                term.send("/walrus")
                eventually(lambda: "Far away" not in text() and "Fix the parser" in text())
                term.send(key("enter"))
                opened()
                assert "the walrus answer" in text(), text()

                # A turn goes on while another session is open, each with its own draft.
                term.send("go on" + key("enter"))
                until("Thinking")
                term.send("draft one" + key("home"))
                term.run(0.6)
                term.send(key("left"))
                until("▌ Fix the parser")
                until("● ")
                shot("sidebar.txt")
                term.send("s")
                until("still working")
                term.send("/notes")
                eventually(lambda: "Far away" not in text())
                term.send(key("enter"))
                opened()
                eventually(lambda: "draft one" not in text() and "walrus" not in text())

                # Settling, pinning, renaming and the shelf.
                term.send(key("left"))
                until("▌ Write the notes")
                term.send("s")
                eventually(lambda: saved("two")["archivedAt"])
                until("Settled (1)")
                term.send("G" + key("enter") + "Gs")
                eventually(lambda: not saved("two")["archivedAt"])
                term.send("/far" + key("down") + "pr" + key("c-u") + "Nearby" + key("enter"))
                eventually(lambda: saved("far")["pinned"] and saved("far")["title"] == "Nearby")
                term.send(key("esc"))
                until("★ Nearby")
                until("Press / to search")
                term.send("n")
                opened()
                assert str(other)[-6:] in text(), text()
                term.send(key("left"))
                until("All folders")
                term.send("/parser" + key("enter"))
                until("› draft one")
            finally:
                term.close()
            piped = subprocess.run(command, env=env, cwd=work, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=10)
            assert "Fix the parser" in piped.stdout and "byoke resume ID" in piped.stdout, piped
            print("the sessions sidebar passed in the terminal")


if __name__ == "__main__":
    sidebar(sys.argv[1])
    run(sys.argv[1])
    delegates(sys.argv[1])

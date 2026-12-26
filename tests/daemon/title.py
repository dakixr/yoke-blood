"""Titles are asked for beside the first turn, with the turn's own request, and never delay it."""

import json
from pathlib import Path
import sys
import tempfile
import time

from parity import call, start


def rows(home):
    return [json.loads(line) for line in (home / "requests").read_text().splitlines()]


def until(check, seconds=4):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if value := check():
            return value
        time.sleep(0.03)
    raise AssertionError("timed out")


def run(binary):
    replies = [
        {"calls": [["command_exec", dict(cmd="sleep 2")]]},
        {"text": "Done"},
        {"text": "Second"},
        {"text": "slow words", "chunks": 10, "delay": 0.4},
    ]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        home = root / "home"
        with start(binary, home, replies=replies) as (_, rec):
            session = lambda name: call(rec, "session/" + name)[1]["data"]
            state = lambda name: call(rec, "session/active")[1]["data"].get(name, {})
            for name in ("s", "stopped", "named"):
                call(rec, "session", dict(id=name, location=dict(directory=str(root)), startup=True))
            call(rec, "session/s/prompt", dict(prompt=dict(text="Fix my notes")))

            # The title lands while the first turn is still busy with its tool.
            assert until(lambda: session("s")["title"]) == "Fix the notes"
            assert state("s")["state"] == "running" and state("s")["activity"] == "Thinking"
            call(rec, "session/s/wait?timeoutMs=8000", {})
            turns = [r["body"] for r in rows(home) if not r["title"]]
            title, = [r["body"] for r in rows(home) if r["title"]]
            assert title["messages"][:-1] == turns[0]["messages"]
            assert title["messages"][-1]["content"].startswith("Create a concise title")
            assert {k: v for k, v in title.items() if k != "messages"} == {k: v for k, v in turns[0].items() if k != "messages"}
            assert title["tools"] and len(title["messages"]) > 2

            # The exchange leaves no trace in the conversation, and later turns ask for nothing.
            call(rec, "session/s/prompt", dict(prompt=dict(text="Again")))
            call(rec, "session/s/wait?timeoutMs=8000", {})
            assert sum(r["title"] for r in rows(home)) == 1
            assert "concise title" not in json.dumps([r["body"] for r in rows(home) if not r["title"]])
            assert "concise title" not in json.dumps(call(rec, "session/s/message")[1])

            # Regenerating reads the same context as the next turn would.
            call(rec, "session/s/title/regenerate", {})
            again = rows(home)[-1]["body"]
            assert again["messages"][0] == turns[0]["messages"][0] and again["tools"] == turns[0]["tools"]
            assert any(m["content"] == "Again" for m in again["messages"])

            # Stopping the turn does not lose the title, and a chosen title wins.
            call(rec, "session/stopped/prompt", dict(prompt=dict(text="Stop me")))
            call(rec, "session/stopped/interrupt", {})
            assert until(lambda: session("stopped")["title"]) == "Fix the notes"
            call(rec, "session/named/prompt", dict(prompt=dict(text="Mine")))
            call(rec, "session/named", dict(title="My title"), "PATCH")
            call(rec, "session/named/wait?timeoutMs=8000", {})
            time.sleep(0.5)
            assert session("named")["title"] == "My title"
    print("parallel title, shared context, regeneration, stop and rename passed")


if __name__ == "__main__":
    run(sys.argv[1])

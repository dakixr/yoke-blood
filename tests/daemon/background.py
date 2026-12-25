"""Cross-turn command ownership and abrupt shutdown with a disposable HOME."""

import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

from parity import call, start


def turn(r, text):
    assert call(r, "session/test/prompt", dict(prompt=dict(text=text)))[0] == 200
    state = call(r, "session/test/wait?timeoutMs=5000", {})[1]["data"]
    assert state["state"] == "idle", state


def alive(pid):
    row = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True
    )
    return bool(row.stdout.strip()) and not row.stdout.strip().startswith("Z")


def run(binary, how, python=False):
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        root = Path(tmp)
        home = root / "home"
        config = root / ".yoke"
        config.mkdir()
        (config / "config.json").write_text('{"capabilities":{"shell":"allow"}}')
        cmd = "echo $$ $PPID > pid; echo ready; read a; echo got-$a; read b"
        if how == "notice":
            cmd = "echo $$ $PPID > pid; read a; echo complete"
        replies = []
        for name, args in [
            ("command_exec", dict(argv=["/bin/sh", "-c", cmd], mode="background")),
            ("process_read", dict(sessions=[dict(session_id="$session0")], wait_ms=0)),
            ("process_input", dict(session_id="$session0", chars="abc\n")),
            ("process_cancel", dict(session_id="$session0")),
        ]:
            replies.extend([dict(calls=[[name, args]]), dict(text="ok")])
        if how in ("worker", "crash"):
            replies = replies[:2] + [dict(text="ok")] * 2
        if how == "interrupt":
            replies = replies[:2] + [dict(text="slow reply", chunks=3, delay=1)]
        if how == "notice":
            replies = replies[:2] + [dict(text="noted"), dict(text="done")]
        with start(binary, home, python=python, replies=replies) as (p, r):
            assert (
                call(r, "session", dict(id="test", location=dict(directory=tmp)))[0]
                == 200
            )
            turn(r, "start")
            for _ in range(100):
                if (root / "pid").exists():
                    break
                time.sleep(0.02)
            child, worker = map(int, (root / "pid").read_text().split())
            assert alive(child)
            if how == "interrupt":
                assert (
                    call(r, "session/test/prompt", dict(prompt=dict(text="slow")))[0]
                    == 200
                )
                time.sleep(0.25)
                assert call(r, "session/test/interrupt", {})[1]["data"]["interrupted"]
                assert (
                    call(r, "session/test/wait?timeoutMs=5000", {})[1]["data"]["state"]
                    == "idle"
                )
                assert alive(child)
                assert call(r, "daemon/stop", {})[0] == 200
                p.wait(timeout=4)
            elif how == "notice":
                for _ in range(100):
                    rows = call(r, "process?sessionID=test")[1]["data"]
                    if rows:
                        break
                    time.sleep(0.025)
                assert rows
                assert (
                    call(
                        r,
                        "process/" + rows[0]["processID"] + "/stdin",
                        dict(text="go\n"),
                    )[0]
                    == 200
                )
                for _ in range(100):
                    if not alive(child):
                        break
                    time.sleep(0.02)
                turn(r, "continue")
                turn(r, "again")
                messages = [
                    json.loads(x)["body"]["messages"]
                    for x in (home / "requests").read_text().splitlines()
                    if not json.loads(x)["title"]
                ]
                for request in messages[-2:]:
                    assert str(request).count("Automatic command lifecycle notice") == 1
            elif how == "tools":
                turn(r, "read")
                turn(r, "write")
                turn(r, "stop")
                messages = [
                    json.loads(x)["body"]["messages"]
                    for x in (home / "requests").read_text().splitlines()
                    if not json.loads(x)["title"]
                ][-1]
                results = [
                    json.loads(m["content"]) for m in messages if m["role"] == "tool"
                ]
                assert "ready" in str(results[1]) and "got-abc" in str(results[2]), (
                    results
                )
                assert not results[-1]["running"], results
            elif how == "stop":
                assert call(r, "daemon/stop", {})[0] == 200
                p.wait(timeout=4)
            elif how == "daemon":
                p.kill()
                p.wait(timeout=4)
            else:
                assert worker != p.pid
                assert (
                    int(
                        subprocess.check_output(
                            ["ps", "-o", "ppid=", "-p", str(worker)]
                        )
                    )
                    == p.pid
                )
                assert (
                    call(r, "session", dict(id="other", location=dict(directory=tmp)))[
                        0
                    ]
                    == 200
                )

                def other_turn():
                    assert (
                        call(
                            r,
                            "session/other/prompt",
                            dict(prompt=dict(text="continue")),
                        )[0]
                        == 200
                    )
                    assert (
                        call(r, "session/other/wait?timeoutMs=5000", {})[1]["data"][
                            "state"
                        ]
                        == "idle"
                    )

                other_turn()
                os.kill(worker, signal.SIGKILL if how == "worker" else signal.SIGABRT)
                other_turn()
                assert call(r, "health")[0] == 200
            for _ in range(100):
                if not alive(child):
                    break
                time.sleep(0.03)
            if alive(child):
                os.kill(child, signal.SIGKILL)
                raise AssertionError(f"child survived {how}")
            print(how, "passed")


if __name__ == "__main__":
    for case in sys.argv[2:] or [
        "tools",
        "notice",
        "interrupt",
        "stop",
        "worker",
        "daemon",
        "crash",
    ]:
        run(sys.argv[1], case)

"""Run with pyte, PYTHON_YOKE and ATTACH_PROBE set. No running daemon required."""

import contextlib
import http.client
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import time

from drop import drop_once
from fixture import ROOT, fixture

sys.path.insert(0, str(ROOT / "tests/cli"))
from term import Term


def api(f, path, method="GET", body=None):
    with contextlib.closing(http.client.HTTPConnection("yoke", timeout=5)) as c:
        c.sock = socket.socket(socket.AF_UNIX)
        c.sock.settimeout(5)
        c.sock.connect(f.info["socket"])
        c.request(
            method,
            "/api/v1/" + path,
            json.dumps(body) if body is not None else None,
            {"Content-Type": "application/json"},
        )
        response = c.getresponse()
        value = json.load(response)
        assert response.status < 300, value.get("error")
        return value["data"]


def wait(condition, seconds=8):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if condition():
            return
        time.sleep(0.05)
    raise AssertionError("timed out")


def screen(term, text, timeout=8):
    assert term.until(text, timeout), (text, term.lines()[-32:])


def ui(f, session=""):
    t = Term(
        [str(f.probe)], 110, 30, env=dict(f.env, ATTACH_RESUME=session), cwd=f.root
    )
    f.stack.callback(t.close)
    screen(t, "Version")
    return t


def headless():
    with fixture(
        [
            {"calls": [["read", {"path": "notes.txt"}]]},
            {"text": "first answer"},
            {"text": "second answer"},
            {"text": "interrupted", "chunks": 10, "delay": 1},
        ]
    ) as f:

        def run(expected):
            p = f.spawn(
                [f.probe, "-p", "read"], stdout=subprocess.PIPE, stderr=subprocess.PIPE
            )
            out, err = p.communicate(timeout=15)
            assert p.returncode == 0 and out.decode() == expected + "\n", (
                p.returncode,
                out,
                err,
            )

        run("first answer")
        sid = api(f, "session")[0]["id"]
        f.env["ATTACH_RESUME"] = sid
        if f.info["port"]:
            f.env.pop("ATTACH_SOCKET")
            f.env.update(
                ATTACH_ADDRESS=f"127.0.0.1:{f.info['port']}",
                ATTACH_TOKEN=f.info["token"],
            )
        run("second answer")
        p = f.spawn([f.probe, "-p", "wait"])
        wait(lambda: api(f, "session/active").get(sid, {}).get("state") == "running")
        p.send_signal(signal.SIGINT)
        assert p.wait(8) == 130
        wait(
            lambda: api(f, "session/active").get(sid, {}).get("state", "idle") == "idle"
        )
        f.env.update(ATTACH_SOCKET=str(f.root / "absent"))
        assert (
            f.spawn([f.probe, "-p", "missing"], stderr=subprocess.DEVNULL).wait(5) == 1
        )
        print("headless passed", flush=True)


def human():
    with fixture(
        [
            {"calls": [["command_exec", {"command": "echo permission"}]]},
            {
                "calls": [
                    [
                        "request_user_input",
                        {"question": "Pick a fruit", "options": ["Pear", "Apple"]},
                    ]
                ]
            },
            {"text": "finished questions"},
        ]
    ) as f:
        t = ui(f)
        sid = api(f, "session")[0]["id"]
        base = f"session/{sid}"
        api(
            f,
            base + "/client",
            "PUT",
            dict(
                owner="test-acp",
                kind="acp",
                mode="approval-required",
                env=f.env,
                cwd=str(f.root),
            ),
        )
        api(
            f,
            base + "/prompt",
            "POST",
            {"clientID": "test-acp", "prompt": {"text": "ask"}},
        )
        screen(t, "Allow command_exec?")
        t.send("\r")
        screen(t, "Pick a fruit")
        t.send("\x1b[B\r")
        screen(t, "finished questions")
        assert "Apple" in f.log.read_text()
        print("permission and question passed", flush=True)


def restart():
    with fixture(
        [
            {"text": "shared answer"},
            {"text": "slow", "chunks": 8, "delay": 1},
            {"text": "after restart"},
        ]
    ) as f:
        a = ui(f)
        sid = api(f, "session")[0]["id"]
        b = ui(f, sid)
        wait(lambda: len(api(f, f"session/{sid}/client")["owners"]) == 2)
        a.send("shared prompt\r")
        for t in (a, b):
            screen(t, "shared answer")
            assert "\n".join(t.lines()).count("shared prompt") == 1
        a.send("crash now\r")
        wait(lambda: f.log.read_text().count("crash now") > 0)
        f.daemon.kill()
        f.daemon.wait()
        screen(a, "Lost the daemon")
        f.start()
        for t in (a, b):
            screen(t, "Reconnected")
        wait(lambda: len(api(f, f"session/{sid}/client")["owners"]) == 2)
        b.send("continue here\r")
        for t in (a, b):
            screen(t, "after restart")
            assert "\n".join(t.lines()).count("shared answer") == 1
        b.send("\x03")
        b.run(0.5)
        wait(lambda: len(api(f, f"session/{sid}/client")["owners"]) == 1)

        def usage():
            parts = Path(f"/proc/{a.pid}/stat").read_text().split()
            return int(parts[13]) + int(parts[14]), int(parts[23]) * os.sysconf(
                "SC_PAGE_SIZE"
            )

        start, _ = usage()
        a.run(3)
        end, mem = usage()
        print(
            f"restart and two clients passed, idle CPU {(end - start) / os.sysconf('SC_CLK_TCK') / 3:.2%}, RSS {mem / 2**20:.1f} MiB",
            flush=True,
        )


def replay():
    with fixture([{"text": "answer across disconnect"}]) as f, drop_once(f) as cut:
        t = ui(f)
        t.send("please reconnect\r")
        screen(t, "Reconnected")
        screen(t, "answer across disconnect")
        t.run(0.4)
        assert cut.is_set()
        assert "\n".join(t.lines()).count("answer across disconnect") == 1
        print("history replay passed", flush=True)


def images():
    import base64

    with fixture([{"text": "image answer"}]) as f:
        image = f.root / "sample.png"
        image.write_bytes(
            base64.b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYGAAAAAEAAH2FzhVAAAAAElFTkSuQmCC"
            )
        )
        t = ui(f)
        sid = api(f, "session")[0]["id"]
        t.send("/image sample.png\r")
        wait(lambda: api(f, f"session/{sid}/queue")["pendingImages"] == [str(image)])
        t.send("inspect image\r")
        screen(t, "image answer")
        assert not api(f, f"session/{sid}/queue")["pendingImages"]
        t.send("\x03")
        t.run(0.4)
        resumed = ui(f, sid)
        screen(resumed, "image answer")
        resumed.send("/fork\r")
        screen(resumed, "Forked session")
        assert len(api(f, "session")) == 2
        resumed.send("/new\r")
        screen(resumed, "Started new session")
        assert len(api(f, "session")) == 3
        print("image, resume, fork and new passed", flush=True)


def controls():
    with fixture([{"text": "control answer"}]) as f:
        t = ui(f)
        sid = api(f, "session")[0]["id"]
        base = f"session/{sid}"
        original = api(f, base)["selection"]["reasoningEffort"]
        t.send("\x1b[Z")
        wait(lambda: api(f, base)["selection"]["reasoningEffort"] != original)
        t.send("/skill demo\r")
        screen(t, "Activated skill: demo")
        t.send("check the notes\r")
        screen(t, "control answer")
        t.send("/title Manual title\r")
        screen(t, "Updated session title: Manual title")
        t.send("/regenerate-title\r")
        screen(t, "Updated session title: Fix the notes")
        t.send("/tree\r")
        screen(t, "l label")
        t.send("l")
        screen(t, "Label (empty clears)")
        t.send("milestone\r")
        screen(t, "[milestone]")
        assert any(e["label"] == "milestone" for e in api(f, base + "/tree")["entries"])
        print("effort, skills, title and label passed", flush=True)


def conflict():
    with fixture([{"text": "slow", "chunks": 10, "delay": 1}]) as f:
        t = ui(f)
        sid = api(f, "session")[0]["id"]
        base = f"session/{sid}"
        t.send("start\r")
        wait(lambda: api(f, "session/active").get(sid, {}).get("state") == "running")
        t.send("queued prompt\t")
        screen(t, "queued 1:")
        t.send("\x18q")
        screen(t, "q save")
        api(
            f,
            base + "/prompt",
            "POST",
            {"delivery": "queue", "prompt": {"text": "another client"}},
        )
        t.send(" q")
        screen(t, "Queue changed while the manager was open")
        assert len(api(f, base + "/queue")["items"]) == 2
        t.send("/compact\r")
        screen(t, "Compaction failed")
        print("queue conflict and busy session passed", flush=True)


def mcp():
    with fixture([{"text": "test"}]) as f:
        folder = f.root / ".yoke"
        folder.mkdir(exist_ok=True)
        server = {
            "command": sys.executable,
            "args": [str(ROOT / "tests/parity/mcp/server.py"), str(f.home / "trace")],
        }
        (folder / "mcp.json").write_text(json.dumps({"mcpServers": {"demo": server}}))
        t = ui(f)
        sid = api(f, "session")[0]["id"]
        t.send("/mcp demo\r")
        screen(t, "MCP server: demo")
        t.send("\r")
        screen(t, "MCP tools: demo")
        t.send("\r")
        screen(t, "Apply MCP change where?")
        t.send("\r")
        wait(lambda: "echo" in api(f, f"session/{sid}/mcp")[0]["disabledTools"])
        print("MCP tool selection passed", flush=True)


if __name__ == "__main__":
    for case in [headless, human, restart, replay, images, controls, conflict, mcp]:
        if not sys.argv[1:] or case.__name__ in sys.argv[1:]:
            case()

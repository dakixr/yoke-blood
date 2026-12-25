"""Run only with synthetic homes. Pass the probe and Python Yoke executables."""

import contextlib
import http.client
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]


@contextlib.contextmanager
def process(args, directory, **extra):
    env = dict(
        PATH="/usr/bin:/bin", HOME=str(directory), PYTHONDONTWRITEBYTECODE="1", **extra
    )
    with subprocess.Popen(
        args, cwd=directory, env=env, stdout=subprocess.PIPE, text=True
    ) as p:
        try:
            yield p
        finally:
            if p.poll() is None:
                p.terminate()
                try:
                    p.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    p.kill()


@contextlib.contextmanager
def start(binary, home, python=False, replies=None):
    home.mkdir(exist_ok=True)
    (home / "scenario").write_text(json.dumps(replies or [{"text": "Test reply"}]))
    args = [
        "/usr/bin/python3",
        ROOT / "tests/parity/fake_model.py",
        "scenario",
        "requests",
    ]
    with process(args, home) as model:
        port = int(model.stdout.readline())
        with process(
            [
                Path(binary).resolve(),
                "serve",
                "--daemon",
                "--port",
                "0",
                "--no-idle-exit",
            ],
            home,
            OPENCODE_API_KEY="test-key",
            YOKE_OPENCODE_GO_BASE_URL=f"http://127.0.0.1:{port}",
        ) as p:
            path = home / (".yoke" if python else ".yoke-blood") / "daemon.json"
            for _ in range(250):
                if p.poll() is not None:
                    raise RuntimeError(f"server exited {p.returncode}")
                if path.exists():
                    record = json.loads(path.read_text())
                    if record["pid"] == p.pid:
                        assert path.stat().st_mode & 0o777 == 0o600
                        record["fake_url"] = f"http://127.0.0.1:{port}"
                        yield p, record
                        return
                time.sleep(0.04)
            raise TimeoutError("no discovery record")


def call(rec, path, body=None, method=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=8)
    try:
        c.request(
            method or ("GET" if body is None else "POST"),
            "/api/v1/" + path,
            None if body is None else json.dumps(body),
            headers
            if headers is not None
            else {
                "Authorization": "Bearer " + rec["token"],
                "Content-Type": "application/json",
            },
        )
        r = c.getresponse()
        return r.status, json.loads(r.read())
    finally:
        c.close()


def events(rec):
    c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=5)
    c.request(
        "GET", "/api/v1/event", headers={"Authorization": "Bearer " + rec["token"]}
    )
    r = c.getresponse()
    assert r.status == 200
    return c, r


def collect(r):
    captured = []
    while True:
        line = r.readline()
        assert line
        if not line.startswith(b"data:"):
            continue
        v = json.loads(line[5:])
        assert {
            "type",
            "time",
            "id",
            "sessionID",
            "location",
            "data",
            "durable",
        } <= v.keys()
        captured.append((v["type"], sorted(v["data"]), v["data"].get("phase")))
        if v["type"] == "session.active.changed" and v["data"].get("state") == "idle":
            break
    # The title request races the main model in Python.
    assert sum(e[0] == "session.updated" for e in captured) == 1
    return [e for e in captured if e[0] != "session.updated"]


def normalized(path, value):
    if path == "health":
        return value["data"]["healthy"], value["data"]["protocolVersion"]
    if path == "capabilities":
        for feature in ["mcp", "processInspector"]:
            value["data"]["features"].pop(feature)
    if path == "session":
        value["data"].pop("time")
        value["data"].pop("databasePath")
    if path.endswith("prompt"):
        value["data"].pop("timeCreated")
    if path.endswith("message"):
        for message in value["data"]:
            message.pop("id")
            message.pop("timeCreated")
    if path.endswith("history"):
        return [
            (e["type"], e["data"].get("phase"), e["durable"]["seq"])
            for e in value["data"]
        ]
    return value


def run(exes):
    with tempfile.TemporaryDirectory() as temp, contextlib.ExitStack() as stack:
        root = Path(temp)
        services = [
            stack.enter_context(start(exe, root / str(i), bool(i)))
            for i, exe in enumerate(exes)
        ]
        streams = [events(rec) for _, rec in services]
        for c, r in streams:
            stack.callback(c.close)
            stack.callback(r.close)
        session = {
            "id": "parity",
            "location": {"directory": temp},
            "selection": {
                "provider": "opencode-go",
                "model": "deepseek-v4.1-flash",
                "reasoningEffort": "high",
            },
        }
        for path, body in [
            ("health", None),
            ("capabilities", None),
            ("session", session),
            ("session/parity/prompt", {"id": "inp_one", "prompt": {"text": "Hello!"}}),
            ("session/parity/wait?timeoutMs=5000", {}),
            ("session/parity/message", None),
            ("session/parity/history", None),
            ("session/parity/queue", None),
            ("session/active", None),
        ]:
            results = []
            for _, rec in services:
                status, result = call(rec, path, body)
                assert status == 200, (path, status, result)
                results.append(normalized(path, result))
            assert all(value == results[0] for value in results), (path, results)
            print("matched", path)
        sequences = [collect(r) for _, r in streams]
        assert all(seq == sequences[0] for seq in sequences), sequences
        print("matched live event order and payload fields, allowing title race")


if __name__ == "__main__":
    run(sys.argv[1:])

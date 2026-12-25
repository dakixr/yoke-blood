"""Foreground address, fake browser, admin output and compatible upgrades."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
from parity import call, start


def run(binary):
    exe = Path(binary).resolve()
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        root = Path(tmp)
        home = root / "home"
        home.mkdir()
        env = dict(
            PATH=f"{tmp}:/usr/bin:/bin", HOME=str(home), YOKE_BLOOD_DAEMON_PORT="0"
        )
        for cmd in ["open", "xdg-open"]:
            browser = root / cmd
            browser.write_text('#!/bin/sh\nprintf "%s" "$1" > "$HOME/url"\n')
            browser.chmod(0o700)

        def command(*args, check=True):
            return subprocess.run(
                [exe, *args],
                env=env,
                cwd=home,
                capture_output=True,
                timeout=10,
                check=check,
                text=True,
            )

        record = home / ".yoke-blood/daemon.json"
        assert command("daemon", "status", check=False).stderr
        with subprocess.Popen(
            [exe, "serve", "--port", "0"],
            env=env,
            cwd=home,
            stdout=subprocess.PIPE,
            text=True,
        ) as p:
            try:
                url = p.stdout.readline().strip()
                r = json.loads(record.read_text())
                assert url == f"http://127.0.0.1:{r['port']}/#token={r['token']}"
                assert (
                    command("serve", "--open").stdout.strip()
                    == url
                    == (home / "url").read_text()
                )
                assert str(p.pid) in command("daemon", "status").stdout
                assert (
                    json.loads(command("daemon", "status", "--json").stdout)["data"][
                        "pid"
                    ]
                    == p.pid
                )
                assert "stopped" in command("daemon", "stop").stdout
                assert p.wait(timeout=3) == 0
            finally:
                if p.poll() is None:
                    p.terminate()
        old = root / "previous"
        raw = exe.read_bytes()
        assert b"yoke-blood-0.3.1" in raw
        old.write_bytes(raw.replace(b"yoke-blood-0.3.1", b"yoke-blood-0.0.9"))
        old.chmod(0o700)
        with start(
            old, home, replies=[dict(text="slow text", chunks=3, delay=0.5)]
        ) as (p, r):
            assert (
                call(
                    r,
                    "session",
                    dict(id="upgrade", title="Upgrade", location=dict(directory=tmp)),
                )[0]
                == 200
            )
            assert (
                call(r, "session/upgrade/prompt", dict(prompt=dict(text="go")))[0]
                == 200
            )
            assert "busy daemon" in command("probe-stream").stderr
            assert p.poll() is None
            assert (
                call(r, "session/upgrade/wait?timeoutMs=5000", {})[1]["data"]["state"]
                == "idle"
            )
            try:
                command("probe-stream")
                assert p.wait(timeout=3) == 0
                assert json.loads(record.read_text())["pid"] != p.pid
            finally:
                command("daemon", "stop", "--force", check=False)
        print("foreground web URL, open, status, stop and busy/idle upgrades passed")


if __name__ == "__main__":
    run(sys.argv[1])

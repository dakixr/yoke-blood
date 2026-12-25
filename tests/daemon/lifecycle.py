"""Run a private self-starting daemon for lease and lifecycle tests."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import http.client
from parity import call, start


def run(binary):
    exe = Path(binary).resolve()
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp)
        env = dict(HOME=tmp, PATH="/usr/bin:/bin", YOKE_BLOOD_DAEMON_PORT="0")

        def command(*args, check=True):
            return subprocess.run(
                [exe, *args],
                cwd=home,
                env=env,
                check=check,
                capture_output=True,
                timeout=10,
            )

        record = home / ".yoke-blood/daemon.json"
        try:
            assert b"server.connected" in command("probe-stream").stderr
            r = json.loads(record.read_text())
            assert (
                command("serve", "--daemon", "--port", "0", check=False).returncode == 1
            )
            assert (
                json.loads(command("daemon", "status", "--json").stdout)["data"]["pid"]
                == r["pid"]
            )
            command("daemon", "restart")
            fresh = json.loads(record.read_text())
            assert fresh["pid"] != r["pid"] and fresh["token"] != r["token"]
            command("daemon", "stop")
            assert not record.exists()
            command("resume")
            r = json.loads(record.read_text())
            c = http.client.HTTPConnection("127.0.0.1", r["port"], timeout=3)
            c.request(
                "GET",
                "/api/v1/daemon/lease?client=probe",
                headers={"Authorization": "Bearer " + r["token"]},
            )
            stream = c.getresponse()
            assert stream.status == 200
            time.sleep(5.5)
            assert call(r, "daemon")[1]["data"]["leases"]
            stream.close()
            c.close()
            for _ in range(65):
                if not record.exists():
                    break
                time.sleep(0.1)
            assert not record.exists()
            assert not (home / ".yoke").exists()
            print("autostart, stream client, lock, control, lease, idle exit passed")
        finally:
            if record.exists():
                command("daemon", "stop", "--force", check=False)


def queue(binary):
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(
            binary,
            Path(tmp) / "home",
            replies=[dict(text="reply", chunks=2, delay=0.3)],
        ) as (_, r),
    ):
        assert call(r, "session", dict(id="q", location=dict(directory=tmp)))[0] == 200
        path = "session/q/"

        def prompt(name):
            return dict(id=name, prompt=dict(text=name), delivery="steer")

        assert call(r, path + "prompt", prompt("a"))[0] == 200
        assert call(r, path + "prompt", prompt("b"))[0] == 200
        assert call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
        assert call(r, path + "input/a")[1]["data"]["outcome"] == "stopped"
        assert call(r, path + "input/b")[1]["data"]["outcome"] == "completed"
        revision = call(r, path + "queue")[1]["data"]["revision"]
        patch = dict(
            expectedRevision=revision,
            operations=[],
            admissions=[prompt("c"), prompt("c")],
            resume=False,
        )
        assert call(r, path + "queue", patch, "PATCH")[0] == 409
        assert call(r, path + "queue")[1]["data"]["items"] == []
        patch["admissions"][1] = prompt("d")
        assert call(r, path + "queue", patch, "PATCH")[0] == 200
        assert call(r, path + "queue", patch, "PATCH")[0] == 409
        assert call(r, path + "input/d/cancel", {})[0] == 200
        assert call(r, path + "queue/resume", {})[0] == 200
        assert call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
        assert call(r, path + "input/c")[1]["data"]["outcome"] == "completed"
        print(
            "steering, atomic admissions, revision conflict, cancel, queue resume passed"
        )


if __name__ == "__main__":
    queue(sys.argv[1])
    run(sys.argv[1])

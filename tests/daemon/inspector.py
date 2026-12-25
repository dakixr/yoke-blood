"""A foreground command blocked on stdin is still inspectable and controllable."""

from pathlib import Path
import sys
import tempfile
import time
from parity import call, start


def run(binary, python=False):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / ".yoke").mkdir()
        (root / ".yoke/config.json").write_text('{"capabilities":{"shell":"allow"}}')
        replies = [
            dict(
                calls=[
                    [
                        "command_exec",
                        dict(
                            argv=[
                                "/bin/sh",
                                "-c",
                                "echo ready; read a; echo got-$a; read b",
                            ]
                        ),
                    ]
                ]
            ),
            dict(text="done"),
        ]
        with start(binary, root / "home", python=python, replies=replies) as (_, r):
            assert (
                call(r, "session", dict(id="test", location=dict(directory=tmp)))[0]
                == 200
            )
            assert (
                call(r, "session/test/prompt", dict(prompt=dict(text="go")))[0] == 200
            )

            def ready(text):
                for _ in range(100):
                    rows = call(r, "process?sessionID=test")[1]["data"]
                    if rows and text in rows[0]["output"]["tail"]:
                        return rows[0]
                    time.sleep(0.04)
                raise AssertionError(rows)

            row = ready("ready")
            path = "process/" + row["processID"]
            assert call(r, path)[1]["data"]["pid"] == row["pid"]
            page = call(r, path + "/output")[1]
            assert "ready" in page["data"][0]["text"]
            assert call(r, path + "/stdin", dict(text="abc\n"))[0] == 200
            ready("got-abc")
            assert "got-abc" in str(
                call(r, path + "/output?afterSeq=" + str(page["cursor"]["next"]))
            )
            assert (
                call(r, "session/test/tool-call")[1]["data"][0]["status"] == "running"
            )
            if not python:
                assert "ready" in str(call(r, "session/test/tool-call/call_0_0/output"))
            assert call(r, path + "/signal", dict(signal="terminate"))[0] == 200
            assert (
                call(r, "session/test/wait?timeoutMs=5000", {})[1]["data"]["state"]
                == "idle"
            )
            assert call(r, path + "/stdin", dict(text="x"))[0] == 409
            print(
                "live process, tool replay, exclusive cursor, stdin and termination passed"
            )


if __name__ == "__main__":
    for i, exe in enumerate(sys.argv[1:]):
        run(exe, bool(i))

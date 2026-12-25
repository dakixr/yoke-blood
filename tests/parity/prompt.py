"""Check interactive and headless prompts with uv run --with pyte tests/parity/prompt.py BINARY."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "cli"))
from term import Term


def expect(term, text):
    deadline = time.monotonic() + 10
    while not any(text in line for line in term.lines()):
        assert term.alive() and time.monotonic() < deadline, term.lines()
        term.run(0.05)


app = Path(sys.argv[1]).resolve()
model = Path(__file__).with_name("fake_model.py").resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    (root / "scenario").write_text(
        json.dumps(
            [{"text": "First reply"}, {"text": "Next reply"}, {"text": "Test reply"}]
        )
    )
    env = {"HOME": tmp, "PATH": os.environ["PATH"], "OPENCODE_API_KEY": "test"}
    with subprocess.Popen(
        [sys.executable, "-B", model, "scenario", "requests"],
        cwd=root,
        env=env,
        stdout=subprocess.PIPE,
        text=True,
    ) as server:
        try:
            port = int(server.stdout.readline())
            env["YOKE_OPENCODE_GO_BASE_URL"] = f"http://127.0.0.1:{port}"
            term = Term(
                [str(app), "prompt here"],
                90,
                24,
                env=dict(env, TERM="xterm-256color"),
                cwd=root,
            )
            try:
                expect(term, "First reply")
                term.send("follow up\r")
                expect(term, "Next reply")
                term.send("\x04")
                term.run(0.5)
            finally:
                term.close()
            for args in (["--headless", "prompt here"], ["-p", "prompt here"]):
                result = subprocess.run(
                    [app, *args],
                    cwd=root,
                    env=env,
                    input="",
                    text=True,
                    capture_output=True,
                    timeout=10,
                    check=True,
                )
                assert result.stdout.strip() == "Test reply", result
            rows = [
                json.loads(line)
                for line in (root / "requests").read_text().splitlines()
            ]
            prompts = [
                r["body"]["messages"][-1]["content"] for r in rows if not r["title"]
            ]
            assert prompts == [
                "prompt here",
                "follow up",
                "prompt here",
                "prompt here",
            ], prompts
            print("Interactive follow-up and both headless flags passed")
        finally:
            server.terminate()
            subprocess.run([app, "daemon", "stop"], cwd=root, env=env, timeout=10)

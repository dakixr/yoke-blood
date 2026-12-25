"""Exercise both one-shot CLI forms against the same local model."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

app = Path(sys.argv[1]).resolve()
model = Path(__file__).with_name("fake_model.py").resolve()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    (root / "scenario").write_text(json.dumps([{"text": "Test reply"}]))
    env = {"HOME": tmp, "PATH": os.environ["PATH"], "OPENCODE_API_KEY": "test"}
    with subprocess.Popen(
        [sys.executable, "-B", model, "scenario", "requests"],
        cwd=root, env=env, stdout=subprocess.PIPE, text=True,
    ) as server:
        try:
            port = int(server.stdout.readline())
            env["YOKE_OPENCODE_GO_BASE_URL"] = f"http://127.0.0.1:{port}"
            for args in (["prompt here"], ["--headless", "prompt here"]):
                result = subprocess.run(
                    [app, *args], cwd=root, env=env, input="", text=True,
                    capture_output=True, timeout=10, check=True,
                )
                assert result.stdout.strip() == "Test reply", result
            rows = [json.loads(line) for line in (root / "requests").read_text().splitlines()]
            prompts = [r["body"]["messages"][-1]["content"] for r in rows if not r["title"]]
            assert prompts == ["prompt here"] * 2, prompts
            print("Both prompts returned the same answer and exited")
        finally:
            server.terminate()
            subprocess.run([app, "daemon", "stop"], cwd=root, env=env, timeout=10)

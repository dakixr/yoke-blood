"""Moving between sessions in the web client with Chrome and the scripted provider."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile

from parity import call, start

TURNS = 40


def run(binary):
    lines = "\n".join(f"- point {i} with some words" for i in range(12))
    replies = [{"text": f"{lines}\n\nanswer {i} of long"} for i in range(TURNS)]
    replies += [{"text": "answer of short"}, {"text": "answer of other"}, {"text": "the newest answer"}, {"text": "after the prefetch"}]
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        with start(binary, Path(tmp) / "home", replies=replies) as (_, rec):
            for name, turns in (("long", TURNS), ("short", 1), ("other", 1)):
                call(rec, "session", dict(id=name, title=name.capitalize(), location=dict(directory=tmp), startup=True))
                for _ in range(turns):
                    call(rec, f"session/{name}/prompt", dict(prompt=dict(text="Go")))
                    call(rec, f"session/{name}/wait?timeoutMs=5000", {})
            url = f"http://127.0.0.1:{rec['port']}/session/short#token={rec['token']}"
            subprocess.run(
                ["node", Path(__file__).with_suffix(".cjs")],
                env=dict(os.environ, UI_URL=url, UI_TOKEN=rec["token"]),
                timeout=60,
                check=True,
            )


if __name__ == "__main__":
    run(sys.argv[1])

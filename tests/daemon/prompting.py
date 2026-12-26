"""The web prompt: files, commands, pastes, stopping, rewinding, delegates and diagrams.

    PLAYWRIGHT_CORE=... python3 tests/daemon/prompting.py build/daemonprobe [chrome|firefox]

Firefox needs Playwright's build: `node $PLAYWRIGHT_CORE/cli.js install firefox`.
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from parity import call, start

DIAGRAM = '```mermaid\nflowchart TD\n    U(["👤 Goal"]) --> T{"Clear?"}\n    T -- "yes" --> P["🧭 Plan"]\n```'
REPLIES = [
    {"text": f"first answer\n\n{DIAGRAM}"},
    {"text": "second answer"},
    {"text": "slow words " * 3, "chunks": 30, "delay": 0.4},
    {"text": "branch answer"},
    {"calls": [["command_exec", {"cmd": "sleep 5"}]]},
    {"text": "child done"},
    {"calls": [["command_exec", {"cmd": "echo allowed"}]]},
    {"text": "second child done"},
]


def run(binary, browser):
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        work = Path(tmp) / "work"
        (work / "src").mkdir(parents=True)
        (work / "src/painter.txt").write_text("x\n")
        with start(binary, Path(tmp) / "home", replies=REPLIES) as (_, rec):
            call(rec, "session", dict(id="demo", title="Example", location=dict(directory=str(work)), startup=True))
            url = f"http://127.0.0.1:{rec['port']}/session/demo#token={rec['token']}"
            subprocess.run(["node", Path(__file__).with_suffix(".cjs"), browser], env=dict(os.environ, UI_URL=url), timeout=100, check=True)
            log = map(json.loads, (Path(tmp) / "home/requests").read_text().splitlines())
            sent = [r["body"]["messages"] for r in log if not r["title"]]
            assert sent[0][-1]["content"].strip() == "look at @src/painter.txt", sent[0][-1]
            assert any("Output:\n```\nshell-42\n```\nExit 3" in str(m["content"]) for m in sent[1]), sent[1]
            assert sent[1][-1]["content"].count("row\n") >= 29 and "[Pasted" not in sent[1][-1]["content"]
            branch = json.dumps(sent[3])
            assert "second answer" not in branch and "slow one" not in branch and "first answer" in branch
            print(f"Files, commands, pastes, stop, rewind, delegates and diagrams passed in {browser}")


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "chrome")

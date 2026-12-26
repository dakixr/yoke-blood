"""How fast the web UI loads, switches, types and streams, on a large made-up store.

    PLAYWRIGHT_CORE=... python3 tests/daemon/speed.py build/daemonprobe [chrome|firefox]

Prints medians. Compare two builds on the same machine, one after the other.
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from parity import call, start

SESSIONS = 150
TURNS = 60
ANSWER = """Turn {n}. The parser reads **one line at a time** and keeps `state` between calls.

1. It splits the header from the [body](https://example.com/{n}).
2. It checks the length, then the checksum.

```python
def parse(line, state):
    head, _, body = line.partition(":")
    return state.push(head.strip(), body.strip())
```

| Step | Cost |
| --- | --- |
| split | 3 |
| check | 7 |
"""


def run(binary, browser):
    replies = []
    for n in range(TURNS):
        replies.append({"text": f"Looking at part {n}.", "calls": [["read", {"path": f"src/file{i}.txt"}] for i in range(4)]})
        replies.append({"text": ANSWER.format(n=n)})
    replies.append({"text": "Another long session. " * 40})
    replies.append({"calls": [["command_exec", {"cmd": f"echo {i}"}] for i in range(40)]})
    replies.append({"text": "Streamed at last."})
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        work = Path(tmp) / "work"
        (work / "src").mkdir(parents=True)
        for i in range(4):
            (work / f"src/file{i}.txt").write_text("text\n" * 50)
        with start(binary, Path(tmp) / "home", replies=replies) as (_, rec):
            where = dict(directory=str(work))
            for i in range(SESSIONS):
                call(rec, "session", dict(id=f"s{i}", title=f"Session number {i}", location=where))
            for name, turns in (("long", TURNS), ("other", 1)):
                call(rec, "session", dict(id=name, title=f"The {name} one", location=where, startup=True))
                for n in range(turns):
                    call(rec, f"session/{name}/prompt", dict(prompt=dict(text=f"Question {n} about the parser")))
                    call(rec, f"session/{name}/wait?timeoutMs=8000", {})
            url = f"http://127.0.0.1:{rec['port']}/session/long#token={rec['token']}"
            subprocess.run(["node", Path(__file__).with_suffix(".cjs"), browser], env=dict(os.environ, UI_URL=url), timeout=100, check=True)


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "chrome")

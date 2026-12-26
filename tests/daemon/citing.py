"""Quoting a reply in the web UI: selecting, commenting, sending, and finding the passage again.

    PLAYWRIGHT_CORE=... python3 tests/daemon/citing.py build/daemonprobe [chrome|firefox]
"""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from parity import call, start

REPLY = """The **parser** reads `one line` at a time, and the energy is $E=mc^2$ there.

- It splits the header.
- It checks the length.

```python
def parse(line):
    return line
```
"""


def run(binary, browser):
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        work = Path(tmp) / "work"
        work.mkdir()
        replies = [{"text": REPLY}, *({"text": f"Filler answer {n}. " + "More words. " * 80} for n in range(20)), {"text": "cited answer"}, {"text": "slow " * 40, "chunks": 40, "delay": 0.2}]
        with start(binary, Path(tmp) / "home", replies=replies) as (_, rec):
            call(rec, "session", dict(id="demo", title="Example", location=dict(directory=str(work)), startup=True))
            for n in range(21):
                call(rec, "session/demo/prompt", dict(prompt=dict(text=f"question {n}")))
                call(rec, "session/demo/wait?timeoutMs=8000", {})
            url = f"http://127.0.0.1:{rec['port']}/session/demo#token={rec['token']}"
            subprocess.run(["node", Path(__file__).with_suffix(".cjs"), browser], env=dict(os.environ, UI_URL=url), timeout=80, check=True)
            log = map(json.loads, (Path(tmp) / "home/requests").read_text().splitlines())
            sent = [r["body"]["messages"][-1]["content"] for r in log if not r["title"]]
            want = "> parser reads one line at a time, and the energy is $E=mc^2$\n\nWhy one?\n\n> - It splits the header.\n> - It checks the length.\n\nExplain both."
            assert sent[21].strip() == want, sent[21]
            print(f"Quoting replies passed in {browser}")


if __name__ == "__main__":
    run(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else "chrome")

"""Exercise the embedded web client with Chrome and the local scripted provider."""

import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile

from parity import call, start


def run(binary):
    html = '<div id="sample" style="height:322px">Example</div>'
    replies = [
        {"calls": [["html_render", dict(html=html, title="Example", height=222)]]},
        {
            "text": "```mermaid\nflowchart LR\n  A[Prompt] --> B[Model]\n```\n\n"
            "```mermaid\nnot a diagram\n```\n\nIt costs $5 and $x^2$ matters."
        },
        {"calls": [["delegate_task", dict(task="Check", title="From chat")]]},
        # The delegate and its parent race for the next two.
        {"text": "Checked"},
        {"text": "Checked"},
        {"text": "Checked"},
        {"text": "slow words that go on ", "chunks": 20, "delay": 0.4},
        {"text": "After stopping"},
    ]
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        with start(binary, Path(tmp) / "home", replies=replies) as (_, record):
            info = call(
                record,
                "session",
                dict(
                    id="demo",
                    title="Example",
                    location=dict(directory=tmp),
                    startup=True,
                ),
            )[1]["data"]
            call(record, "session/demo/prompt", dict(prompt=dict(text="test")))
            call(record, "session/demo/wait?timeoutMs=5000", {})
            with sqlite3.connect(info["databasePath"]) as db:
                db.execute("UPDATE model_clock SET completed='2001-01-01T00:00:00Z'")
            url = f"http://127.0.0.1:{record['port']}/session/demo#token={record['token']}"
            subprocess.run(
                ["node", Path(__file__).with_suffix(".cjs")],
                env=dict(os.environ, UI_URL=url),
                timeout=60,
                check=True,
            )
            assert not call(record, "session/demo")[1]["data"]["coldCompaction"][
                "enabled"
            ]


if __name__ == "__main__":
    run(sys.argv[1])

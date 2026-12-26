"""Exercise the embedded web client with Chrome and the local scripted provider."""

import http.server
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import threading

from parity import call, start


class Local(http.server.BaseHTTPRequestHandler):
    """A development server on this machine, as an artifact may call it."""

    def do_GET(self):
        self.send_response(200)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        script = b'document.getElementById("sample").dataset.cdn = "loaded"'
        self.wfile.write(script if self.path == "/library.js" else b"local")

    def log_message(self, *_):
        pass


def run(binary):
    service = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Local)
    port = service.server_address[1]
    threading.Thread(target=service.serve_forever, daemon=True).start()
    html = (
        '<div id="sample" style="height:322px">Example</div>'
        f'<script src="http://127.0.0.1:{port}/library.js"></script><script>'
        'const say = (key, value) => { document.getElementById("sample").dataset[key] = value; };'
        f'fetch("http://127.0.0.1:{port}/").then((r) => r.text()).then((t) => say("local", t));'
        # The page around the frame stays out of reach.
        'try { say("parent", parent.document.title) } catch { say("parent", "refused") }'
        "</script>"
    )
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
            endpoint = dict(base_url=record["fake_url"], model="summarizer", context_window=400000, efforts=["low", "high"])
            (Path(tmp) / "home/.byoke/config.json").write_text(json.dumps({"providers": {"local": endpoint}}))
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

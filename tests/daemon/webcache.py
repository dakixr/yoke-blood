"""A second turn can continue reading a page without fetching it again."""

from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading

from background import turn
from parity import call, start


def run(binary, python):
    visits = []

    class Page(BaseHTTPRequestHandler):
        def do_GET(self):
            visits.append(self.path)
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.end_headers()
            self.wfile.write(b"abctail-of-page")

        def log_message(self, *args):
            pass

    with (
        tempfile.TemporaryDirectory() as tmp,
        HTTPServer(("127.0.0.1", 0), Page) as http,
    ):
        root = Path(tmp)
        (root / ".yoke").mkdir()
        (root / ".yoke/config.json").write_text(
            '{"capabilities":{"web.fetch":"allow"}}'
        )
        url = f"http://127.0.0.1:{http.server_port}/page"
        replies = []
        for offset, limit in [(1, 3), (4, 20)]:
            args = dict(url=url, mode="raw", offset=offset, limit=limit)
            replies.extend([dict(calls=[["web_fetch", args]]), dict(text="ok")])
        thread = threading.Thread(target=http.serve_forever)
        thread.start()
        try:
            home = root / "home"
            with start(binary, home, python=python, replies=replies) as (_, r):
                assert (
                    call(r, "session", dict(id="test", location=dict(directory=tmp)))[0]
                    == 200
                )
                turn(r, "begin")
                turn(r, "continue")
                rows = [
                    json.loads(x) for x in (home / "requests").read_text().splitlines()
                ]
                assert "tail-of-page" in str(rows[-1]["body"]["messages"])
                assert visits == ["/page"], visits
        finally:
            http.shutdown()
            thread.join()
    print("cross-turn web cache passed")


if __name__ == "__main__":
    for i, exe in enumerate(sys.argv[1:]):
        run(exe, bool(i))

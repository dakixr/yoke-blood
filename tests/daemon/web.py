"""Check that the binary serves exactly the files in pkg/daemon/web.

The JavaScript tests need no daemon:
    node --import ./tests/web/setup.mjs --test tests/web/*.test.mjs
"""

import http.client
import sys
import tempfile
from pathlib import Path

from parity import ROOT, start

WEB = ROOT / "pkg/daemon/web"


def run(binary):
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home") as (_, rec),
    ):

        def get(path):
            c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=4)
            c.request("GET", path)
            r = c.getresponse()
            body = r.read()
            c.close()
            return r.status, body

        files = [path for path in WEB.rglob("*") if path.is_file()]
        for path in files:
            name = path.relative_to(WEB).as_posix()
            assert get("/" + name) == (200, path.read_bytes()), name
        page = (WEB / "index.html").read_bytes()
        assert get("/") == get("/session/example") == (200, page)
        print(f"{len(files)} files match")


if __name__ == "__main__":
    run(sys.argv[1])

"""Check that the binary serves exactly what gen_assets.py makes of pkg/daemon/web.

The JavaScript tests need no daemon:
    node --import ./tests/web/setup.mjs --test tests/web/*.test.mjs
"""

import http.client
import sys
import tempfile
from pathlib import Path

from parity import ROOT, start

sys.path.append(str(ROOT / "pkg/daemon"))
from gen_assets import bundle


def run(binary):
    with (
        tempfile.TemporaryDirectory() as tmp,
        tempfile.TemporaryDirectory() as made,
        start(binary, Path(tmp) / "home") as (_, rec),
    ):

        def get(path, **headers):
            c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=4)
            c.request("GET", path, headers=headers)
            r = c.getresponse()
            body = r.read()
            c.close()
            assert ("immutable" in r.headers["Cache-Control"]) == path.startswith("/assets/app/") or r.status != 200, path
            return r.status, body

        web = Path(made)
        bundle(web)
        files = [path for path in web.rglob("*") if path.is_file()]
        for path in files:
            name = path.relative_to(web).as_posix()
            assert get("/" + name) == (200, path.read_bytes()), name
        page = (web / "index.html").read_bytes()
        assert get("/") == get("/session/example") == (200, page)
        # Firefox loads the sandboxed diagram frame's scripts with this origin.
        script = "/assets/vendor/mermaid-renderer.js"
        assert get(script, Origin="null")[0] == 200
        assert get(script, Origin="https://attacker.invalid")[0] == 403
        for path in ["/api/v1/session", "/api/v1/health"]:
            token = f"Bearer {rec['token']}"
            assert get(path, Origin="null", Authorization=token)[0] == 403, path
        print(f"{len(files)} files match")


if __name__ == "__main__":
    run(sys.argv[1])

"""Fetch the binary's public assets into an isolated copy of the JS test harness."""

import http.client
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from parity import ROOT, start

sys.path.insert(0, str(ROOT / "pkg/daemon"))
from gen_assets import integrate


def run(binary, python_root):
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home") as (_, rec),
    ):
        base = Path(tmp)
        web = Path("src/yoke/web")
        roots = [python_root / web, ROOT / "pkg/daemon/web"]
        for root, path in [(src, file) for src in roots for file in src.rglob("*")]:
            if not path.is_file():
                continue
            rel = path.relative_to(root)
            c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=4)
            c.request("GET", "/" if str(rel) == "index.html" else "/" + rel.as_posix())
            r = c.getresponse()
            assert r.status == 200, rel
            data = r.read()
            c.close()
            if path.name not in ("session-view.js", "inspector.js"):
                assert data == integrate("/" + rel.as_posix(), path.read_bytes()), rel
            target = base / web / rel
            target.parent.mkdir(exist_ok=True, parents=True)
            target.write_bytes(data)
        shutil.copytree(
            python_root / "scripts",
            base / "scripts",
            ignore=shutil.ignore_patterns("__pycache__"),
        )
        # The upstream browser fixture rejects every route it does not mock.
        # Add just the two byoke resources for its one synthetic session.
        fixture = base / "scripts/fixtures/inspector-browser.js"
        original = fixture.read_text()
        anchor = "api.request = async (path) => {"
        assert original.count(anchor) == 1
        fixture.write_text(
            original.replace(
                anchor,
                anchor
                + """
          if (path === `/api/v1/session/${SESSION}/request`) return { data: null };
          if (path === `/api/v1/session/${SESSION}/usage`) {
            const row = { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0,
              cachedInputTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
              estimatedCostUSD: null, unknownCostRequests: 0 };
            return { data: { session: row, subtree: row, models: [], sessions: [] } };
          }
        """,
            )
        )
        (base / "package.json").write_text('{"type":"module"}')
        scripts = sorted((base / "scripts").glob("test_web_*.mjs"))
        subprocess.run(
            ["node", "--test", "--test-concurrency=1", *scripts], cwd=base, check=True
        )


if __name__ == "__main__":
    run(sys.argv[1], Path(sys.argv[2]))

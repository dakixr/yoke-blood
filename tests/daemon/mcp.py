"""Policy changes and reuse of a local MCP stdio connection."""

from pathlib import Path
import tempfile
import sys
import json
from parity import ROOT, call, start
from background import turn


def run(binary, python=False):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        home = root / "home"
        trace = root / "trace"
        config = root / ".yoke"
        config.mkdir()
        (config / "config.json").write_text('{"capabilities":{"mcp":"allow"}}')
        server = dict(
            command=sys.executable,
            args=[str(ROOT / "tests/parity/mcp/server.py"), str(trace)],
        )
        (config / "mcp.json").write_text(
            json.dumps(dict(mcp_servers=dict(test=server)))
        )
        replies = [
            dict(
                calls=[
                    ["mcp_call", dict(server="test", tool="echo", arguments={"a": 1})]
                ]
            ),
            dict(text="done"),
        ] * 3
        with start(binary, home, python=python, replies=replies) as (_, r):
            assert (
                call(r, "session", dict(id="test", location=dict(directory=tmp)))[0]
                == 200
            )
            path = "session/test/mcp"
            rows = call(r, path + "?includeTools=true")[1]["data"]
            assert [x["name"] for x in rows[0]["tools"]] == [
                "echo",
                "other",
                "hidden",
            ], rows

            def patch(**kwargs):
                status, result = call(r, path + "/%74est", kwargs, "PATCH")
                assert status == 200, result
                return result["data"]

            assert not patch(enabled=False)["enabled"]
            assert patch(enabled=True)["enabled"]
            turn(r, "one")
            turn(r, "two")
            methods = [
                json.loads(line).get("method")
                for line in trace.read_text().splitlines()
            ]
            assert methods.count("tools/call") == 2 and (
                python or methods.count("initialize") <= 2
            ), methods
            assert patch(disabledTools=["echo"])["disabledTools"] == ["echo"]
            turn(r, "three")
            assert "MCP tool is disabled" in (home / "requests").read_text()
            patch(scope="repo", enabled=False)
            assert not json.loads((config / "mcp.json").read_text())["mcp_servers"][
                "test"
            ]["enabled"]
            print(
                "MCP inventory, overrides, connection reuse and persisted policy passed"
            )


if __name__ == "__main__":
    for i, exe in enumerate(sys.argv[1:]):
        run(exe, bool(i))

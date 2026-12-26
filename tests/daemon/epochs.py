"""Instruction pinning and request continuity on a real, disposable daemon."""

import json
from pathlib import Path
import sys
import tempfile

from background import turn
from parity import call, start


def run(binary):
    with tempfile.TemporaryDirectory() as tmp:
        workspace = Path(tmp)
        home = workspace / "home"
        rules = workspace / "AGENTS.md"
        rules.write_text("original project rules")
        path = "session/test/"

        def api(suffix, body=None, status=200):
            code, result = call(record, path + suffix, body)
            assert code == status, (suffix, code, result)
            return result["data"]

        def check(text, expected, marker):
            turn(record, text)
            snapshot = api("request")
            assert snapshot["continuity"] == expected, (
                expected,
                snapshot["continuity"],
            )
            assert marker in json.dumps(snapshot["messages"])

        with start(binary, home) as (_, record):
            result = call(
                record,
                "session",
                dict(id="test", title="Test", location=dict(directory=tmp)),
            )
            assert result[0] == 200, result
            check("hello", "initial", "original project rules")
            first = api("tree")["leafID"]
            assert [m["type"] for m in api("message?order=asc")] == [
                "user",
                "assistant",
            ]

        rules.write_text("updated project rules")
        replies = [
            {"text": "ordinary"},
            {"calls": [["read", {"path": "missing"}]]},
            {"text": "tool result"},
            {"text": "activated"},
            {"text": "other branch"},
            {"text": "handoff"},
            {"text": "after handoff"},
            {"text": "changed effort"},
        ]
        with start(binary, home, replies=replies) as (_, record):
            check("again", "append_only", "original project rules")
            check("use a tool", "append_only", "original project rules")
            assert api("request")["messages"][-1]["role"] == "tool"
            api("skill/inline-html/activate", {})
            check("skill", "append_only", "Active skill:")
            assert len(api("skill")["active"]) == 1
            tree = api("tree")
            api(
                "tree/navigate", dict(targetID=first, expectedRevision=tree["revision"])
            )
            assert not api("skill")["active"]
            check("branch", "history_changed", "original project rules")
            api("compact", dict(reason="manual"), status=202)
            assert api("wait?timeoutMs=5000", {})["state"] == "idle"
            check("after", "history_changed", "updated project rules")
            rows = [
                json.loads(row)["body"]
                for row in (home / "requests").read_text().splitlines()
            ]
            assert "original project rules" in json.dumps(rows[-2]["messages"])
            assert (
                "CONTEXT CHECKPOINT COMPACTION" in rows[-2]["messages"][-1]["content"]
            )
            assert "original project rules" not in json.dumps(rows[-1]["messages"])
            api(
                "selection",
                dict(
                    provider="opencode-go",
                    model="deepseek-v4.1-flash",
                    reasoningEffort="low",
                ),
            )
            check("effort", "configuration_changed", "updated project rules")
        print(
            "Instruction snapshots, restart, tools, branch, compaction and effort passed"
        )


if __name__ == "__main__":
    run(*sys.argv[1:])

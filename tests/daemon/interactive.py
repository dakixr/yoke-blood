"""Attached environments, permission fences and manual compaction."""

import json
from pathlib import Path
import sys
import tempfile
import time

from parity import call, start


def run(binary, python=False):
    replies = [
        {"text": "Ready."},
        {"text": "Summary."},
        {"calls": [["read", {"path": "absent"}]]},
        {"text": "Done."},
        {"calls": [["write", {"path": "allowed", "content": "allowed"}]]},
        {"text": "Accepted."},
        {"calls": [["write", {"path": "denied", "content": "denied"}]]},
        {"text": "Continued."},
        {"calls": [["write", {"path": "auto", "content": "auto"}]]},
        {"text": "Automatic."},
        {"calls": [["write", {"path": "plan", "content": "plan"}]]},
        {"text": "Planning."},
    ]
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home", replies=replies, python=python) as (_, r),
    ):
        path = "session/test/"
        assert (
            call(
                r,
                "session",
                dict(
                    id="test",
                    location=dict(directory=tmp),
                    client=dict(owner="cli", kind="acp", mode="approval-required"),
                ),
            )[0]
            == 200
        )

        def ask(kind, answer, expected="idle"):
            assert (
                call(r, path + "prompt", dict(prompt=dict(text="Ask"), clientID="cli"))[
                    0
                ]
                == 200
            )
            for _ in range(60 if kind else 0):
                rows = call(r, path + kind)[1]["data"]
                if rows:
                    assert (
                        call(r, "session/active")[1]["data"]["test"]["state"]
                        == "waiting_input"
                    )
                    assert (
                        call(r, path + kind + "/" + rows[0]["id"] + "/reply", answer)[0]
                        == 200
                    )
                    break
                time.sleep(0.05)
            else:
                if kind:
                    raise AssertionError(call(r, path + "history"))
            assert (
                call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"]
                == expected
            )

        ask("", {})
        if not python:
            requests = (Path(tmp) / "home/requests").read_text().splitlines()
            first = next(json.loads(line)["body"] for line in requests if not json.loads(line)["title"])
            names = {t["function"]["name"] for t in first["tools"]}
            assert "read" in names
            assert names.isdisjoint({"request_user_input", "update_plan", "extract_file_context", "attach_image"}), names
        assert call(r, path + "compact", {"reason": "manual"})[0] == 202
        assert call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
        assert "memory_snapshot" in json.dumps(call(r, path + "tree"))
        ask("", {})
        rows = call(r, path + "tool-call")[1]["data"]
        assert [x["toolName"] for x in rows] == ["read"], rows
        assert call(r, path + "tool-call/" + rows[-1]["id"])[0] == 200
        ask("permission", dict(reply="allow"))
        assert (Path(tmp) / "allowed").exists()
        ask("permission", dict(reply="deny"))
        assert "Tool permission denied or cancelled" in (Path(tmp) / "home/requests").read_text()
        for mode in ["auto-accept-edits", "plan"]:
            assert call(r, path+"client",dict(owner="cli",kind="acp",mode=mode),"PUT")[0]==200
            ask("", {})
        assert (Path(tmp) / "auto").exists()
        assert not (Path(tmp) / "plan").exists()
        plan=call(r,path+"client?owner=cli")[1]["data"]["plan"]
        assert plan is None, plan
        assert "Plan mode permits read-only tools" in (Path(tmp) / "home/requests").read_text()
        assert not (Path(tmp) / "denied").exists()
        print("compaction, allow, deny and tool traces passed")


if __name__ == "__main__":
    for i, exe in enumerate(sys.argv[1:]):
        run(exe, bool(i))

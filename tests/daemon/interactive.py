"""Attached environments, questions, permission fences and manual compaction."""

import json
from pathlib import Path
import sys
import tempfile
import time

from parity import call, start


def run(binary):
    replies = [
        {
            "calls": [
                [
                    "request_user_input",
                    {"question": "Which?", "options": ["one", "two"]},
                ]
            ]
        },
        {"text": "You chose one."},
        {"text": "Summary."},
        {"calls": [["read", {"path": "absent"}]]},
        {"text": "Done."},
        {"calls": [["write", {"path": "denied", "content": "denied"}]]},
    ]
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home", replies=replies) as (_, r),
    ):
        path = "session/test/"
        assert (
            call(
                r,
                "session",
                dict(
                    id="test",
                    location=dict(directory=tmp),
                    client=dict(owner="cli", kind="cli", mode="approval-required"),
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
            for _ in range(60):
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
                raise AssertionError(call(r, path + "history"))
            assert (
                call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"]
                == expected
            )

        ask("question", dict(answers=["one"]))
        assert call(r, path + "compact", {"reason": "manual"})[0] == 202
        assert call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
        assert "memory_snapshot" in json.dumps(call(r, path + "tree"))
        ask("permission", dict(reply="allow"))
        rows = call(r, path + "tool-call")[1]["data"]
        assert [x["toolName"] for x in rows] == ["request_user_input", "read"], rows
        assert call(r, path + "tool-call/" + rows[-1]["id"])[0] == 200
        ask("permission", dict(reply="deny"), "error")
        assert not (Path(tmp) / "denied").exists()
        print("question, compaction, allow, deny and tool traces passed")


if __name__ == "__main__":
    run(sys.argv[1])

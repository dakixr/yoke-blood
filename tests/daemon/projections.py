"""Cross-check query-bound cursors, tool ordering, context, events and catalog."""

import base64
import json
from pathlib import Path
import tempfile
import sys
from background import turn
from parity import call, start, events


def run(binary, python):
    with tempfile.TemporaryDirectory() as tmp:
        replies = [
            dict(calls=[["read", dict(path="missing")] for _ in range(3)]),
            dict(text="ok"),
        ]
        with start(binary, Path(tmp) / "home", python=python, replies=replies) as (
            _,
            r,
        ):
            for name in ("other", "test"):
                assert (
                    call(
                        r,
                        "session",
                        dict(id=name, title="Test", location=dict(directory=tmp)),
                    )[0]
                    == 200
                )
            c, res = events(r)
            turn(r, "hello")
            result = []
            while True:
                line = res.readline()
                assert line
                if not line.startswith(b"data:"):
                    continue
                e = json.loads(line[5:])
                if e["type"].startswith(
                    ("session.model.", "session.tool.", "session.context.")
                ):
                    data = e["data"]
                    result.append(
                        (
                            e["type"],
                            sorted(data),
                            data.get("iteration"),
                            data.get("tool_calls"),
                        )
                    )
                if (
                    e["type"] == "session.active.changed"
                    and e["data"].get("state") == "idle"
                ):
                    break
            c.close()
            for path in [
                "provider",
                "model?provider=opencode-go",
                "session/test/context",
                "session/test/context?includeToolResults=false&limit=1",
            ]:
                page = call(r, path)[1]
                page.pop("location", None)
                result.append(page)
            for path in [
                "session?limit=1",
                "session/test/message?limit=1",
                "session/test/tree?limit=1",
                "session/test/tool-call?order=latest&limit=2",
            ]:
                page = call(r, path)[1]
                if "tree" in path:
                    page = page["data"]
                token = page["cursor"]["next"]
                assert token
                result.append(json.loads(base64.urlsafe_b64decode(token + "==="))["q"])
                following = call(r, path + "&cursor=" + token)
                assert following[0] == 200, following
                if "tool-call" in path:
                    assert [x["sequence"] for x in page["data"]] == [2, 3]
                    assert [x["sequence"] for x in following[1]["data"]] == [1]
                if "message" in path:
                    assert (
                        call(r, path + "&order=asc&cursor=" + token)[1]["error"]["code"]
                        == "cursor_query_mismatch"
                    )
            return result


if __name__ == "__main__":
    actual = run(sys.argv[1], False)
    expected = run(sys.argv[2], True)
    assert len(actual) == len(expected), (actual[:11], expected[:11])
    for a, b in zip(actual, expected):
        assert a == b, (a, b)
    print(
        "catalog, context, cursor fingerprints, tool windows and event fields matched"
    )

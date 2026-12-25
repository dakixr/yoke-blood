"""Model-backed title regeneration and promptless inference."""

import json
from pathlib import Path
import tempfile
import sys
from parity import call, start


def run(binary):
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home") as (_, r),
    ):
        assert (
            call(r, "session", dict(id="test", location=dict(directory=tmp)))[0] == 200
        )
        path = "session/test/"
        continuation = dict(id="again", prompt=dict(continuation=True))
        assert call(r, path + "prompt", continuation)[0] == 400
        assert call(r, path + "prompt", dict(prompt=dict(text="Hello")))[0] == 200
        assert call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
        assert call(r, path + "prompt", continuation)[0] == 200
        assert call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
        rows = call(r, path + "message?order=asc")[1]["data"]
        assert [x["type"] for x in rows] == ["user", "assistant", "assistant"], rows
        assert rows[-1]["inputID"] == "again"
        assert call(r, "session/test", {"title": "Changed"}, "PATCH")[0] == 200
        result = call(r, path + "title/regenerate", {})
        assert result[0] == 200 and result[1]["data"]["title"] == "Fix the notes", (
            result
        )
        requests = [
            json.loads(line)
            for line in (Path(tmp) / "home/requests").read_text().splitlines()
        ]
        turns = [x["body"]["messages"] for x in requests if not x["title"]]
        assert len(turns) == 2
        assert turns[1][:-1] == turns[0] and turns[1][-1]["role"] == "assistant"
        assert sum(x["title"] for x in requests) == 2
        print("promptless continuation and model title regeneration passed")


if __name__ == "__main__":
    run(sys.argv[1])

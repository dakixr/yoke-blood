"""Client bindings belong to the admitted input, even if the owner disconnects."""

import json
from pathlib import Path
import sys
import tempfile

from parity import call, start


def run(binary):
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "home"
        with start(binary, home, replies=[dict(text="reply", chunks=2, delay=0.2)]) as (
            _,
            r,
        ):
            for name in ("red", "blue"):
                env = dict(
                    PATH="/usr/bin:/bin",
                    OPENCODE_API_KEY="test-" + name,
                    YOKE_OPENCODE_GO_BASE_URL=r["fake_url"],
                )
                client = dict(
                    kind="cli", owner="shared", mode="approval-required", env=env
                )
                assert (
                    call(
                        r,
                        "session",
                        dict(id=name, location=dict(directory=tmp), client=client),
                    )[0]
                    == 200
                )
                path = "session/" + name + "/"
                assert (
                    call(r, path + "client")[1]["data"]["mode"] == "approval-required"
                )
                body = dict(
                    id=name, clientID="shared", prompt=dict(text=name), resume=False
                )
                assert call(r, path + "prompt", body)[0] == 200
                assert call(r, path + "client?owner=shared", method="DELETE")[0] == 200
                assert call(r, path + "queue/resume", {})[0] == 200
            assert len(call(r, "session/active")[1]["data"]) == 2
            for name in ("red", "blue"):
                path = "session/" + name + "/"
                assert (
                    call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"]
                    == "idle"
                )
                assert "test-" + name not in json.dumps(call(r, path + "history"))
            seen = set()
            for line in (home / "requests").read_text().splitlines():
                request = json.loads(line)
                if request["title"]:
                    continue
                text = request["body"]["messages"][-1]["content"]
                assert request["headers"]["authorization"] == "Bearer test-" + text
                seen.add(text)
            assert seen == {"red", "blue"}
            print("simultaneous detached client environments passed")


if __name__ == "__main__":
    run(sys.argv[1])

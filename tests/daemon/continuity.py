"""Use the provider parity WebSocket peer and a synthetic API key."""

import json
from pathlib import Path
import sys
import tempfile
from parity import call, start, process, ROOT
from background import turn


def run(binary, python):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "ws").write_text(
            json.dumps({"server": [{"text": "first"}, {"text": "second"}]})
        )
        with (
            process(
                [python, ROOT / "tests/parity/providers/fake_provider.py", "ws", "log"],
                root,
            ) as peer,
            start(binary, root / "home") as (_, r),
        ):
            port = int(peer.stdout.readline())
            env = dict(
                PATH="/bin:/usr/bin",
                YOKE_CODEX_API_KEY="synthetic",
                YOKE_CODEX_MAX_RETRIES="0",
                YOKE_CODEX_BASE_URL=f"http://127.0.0.1:{port}",
            )
            result = call(
                r,
                "session",
                dict(
                    id="test",
                    location=dict(directory=tmp),
                    selection=dict(provider="codex"),
                    client=dict(owner="cli", kind="cli", env=env),
                ),
            )
            assert result[0] == 200, result
            turn(r, "hello")
            turn(r, "again")
            rows = [json.loads(x) for x in (root / "log").read_text().splitlines()]
            assert len(rows) == 3 and rows[0]["connection"] == rows[-1]["connection"], (
                rows
            )
            assert rows[-1]["body"].get("previous_response_id"), list(rows[-1]["body"])
            assert len(rows[-1]["body"]["input"]) == 1
            print(
                "Codex used one socket and sent only the new input with previous_response_id"
            )


if __name__ == "__main__":
    run(*sys.argv[1:])

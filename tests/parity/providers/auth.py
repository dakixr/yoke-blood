"""Check both Codex sign-in modes and custom routes against a local proxy."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

app = Path(sys.argv[1]).resolve()
peer = Path(__file__).with_name("fake_provider.py").resolve()


def check(root, api, rejected=False):
    providers = root / ".yoke-blood/providers"
    auth = providers / "codex-auth"
    old = auth / "accounts/old/auth.json"
    old.parent.mkdir(parents=True)
    old.write_text('{"tokens":{"access_token":"ignored"}}')
    (auth / "selection.json").write_text('{"selected_profile":"old"}')
    login = dict(
        type="oauth",
        access="subscription",
        refresh="refresh",
        expires=int(time.time() + 3600) * 1000,
        accountId="only",
    )
    (auth / "auth.json").write_text(json.dumps({"openai-codex": login}))
    before = {p: p.read_bytes() for p in auth.rglob("*.json")}
    steps = [{"status": 429, "headers": {"Retry-After": "0"}}, {"text": "ok"}]
    if rejected:
        steps = [{"status": 401}]
    (root / "script").write_text(json.dumps({"server": steps}))
    env = {"HOME": str(root), "PATH": os.environ["PATH"]}
    with subprocess.Popen(
        [sys.executable, "-B", peer, "script", "log"],
        cwd=root,
        stdout=subprocess.PIPE,
        text=True,
        env=env,
    ) as server:
        try:
            base = f"http://127.0.0.1:{int(server.stdout.readline())}"
            env["YOKE_CODEX_BASE_URL"] = base + "/backend-api"
            if api:
                env.update(YOKE_CODEX_DOMAIN=base + "/v1", YOKE_CODEX_API_KEY="proxy")
            result = subprocess.run(
                [app, "-p", "--model", "codex:gpt-6.3-astra", "hello"],
                cwd=root,
                env=env,
                capture_output=True,
                text=True,
                timeout=15,
            )
            if rejected:
                assert result.returncode != 0, result
            else:
                assert result.returncode == 0 and result.stdout.strip() == "ok", result
        finally:
            subprocess.run([app, "daemon", "stop"], cwd=root, env=env, timeout=10)
            server.terminate()
    rows = [json.loads(line) for line in (root / "log").read_text().splitlines()]
    if rejected:
        assert [r["kind"] for r in rows] == ["refused"]
    else:
        assert [r["kind"] for r in rows[:2]] == ["refused", "ws"]
    for row in rows:
        assert row["kind"] in {"refused", "ws"}
        assert row["path"] == (
            "/v1/responses" if api else "/backend-api/codex/responses"
        )
        headers = row["headers"]
        assert headers["authorization"] == (
            "Bearer proxy" if api else "Bearer subscription"
        )
        assert headers.get("chatgpt-account-id") == (None if api else "only")
    assert before == {p: p.read_bytes() for p in auth.rglob("*.json")}
    assert not (providers / "logs").exists()


for api, rejected in ((False, False), (True, False), (False, True)):
    with tempfile.TemporaryDirectory() as tmp:
        check(Path(tmp), api, rejected)
print(
    "Single OAuth, API key precedence, custom routes and same-credential retry passed"
)

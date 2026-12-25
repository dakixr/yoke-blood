"""Compares the Blood providers with Python Yoke's against a scripted server.

    YOKE_PYTHON/bin/python tests/parity/providers/run.py PROBE [-v] [NAME...]

Run it with a Python that has Yoke and `websockets` installed. PROBE is the built `probe.main`.
Every sign-in is made up, HOME is a temporary directory, and nothing leaves this machine.
"""

from __future__ import annotations

import base64
import difflib
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import parse_qsl, urlsplit
from urllib.request import urlopen

sys.dont_write_bytecode = True
from scenarios import SCENARIOS  # noqa: E402

HERE = Path(__file__).parent
# Added by one HTTP library or the other, not by either provider.
LIBRARY_HEADERS = {"host", "sec-websocket-key", "sec-websocket-extensions", "sec-websocket-version", "accept-encoding",
                   "connection", "upgrade", "content-length"}


def token(account: str, life: int) -> str:
    claims = {"exp": int(time.time()) + life, "https://api.openai.com/auth": {"chatgpt_account_id": account}}
    return "e30." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=") + ".sig"


def sign_in(data: Path, auth: dict) -> None:
    root = data / "providers" / "codex-auth"
    root.mkdir(parents=True)
    if "accounts" not in auth:
        life = auth.get("single", 36_000)
        entry = {"type": "oauth", "access": token("acct-main", life), "refresh": "refresh-acct-main",
                 "expires": int((time.time() + life) * 1000), "accountId": "acct-main"}
        (root / "auth.json").write_text(json.dumps({"openai-codex": entry, "other": {"kept": True}}))
    for name, life in auth.get("accounts", {}).items():
        (root / "accounts" / name).mkdir(parents=True)
        tokens = {"access_token": token(f"acct-{name}", life), "refresh_token": f"refresh-acct-{name}", "account_id": f"acct-{name}"}
        (root / "accounts" / name / "auth.json").write_text(json.dumps({"tokens": tokens, "kept": 1}))


def account_of(match: re.Match) -> str:
    claims = json.loads(base64.urlsafe_b64decode(match[1] + "=" * (-len(match[1]) % 4)))
    return f"TOKEN({claims['https://api.openai.com/auth']['chatgpt_account_id']})"


def tidy(text: str) -> str:
    """Replaces what differs between any two runs."""
    text = re.sub(r"e30\.([\w-]+)\.sig", account_of, text)
    return re.sub(r'("x-client-request-id": ")[0-9a-f]{32}"', r'\1ID"', text)


def stored(data: Path) -> list[str]:
    """The sign-in files afterwards, with times removed."""
    out = []
    for path in sorted((data / "providers" / "codex-auth").rglob("*.json")):
        text = tidy(json.dumps(json.loads(path.read_text()), sort_keys=True))
        text = re.sub(r'"(expires|selected_at|last_refresh)": ("[^"]*"|[\d.]+)', r'"\1": TIME', text)
        out.append(f"{path.relative_to(data)} {text}")
    return out


def certificate(root: Path) -> list[Path]:
    key, cert = root / "tls.key", root / "tls.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], check=True, capture_output=True)
    return [cert, key]


def run(command: list[str], scenario: dict) -> tuple[list[str], list[dict], str]:
    with tempfile.TemporaryDirectory(prefix="yoke-providers-") as tmp:
        root = Path(tmp)
        (root / "home").mkdir()
        file, log, data = root / "scenario.json", root / "log.jsonl", root / "data"
        file.write_text(json.dumps(scenario))
        log.touch()
        sign_in(data, scenario.get("auth", {}))
        tls = certificate(root) if scenario.get("tls") else []
        server = subprocess.Popen([sys.executable, HERE / "fake_provider.py", file, log, *tls], stdout=subprocess.PIPE, text=True,
                                  stderr=subprocess.PIPE)
        try:
            port = server.stdout.readline().strip()
            url = f"https://localhost:{port}" if tls else f"http://127.0.0.1:{port}"
            env = {"PATH": os.environ["PATH"], "HOME": str(root / "home"), "LANG": "C.UTF-8"}
            if scenario.get("tls") is True:
                env["SSL_CERT_FILE"] = str(tls[0])
            done = subprocess.run([*command, file, url, data], env=env, capture_output=True, text=True, timeout=40)
        finally:
            server.kill()
        rows = [json.loads(line) for line in log.read_text().splitlines()]
        requests = []
        for row in rows:
            # The Z.ai provider leaves these two to its HTTP library as well.
            skip = LIBRARY_HEADERS | ({"user-agent", "accept"} if scenario.get("provider") == "zai" else set())
            row["headers"] = {k: v for k, v in sorted(row.get("headers", {}).items()) if k not in skip}
            requests.append(tidy(json.dumps(row, indent=1, ensure_ascii=False)))
        results = [json.loads(line) for line in done.stdout.splitlines() if line.startswith("{")]
        for path in (data / "providers" / "codex-auth").rglob("*"):
            private = path.is_dir() or path.name.endswith(".lock") or path.stat().st_mode & 0o077 == 0
            if command[0] != sys.executable and not private and path.stat().st_mtime > file.stat().st_mtime + 0.02:
                results.append({"readable by others": str(path.relative_to(data))})
        return requests + stored(data), results, done.stderr if done.returncode else ""


def normal(results: list[dict], loose: bool) -> list[str]:
    out = []
    for row in results:
        row = {k: v for k, v in row.items() if k not in ("streamed", "prompt")}
        if "error" in row:
            # Python prints events as Python literals; only the text before them is compared.
            row["error"] = "ANY" if loose else row["error"].split(": {")[0]
        out.append(json.dumps(row, sort_keys=True, ensure_ascii=False))
    return out


def login() -> list[str]:
    """Signs in with the probe, playing the browser, and checks what was requested and stored."""
    from yoke.ai.providers.codex.subscription.oauth import create_authorization_flow

    with tempfile.TemporaryDirectory(prefix="yoke-providers-") as tmp:
        root = Path(tmp)
        file, log = root / "scenario.json", root / "log.jsonl"
        file.write_text(json.dumps({"provider": "login", "server": [{}]}))
        log.touch()
        server = subprocess.Popen([sys.executable, HERE / "fake_provider.py", file, log], stdout=subprocess.PIPE, text=True)
        url = f"http://127.0.0.1:{server.stdout.readline().strip()}"
        client = subprocess.Popen([probe, file, url, root / "data"], stdout=subprocess.PIPE, text=True,
                                  env={"PATH": os.environ["PATH"], "HOME": tmp})
        try:
            address = json.loads(client.stdout.readline())["url"]
            query = dict(parse_qsl(urlsplit(address).query))
            wanted = dict(parse_qsl(urlsplit(create_authorization_flow("yoke").url).query))
            random = ("state", "code_challenge")
            problems = []
            if {k: v for k, v in query.items() if k not in random} != {k: v for k, v in wanted.items() if k not in random}:
                problems.append(f"sign-in address differs: {address}")
            if any(len(query[k]) != len(wanted[k]) for k in random):
                problems.append("state or challenge has the wrong length")
            callback = "http://127.0.0.1:14550"
            time.sleep(0.2)
            idle = socket.create_connection(("127.0.0.1", 14550))
            try:
                urlopen(f"{callback}/other")
                problems.append("another path was accepted")
            except HTTPError as exc:
                exc.close()
            with urlopen(f"{callback}/auth/callback?code=c%2F1&state={query['state']}") as page:
                if b"Codex login complete" not in page.read():
                    problems.append("the callback page is wrong")
            idle.close()
            if json.loads(client.stdout.readline()) != {"code": "c/1"}:
                problems.append("the code was not read")
            client.wait(5)
        finally:
            server.kill()
            client.kill()
        form = json.loads(log.read_text().splitlines()[0])["form"]
        expected = {"grant_type": "authorization_code", "client_id": wanted["client_id"], "code": "c/1",
                    "redirect_uri": wanted["redirect_uri"], "challenge": query["code_challenge"]}
        if form != expected:
            problems.append(f"token request differs: {form}")
        path = root / "data" / "providers" / "codex-auth" / "auth.json"
        if path.stat().st_mode & 0o777 != 0o600 or path.parent.stat().st_mode & 0o777 != 0o700:
            problems.append("the stored sign-in is not private")
        if json.loads(path.read_text())["openai-codex"]["refresh"] != "refresh-new":
            problems.append("the sign-in was not stored")
        return problems


def compare(item: tuple[str, dict]) -> tuple[str, list[str]]:
    name, scenario = item
    want, want_results, want_error = run([sys.executable, HERE / "drive_yoke.py"], scenario)
    have, have_results, have_error = run([probe], scenario)
    problems = [text for text in (want_error, have_error) if text]
    loose = scenario.get("loose_error", False)
    for a, b in ((want, have), (normal(want_results, loose), normal(have_results, loose))):
        lines = [line for text in a for line in text.splitlines()], [line for text in b for line in text.splitlines()]
        problems += [line[:600] for line in difflib.unified_diff(*lines, "yoke", "blood", "", "", 2)]
    for row in have_results:
        if not row.get("prompt", True):
            problems.append("cancellation was slow")
        # A reconnect streams the answer again from its start.
        if "text" in row and "streamed" in row and "snapshot" not in name and not row["streamed"].endswith(row["text"]) and "turn" not in row:
            if row["streamed"]:
                problems.append(f"streamed {row['streamed']!r} but answered {row['text']!r}")
    if not want_results:
        problems.append("the scenario produced nothing")
    if verbose:
        print("yoke:", *want, *want_results, "blood:", *have, *have_results, sep="\n")
    return name, problems


arguments = [a for a in sys.argv[1:] if a != "-v"]
verbose = "-v" in sys.argv
probe, names = str(Path(arguments[0]).resolve()), arguments[1:]
chosen = [(name, s) for name, s in SCENARIOS.items() if not names or name in names]
bad = 0
with ThreadPoolExecutor(4) as pool:
    for name, problems in pool.map(compare, chosen):
        print("ok  " if not problems else "FAIL", name)
        print("".join(f"     {line}\n" for line in problems), end="")
        bad += bool(problems)
print(f"{len(chosen) - bad} of {len(chosen)} match")
if not names:
    problems = login()
    print("ok   login" if not problems else f"FAIL login: {problems}")
    bad += bool(problems)
sys.exit(bool(bad))

"""Global settings, chat file links, image previews and turn control for the web UI."""

import http.client
import json
from pathlib import Path
import sys
import tempfile
import time

from parity import call, start
from uploads import PNG, upload


def raw(rec, path):
    c = http.client.HTTPConnection("127.0.0.1", rec["port"], timeout=5)
    c.request("GET", "/api/v1/" + path, headers={"Authorization": "Bearer " + rec["token"]})
    r = c.getresponse()
    body = r.read()
    c.close()
    return r.status, r.getheader("content-type"), body


def settings(rec, home):
    path = home / ".byoke/config.json"
    first = call(rec, "settings/global")[1]
    assert first["revision"] == "absent" and first["config"]["capabilities"] == {}
    assert first["defaults"]["capabilities"] == {c["id"]: "allow" for c in first["capabilities"]}
    assert any(m["id"] == "codex:gpt-6.1-sol" for m in first["models"])
    # Endpoints are never returned, and saving keeps them.
    endpoints = {"local": {"base_url": "http://127.0.0.1:1/v1", "model": "m", "api_key_env": "K"}}
    path.write_text(json.dumps({"providers": endpoints}))
    config = {"default_model": "zai:glm-5.4", "default_reasoning_effort": None, "capabilities": {"shell": "deny"}, "tools": {"rg": "allow"}}
    put = lambda revision, value: call(rec, "settings/global", dict(revision=revision, config=value), "PUT")
    status, error = put("absent", config)
    assert (status, error["error"]["code"]) == (409, "settings_conflict")
    current = call(rec, "settings/global")[1]
    assert "127.0.0.1" not in json.dumps(current["config"])
    status, saved = put(current["revision"], config)
    assert status == 200 and saved["config"] == config and saved["revision"] != current["revision"]
    assert json.loads(path.read_text()) == {
        "providers": endpoints, "default_model": "zai:glm-5.4", "capabilities": {"shell": "deny"}, "tools": {"rg": "allow"},
    }
    before = path.read_bytes()
    for bad in ({"tools": {"web_*": "deny"}}, {"tools": {"rg": "maybe"}}, {"default_model": "nope"}, {"providers": {}}, {"capabilities": []}, []):
        assert put(saved["revision"], bad)[0] == 422, bad
    assert path.read_bytes() == before
    path.write_text("{")
    assert call(rec, "settings/global")[0] == 422
    path.unlink()


def references(rec, root):
    get = lambda query: call(rec, "fs/reference?" + query)
    assert get(f"path=src/../a.md&directory={root}") == (200, {"path": f"{root}/a.md", "openUnavailable": None})
    assert get("path=/tmp/run.sh")[1]["openUnavailable"]
    assert get("path=a.md")[0] == 400
    send = lambda path: call(rec, "fs/open", dict(path=str(path)))[0]
    script = root / "run.sh"
    script.write_text("exit 1")
    (root / "note.md").symlink_to(script)
    assert [send(script), send(root / "note.md"), send(root / "gone.md"), send("a.md")] == [403, 403, 404, 400]


def images(rec):
    done = upload(rec, "dot.png", PNG)[1]["data"]
    assert raw(rec, f"upload/{done['id']}/image") == (200, "image/png", PNG)
    assert raw(rec, "upload/upl_" + "0" * 24 + "/image")[0] == 404
    attachment = {k: done[k] for k in ("uri", "name", "mime")}
    call(rec, "session/s/prompt", dict(prompt=dict(text="Look", attachments=[attachment])))
    call(rec, "session/s/wait?timeoutMs=5000", {})
    user = next(m for m in call(rec, "session/s/message")[1]["data"] if m["type"] == "user")
    image = next(p for p in user["content"] if p["type"] == "image")
    status, mime, body = raw(rec, f"session/s/message/{user['id']}/image/{image['previewIndex']}")
    assert status == 200 and mime.startswith("image/") and body[:4] in (b"\x89PNG", b"\xff\xd8\xff\xe0")
    assert raw(rec, f"session/s/message/{user['id']}/image/99")[0] == 404


def control(rec):
    call(rec, "session/s/prompt", dict(id="slow", prompt=dict(text="Slow")))
    for _ in range(100):
        active = call(rec, "session/active")[1]["data"].get("s", {})
        if active.get("executionID"):
            break
        time.sleep(0.03)
    assert active["executionID"] == "slow"
    assert call(rec, "session/s/queue?view=browser")[1]["data"]["activeInput"]["id"] == "slow"
    assert call(rec, "session/s/input/slow")[1]["data"]["state"] == "promoted"
    # The list counts waiting work the way the queue itself does.
    for name in ("one", "two"):
        call(rec, "session/s/prompt", dict(id=name, delivery="queue", prompt=dict(text=name)))
    edit = lambda *ops: call(rec, "session/s/queue", dict(expectedRevision=call(rec, "session/s/queue")[1]["data"]["revision"], operations=list(ops)), "PATCH")
    assert edit(dict(op="setPaused", id="two", paused=True))[0] == 200
    row = next(r for r in call(rec, "session")[1]["data"] if r["id"] == "s")
    assert {k: row["queue"][k] for k in ("total", "queued", "paused", "steering")} == dict(total=2, queued=1, paused=1, steering=0)
    assert row["queue"]["revision"] == call(rec, "session/s/queue")[1]["data"]["revision"]
    edit(dict(op="remove", id="one"), dict(op="remove", id="two"))
    late = call(rec, "session/s/interrupt", dict(executionID="earlier"))[1]["data"]
    assert late["interrupted"] is False and late["reason"] == "execution_changed"
    assert call(rec, "session/s/interrupt", dict(executionID="slow"))[1]["data"]["interrupted"]
    call(rec, "session/s/wait?timeoutMs=5000", {})
    status = call(rec, "session/s/input/slow")[1]["data"]
    assert status["settled"] and status["outcome"] == "stopped" and not status["outcomeUnknown"]


def run(binary):
    replies = [{"text": "Seen"}, {"text": "slow answer", "chunks": 20, "delay": 0.4}]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp).resolve()
        home = root / "home"
        with start(binary, home, replies=replies) as (_, rec):
            call(rec, "session", dict(id="s", title="S", location=dict(directory=str(root)), startup=True))
            settings(rec, home)
            references(rec, root)
            images(rec)
            control(rec)
    print("settings, file links, image previews and turn control passed")


if __name__ == "__main__":
    run(sys.argv[1])

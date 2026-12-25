"""Scripted providers only. Exercise the real daemon, worker IPC and reopened SQLite state."""

from contextlib import contextmanager
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import base64

from parity import call, start


@contextmanager
def fixture(binary, replies, workspace=None):
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "home"
        with start(binary, home, replies=replies) as (_, record):

            def api(path, body=None, method=None, status=200):
                code, payload = call(record, path, body, method)
                assert code == status, (path, code, payload)
                return payload.get("data")

            def requests():
                rows = (home / "requests").read_text().splitlines()
                return [
                    x["body"] for row in rows if not (x := json.loads(row))["title"]
                ]

            session = api(
                "session",
                dict(
                    id="root", title="Root", location=dict(directory=workspace or tmp)
                ),
            )
            with sqlite3.connect(session["databasePath"]) as db:
                yield api, db, requests


base = "session/root/"


def turn(api, text):
    api(base + "prompt", dict(prompt=dict(text=text)))
    assert api(base + "wait?timeoutMs=5000", {})["state"] == "idle"


def cold(binary):
    replies = [
        {"text": x}
        for x in ["first", "warm", "disabled", "handoff", "answer", "", "after failure"]
    ]
    with fixture(binary, replies) as (api, db, requests):

        def age(minutes):
            db.execute(
                "UPDATE model_clock SET completed=strftime('%Y-%m-%dT%H:%M:%SZ','now',?)",
                (f"-{minutes} minutes",),
            )
            db.commit()

        assert api("session/root")["coldCompaction"] == dict(
            enabled=True, eligibleAfter=None
        )
        turn(api, "one")
        assert api("session/root")["coldCompaction"]["eligibleAfter"]
        age(29)
        turn(api, "two")
        age(31)
        before = api("session/root")["coldCompaction"]
        api(base + "title/regenerate", {})
        assert api("session/root")["coldCompaction"] == before
        api(base + "cold", {"enabled": False}, "PATCH")
        turn(api, "three")
        assert len(requests()) == 3
        assert not api("session/root")["coldCompaction"]["enabled"]
        age(30)
        api(base + "cold", {"enabled": True}, "PATCH")
        turn(api, "four")
        reqs = requests()
        assert len(reqs) == 5
        assert "CONTEXT CHECKPOINT COMPACTION" in reqs[3]["messages"][-1]["content"]
        assert [m["content"] for m in reqs[4]["messages"][-2:]] == ["handoff", "four"]
        assert "four" not in [m["content"] for m in reqs[3]["messages"]]
        age(31)
        turn(api, "five")
        reqs = requests()
        assert len(reqs) == 7
        assert reqs[-1]["messages"][:-1] == reqs[-2]["messages"][:-1]
        assert reqs[-1]["messages"][-1]["content"] == "five"
        assert sum(m["type"] == "user" for m in api(base + "message?order=asc")) == 5
        print("cold boundary, opt-out, title isolation, checkpoint and fallback passed")


def tasks(binary):
    with fixture(
        binary,
        [{"text": "exact child answer"}, {"text": "parent resumed"}, {"text": "inbox"}],
    ) as (api, db, requests):
        api(base + "task", {"task": "bad", "target": {"model": "missing"}}, status=400)
        request = dict(task="review", title="Review", requestID="retry")
        child = api(base + "task", request)
        assert api(base + "task", request) == child
        api(base + "task", dict(request, task="changed"), status=409)
        task = base + "task/" + child["taskID"]
        peer = "session/" + child["childSessionID"] + "/"
        api(peer + "wait?timeoutMs=5000", {})
        api(base + "wait?timeoutMs=5000", {})
        assert api(task)["summary"] == "exact child answer"
        assert api(peer + "task")["parentSessionID"] == "root"
        assert api(peer.rstrip("/"))["parentTitle"] == "Root"
        assert api("session/root")["activeDelegates"] == 0
        assert "summary" not in api(base + "task")["tasks"][0]
        assert len(requests()) == 1
        assert not api(base + "message")
        turn(api, "continue")
        assert len(requests()) == 2
        assert child["taskID"] in requests()[1]["messages"][-1]["content"]
        assert sum(m["type"] == "user" for m in api(base + "message")) == 1
        other = api(base + "create", {"title": "Independent"})
        sub = "session/" + other["sessionID"] + "/"
        assert api(sub + "task")["tasks"] == []
        api(sub + "task/" + child["taskID"] + "/cancel", {}, status=404)
        message = dict(
            session_id=other["sessionID"], text="private text", requestID="mail"
        )
        first = api(base + "mailbox", message)
        assert api(base + "mailbox", message) == first
        api(sub + "wait?timeoutMs=5000", {})
        inbox = api(sub + "mailbox")["messages"]
        assert len(inbox) == 1 and inbox[0]["text"] == "private text"
        assert "private text" not in str(requests()[-1])
        assert len(requests()) == 3
        print(
            "delegation, single callback, task ownership, independent session and mailbox passed"
        )


def tools(binary):
    with fixture(
        binary,
        [
            {
                "calls": [
                    ["thread_list", {}],
                    ["session_create", {"title": "Blank"}],
                    ["task_status", {}],
                    [
                        "html_render",
                        {"title": "Test", "height": 180, "html": "<div>Safe</div>"},
                    ],
                ]
            },
            {"text": "ok"},
        ],
    ) as (api, db, requests):
        turn(api, "tools")
        result = [
            json.loads(m["content"])
            for m in requests()[-1]["messages"]
            if m["role"] == "tool"
        ]
        assert result[0]["sessions"][0]["sessionID"] == "root", result
        assert result[1]["title"] == "Blank" and result[2]["tasks"] == []
        assert result[3]["htmlRender"]["height"] == 180 and "document" not in result[3]
        rows = api(base + "message?order=asc")
        assert any(
            m["type"] == "tool"
            and json.loads(m["result"]).get("document") == "<div>Safe</div>"
            for m in rows
        )
        print("worker coordination and saved inline HTML passed")


def prompt_override(binary):
    with fixture(binary, [{"text": "ok"}]) as (api, db, requests):
        turn(api, "first")
        db.execute("UPDATE model_clock SET completed='2020-01-01T00:00:00Z'")
        db.commit()
        api(base + "prompt", dict(prompt=dict(text="once"), coldCompaction=False))
        api(base + "wait?timeoutMs=5000", {})
        assert len(requests()) == 2 and api("session/root")["coldCompaction"]["enabled"]
        print("single prompt opt-out passed")


def detached(binary):
    with fixture(
        binary,
        [
            {"text": "plan"},
            {"calls": [["write", dict(path="forbidden", content="bad")]]},
            {"text": "ended"},
        ],
    ) as (api, db, requests):
        api(base + "client", dict(owner="cli", mode="plan"), "PUT")
        turn(api, "make a plan")
        api(base + "client?owner=cli", None, "DELETE")
        other = api(base + "create", dict(title="Peer"))
        api(
            "session/" + other["sessionID"] + "/mailbox",
            dict(session_id="root", text="message"),
        )
        api(base + "wait?timeoutMs=5000", {})
        assert "Plan mode permits read-only tools" in str(requests()[-1])
        assert not (
            Path(api("session/root")["location"]["directory"]) / "forbidden"
        ).exists()
        print("detached background permission mode passed")


def nested_cancel(binary):
    with fixture(binary, [{"text": "slow response", "delay": 1}]) as (
        api,
        db,
        requests,
    ):
        task = api(base + "task", dict(task="first"))
        child = "session/" + task["childSessionID"] + "/"
        sub = api(child + "task", dict(task="nested"))
        assert api("session/root")["activeDelegates"] == 1
        assert (
            db.execute(
                "SELECT COUNT(*) FROM delegated WHERE state='running'"
            ).fetchone()[0]
            == 2
        )
        api(base + "task/" + task["taskID"] + "/cancel", {})
        assert api(child + "task/" + sub["taskID"])["status"] == "cancelled"
        assert api(base + "task/" + task["taskID"])["status"] == "cancelled"
        assert api(child + "wait?timeoutMs=5000", {})["state"] == "idle"
        assert not api(base + "message")
        print("recursive cancellation passed")


def snapshot(binary):
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "work"
        folder.mkdir()
        image = folder / "test.png"
        image.write_bytes(
            base64.b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
            )
        )
        private = Path(tmp) / "outside.png"
        private.write_bytes(image.read_bytes())
        link = folder / "escape.png"
        link.symlink_to(private)
        calls = [
            ["html_render", dict(title="Image", html=f'<img src="{path}">', height=120)]
            for path in (image, link)
        ]
        with fixture(binary, [{"calls": calls}, {"text": "ok"}], str(folder)) as (
            api,
            db,
            requests,
        ):
            turn(api, "render")
            image.unlink()
            stored = [
                json.loads(m["result"])
                for m in api(base + "message?order=asc")
                if m["type"] == "tool"
            ]
            assert "data:image/" in stored[0]["document"], stored
            assert not stored[1]["ok"] and "inside the workspace" in str(stored[1])
            assert "data:image/" not in str(requests()[-1])
            print("image snapshot and workspace boundary passed")


def delegate_tool(binary):
    replies = [
        {"calls": [["delegate_task", dict(task="inspect")]]},
        {"text": "ok"},
        {"text": "ok"},
    ]
    with fixture(binary, replies) as (api, db, requests):
        turn(api, "delegate")
        task = api(base + "task")["tasks"][0]
        api("session/" + task["childSessionID"] + "/wait?timeoutMs=5000", {})
        api(base + "wait?timeoutMs=5000", {})
        assert api(base + "task/" + task["taskID"])["summary"] == "ok"
        notices = [
            m
            for req in requests()
            for m in req["messages"]
            if "[Internal coordination update]" in str(m.get("content"))
        ]
        assert len(notices) == 1, notices
        print("agent delegation and one delivery passed")


if __name__ == "__main__":
    for case in (
        cold,
        tasks,
        tools,
        prompt_override,
        detached,
        nested_cancel,
        delegate_tool,
        snapshot,
    ):
        case(sys.argv[1])

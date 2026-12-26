"""Abrupt daemon exits and interrupted SQLite transitions. Synthetic homes only."""

from pathlib import Path
import sqlite3
import sys
import tempfile
import time

from parity import call, start


def api(record, path, body=None, method=None, status=200):
    code, payload = call(record, path, body, method)
    assert code == status, (path, code, payload)
    return payload.get("data")


def restart(binary, home):
    with start(binary, home, replies=[dict(text="slow reply", delay=10)]) as (p, r):
        api(
            r,
            "session",
            dict(id="root", title="Root", location=dict(directory=str(home))),
        )
        task = api(r, "session/root/task", dict(task="check changes"))
        child = "session/" + task["childSessionID"] + "/"
        for _ in range(100):
            if (home / "requests").stat().st_size:
                break
            time.sleep(0.03)
        assert api(r, child + "input/" + task["inputID"])["phase"] == "running"
        p.kill()
        p.wait()
    with start(binary, home) as (_, r):
        queue = api(r, child + "queue")
        assert not queue["items"]
        review = queue["recovery"]
        assert review["interruptedInputIDs"] == [task["inputID"]]
        assert api(r, child.rstrip("/"))["recovery"] == review
        assert api(r, child + "input/" + task["inputID"])["outcome"] == "recovered"
        record = api(r, "session/root/task/" + task["taskID"])
        assert record["status"] == "recovered" and "unknown" in record["summary"]
        api(r, child + "queue/resume", {}, status=409)
        api(r, child + "recovery", dict(id="stale"), status=409)
        api(r, "session/root/recovery", dict(id=review["id"]), status=409)
        api(r, child + "prompt", dict(id="saved", prompt=dict(text="review only")))
        queue = api(r, child + "queue")
        assert queue["recovery"] == review
        assert api(r, child + "input/saved")["phase"] == "queued"
        api(
            r,
            child + "queue",
            dict(expectedRevision=queue["revision"], operations=[], resume=True),
            "PATCH",
        )
        assert api(r, child + "queue")["recovery"] == review
    with start(binary, home) as (_, r):
        assert api(r, child + "queue")["recovery"] == review
        api(r, child + "recovery", dict(id=review["id"]))
        api(r, child + "recovery", dict(id=review["id"]), status=409)
        api(r, child + "wait?timeoutMs=5000", {})
        assert api(r, child + "input/saved")["outcome"] == "completed"
        assert api(r, child + "input/" + task["inputID"])["outcome"] == "recovered"
        assert api(r, child + "queue")["recovery"] is None
        assert api(r, "session/root/task/" + task["taskID"])["status"] == "recovered"
        assert len((home / "requests").read_text().splitlines()) == 2
    print(
        "Interrupted delegate, durable review hold and single queue resumption passed"
    )


def committed(binary, home):
    with start(binary, home, replies=[dict(text="exact result")]) as (p, r):
        root = api(
            r,
            "session",
            dict(id="root", title="Root", location=dict(directory=str(home))),
        )
        with sqlite3.connect(root["databasePath"]) as db:
            db.execute("""CREATE TRIGGER stop_settlement BEFORE INSERT ON inputs
                WHEN NEW.phase='settled' BEGIN SELECT RAISE(ABORT,'test fault'); END""")
            task = api(r, "session/root/task", dict(task="save result"))
            for _ in range(100):
                if db.execute("SELECT count(*) FROM saved_turns").fetchone()[0]:
                    break
                time.sleep(0.04)
            assert db.execute("SELECT input,answer FROM saved_turns").fetchone() == (
                task["inputID"],
                "exact result",
            )
            p.kill()
            p.wait()
            db.execute("DROP TRIGGER stop_settlement")
            db.execute("UPDATE delegated SET callback=1")
    child = "session/" + task["childSessionID"] + "/"
    with start(binary, home) as (_, r):
        assert api(r, child + "input/" + task["inputID"])["outcome"] == "completed"
        assert api(r, child + "queue")["recovery"] is None
        record = api(r, "session/root/task/" + task["taskID"])
        assert record["status"] == "completed" and record["summary"] == "exact result"
        queue = api(r, "session/root/queue")
        assert queue["recovery"] and len(queue["items"]) == 1
        assert task["taskID"] in queue["items"][0]["prompt"]["text"]
        assert "exact result" not in str(queue["items"])
        assert len((home / "requests").read_text().splitlines()) == 1
    replies = [
        {"calls": [["write", dict(path="forbidden", content="bad")]]},
        {"text": "read-only"},
    ]
    with start(binary, home, replies=replies) as (_, r):
        assert api(r, "session/root/queue") == queue
        api(r, "session/root/recovery", {"id": queue["recovery"]["id"]})
        api(r, "session/root/wait?timeoutMs=5000", {})
        assert not (home / "forbidden").exists()
        assert "Plan mode permits read-only tools" in (home / "requests").read_text()
    print(
        "Committed result and undelivered callback repaired once without replay passed"
    )


def nested(binary, home):
    with start(binary, home) as (_, r):
        for name in ("root", "parent", "orphan"):
            info = api(
                r,
                "session",
                dict(id=name, title=name, location=dict(directory=str(home))),
            )
    # The daemon died after reserving the grandchild, before its first admission.
    with sqlite3.connect(info["databasePath"]) as db:
        db.execute("""INSERT INTO delegated(child,owner,task,callback,state,created)
            VALUES ('parent','root','parent-task',0,'waiting_for_children','today'),
                   ('orphan','parent','orphan-task',1,'running','today')""")
    with start(binary, home) as (_, r):
        assert api(r, "session/parent/task/orphan-task")["status"] == "recovered"
        assert (
            api(r, "session/root/task/parent-task")["workState"] == "waiting_for_children"
        )
        queue = api(r, "session/parent/queue")
        assert "orphan-task" in queue["items"][0]["prompt"]["text"]
        api(r, "session/root/task/parent-task/cancel", {})
        assert not api(r, "session/parent/queue")["items"]
        api(r, "session/parent/recovery", {"id": queue["recovery"]["id"]})
    with start(binary, home) as (_, r):
        assert api(r, "session/root/task/parent-task")["status"] == "cancelled"
        assert not api(r, "session/parent/queue")["items"]
        assert not (home / "requests").read_text()
    print("Orphaned grandchild, waiting parent and callback cancellation passed")


if __name__ == "__main__":
    for case in [restart, committed, nested]:
        with tempfile.TemporaryDirectory() as tmp:
            case(sys.argv[1], Path(tmp) / "home")

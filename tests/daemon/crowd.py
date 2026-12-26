"""Many delegates at once: they all run together, and wait for each other when there is no room.

    python3 tests/daemon/crowd.py build/daemonprobe [COUNT]
"""

import json
from pathlib import Path
import resource
import sys
import tempfile
import time

from parity import call, start


def crowd(binary, count, seconds):
    """Starts `count` delegates of one session. Yields the daemon while they run."""
    reply = {"text": "word " * 20, "chunks": 20, "delay": seconds / 20}
    tmp = tempfile.TemporaryDirectory(dir="/tmp")
    with tmp, start(binary, Path(tmp.name) / "home", replies=[reply]) as (_, rec):
        call(rec, "session", dict(id="root", title="Root", location=dict(directory=tmp.name), startup=True))
        for n in range(count):
            status, answer = call(rec, "session/root/task", dict(task=f"part {n}"))
            assert status == 200, answer
        yield rec
        end = time.monotonic() + 60
        while (page := call(rec, "session/root/task?view=panel&status=all&limit=200")[1]["data"])["active"]:
            assert time.monotonic() < end, page["active"]
            time.sleep(0.2)
        assert len(page["tasks"]) == count
        assert (bad := [(t["status"], t["summary"]) for t in page["tasks"] if t["status"] != "completed"]) == [], bad
        log = (Path(tmp.name) / "home/requests").read_text().splitlines()
        assert sum(not json.loads(line)["title"] for line in log) >= count


def states(rec):
    began = time.perf_counter()
    active = call(rec, "session/active")[1]["data"]
    return [s["activity"] for s in active.values()], time.perf_counter() - began


def run(binary, count):
    for rec in crowd(binary, count, 12):
        end = time.monotonic() + 10
        while (seen := states(rec))[0].count("Thinking") < count:
            assert time.monotonic() < end, seen
            time.sleep(0.1)
        assert seen[1] < 0.5, seen[1]
        assert len(call(rec, "session/root/task?view=full")[1]["data"]["activeTasks"]) == count
        print(f"{count} delegates ran at once, and the daemon answered in {seen[1] * 1000:.0f} ms")
    # Each worker takes two files, so only some fit now.
    resource.setrlimit(resource.RLIMIT_NOFILE, (100, 100))
    for rec in crowd(binary, 60, 1):
        seen = states(rec)[0]
        assert any(s.startswith("Waiting for free") for s in seen) and "Thinking" in seen, seen
    print("Delegates without room waited, and all finished")


if __name__ == "__main__":
    run(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 120)

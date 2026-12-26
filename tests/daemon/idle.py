"""Parked workers must sleep, and a long session list must stay cheap. Uses Linux procfs."""

import os
from pathlib import Path
import statistics
import sys
import tempfile
import time

from parity import call, start


def children(pid):
    found = []
    for task in os.listdir(f"/proc/{pid}/task"):
        found += map(int, Path(f"/proc/{pid}/task/{task}/children").read_text().split())
    return found


def wakes(pid):
    total = 0
    for task in os.listdir(f"/proc/{pid}/task"):
        for line in Path(f"/proc/{pid}/task/{task}/status").read_text().splitlines():
            if line.startswith("voluntary_ctxt_switches"):
                total += int(line.split()[1])
    return total


def listing(rec, limit):
    times = []
    for _ in range(20):
        begin = time.perf_counter()
        assert len(call(rec, f"session?limit={limit}")[1]["data"]) == limit
        times.append(time.perf_counter() - begin)
    return statistics.median(times) * 1000


def run(binary):
    with tempfile.TemporaryDirectory() as tmp, start(binary, Path(tmp) / "home") as (p, rec):
        for i in range(100):
            call(rec, "session", dict(id=f"s{i}", title=f"S{i}", location=dict(directory=tmp), startup=True))
        for i in range(5):
            call(rec, f"session/s{i}/prompt", dict(prompt=dict(text="Go")))
        for i in range(5):
            call(rec, f"session/s{i}/wait?timeoutMs=5000", {})
        time.sleep(0.5)
        workers = children(p.pid)
        assert len(workers) == 5
        before = sum(map(wakes, workers))
        time.sleep(4)
        rate = (sum(map(wakes, workers)) - before) / 4 / len(workers)
        assert rate < 4, f"{rate:.1f} wakes a second in each parked worker"
        # A parked worker still answers at once.
        begin = time.perf_counter()
        call(rec, "session/s0/prompt", dict(prompt=dict(text="Again")))
        call(rec, "session/s0/wait?timeoutMs=5000", {})
        turn = (time.perf_counter() - begin) * 1000
        short, long = listing(rec, 10), listing(rec, 100)
        assert long < short + 25, (short, long)
        print(f"{rate:.1f} wakes/s per parked worker, turn {turn:.0f} ms, list of 10 {short:.1f} ms, of 100 {long:.1f} ms")


if __name__ == "__main__":
    run(sys.argv[1])

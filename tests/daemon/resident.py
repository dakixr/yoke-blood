"""Resource sample for ten loopback sessions. Linux procfs only."""

from pathlib import Path
import tempfile
import time
import sys
import statistics
from parity import call, start


def sample(binary):
    with (
        tempfile.TemporaryDirectory() as tmp,
        start(binary, Path(tmp) / "home", replies=[{"text": "ok"}] * 30) as (p, r),
    ):

        def turn(i):
            path = f"session/test{i}/"
            t = time.monotonic()
            assert call(r, path + "prompt", dict(prompt=dict(text="Hello")))[0] == 200
            assert (
                call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"] == "idle"
            )
            return 1000 * (time.monotonic() - t)

        for i in range(10):
            assert (
                call(r, "session", dict(id=f"test{i}", location=dict(directory=tmp)))[0]
                == 200
            )
            turn(i)
        times = [turn(i) for i in range(10)]
        time.sleep(0.3)
        root = Path("/proc") / str(p.pid)
        procs = [root] + [
            Path("/proc") / pid
            for t in (root / "task").iterdir()
            for pid in (t / "children").read_text().split()
        ]

        def ticks():
            return sum(
                sum(map(int, (x / "stat").read_text().split()[13:15])) for x in procs
            )

        rss = sum(
            int((x / "status").read_text().split("VmRSS:")[1].split()[0]) for x in procs
        )
        before = ticks()
        time.sleep(3)
        print(
            len(procs) - 1,
            "workers,",
            rss,
            "KiB RSS,",
            ticks() - before,
            "ticks/3s, median ms",
            round(statistics.median(times), 2),
        )


if __name__ == "__main__":
    sample(sys.argv[1])

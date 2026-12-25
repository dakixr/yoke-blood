"""Compares speed and memory of Yoke and yoke-blood on the same scripted work. Linux only.

    python3 tests/bench/bench.py YOKE YOKE_BLOOD [--runs N] [--json FILE]

Both talk to tests/parity/fake_model.py, so the model costs the same for both. Each
measurement uses a new HOME. Runs alternate between the two programs, so background load
affects both. Reported per run, as medians:

  wall    time the user waits
  cpu     CPU time of the client, the daemon and the tools they ran
  memory  peak PSS of the client and daemon together, sampled every 5 ms. PSS splits
          shared pages between their users, so nothing is counted twice. A program can
          finish between samples, so the client's own peak RSS is the least reported.

"Warm" runs start the daemon and give it one turn first, because the first turn loads code.
"""

import argparse
import json
import os
import shutil
import signal
import statistics
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

FAKE = Path(__file__).resolve().parent.parent / "parity/fake_model.py"
TICK = os.sysconf("SC_CLK_TCK")
READS = [["read", {"path": "src/a.txt"}], ["rg", {"patterns": ["needle"], "limit": 50}]]
SCENARIOS = {
    "answer": ("One short answer", [{"text": "Done."}]),
    "tools": ("20 rounds of read and rg", [{"calls": READS}] * 20 + [{"text": "Done."}]),
    "stream": ("One answer in 10,000 pieces", [{"text": "word " * 10_000, "chunks": 10_000}]),
}


def owned(home: str) -> list[int]:
    """Processes started for this measurement. HOME is unique to it and inherited."""
    want, found = f"HOME={home}".encode(), []
    for name in os.listdir("/proc"):
        if name.isdigit():
            try:
                if want in Path(f"/proc/{name}/environ").read_bytes().split(b"\0"):
                    found.append(int(name))
            except OSError:
                pass
    return found


def pss(pid: int) -> int:
    try:
        for line in Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines():
            if line.startswith("Pss:"):
                return int(line.split()[1])
    except OSError:
        pass
    return 0


def cpu(pid: int) -> float:
    try:
        fields = Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()
    except OSError:
        return 0.0
    return sum(map(int, fields[11:15])) / TICK


class Bench:
    def __init__(self, program: str, serve: list[str]) -> None:
        self.program, self.serve = str(Path(program).resolve()), serve

    def run(self, replies: list[dict] | None, warm: bool) -> dict[str, float]:
        base = Path(tempfile.mkdtemp(prefix="yoke-bench-"))
        home, project = base / "home", base / "project"
        for d in (home / ".yoke", home / ".yoke-blood", project / "src", base / "run"):
            d.mkdir(parents=True, mode=0o700)
        for name in "abcdefgh":
            lines = (f"{i} needle" if i % 40 == 0 else f"{i} some text" for i in range(2000))
            (project / f"src/{name}.txt").write_text("\n".join(lines))
        env = {"PATH": os.environ["PATH"], "HOME": str(home), "XDG_RUNTIME_DIR": str(base / "run"),
               "LANG": "C.UTF-8", "TERM": "dumb", "OPENCODE_API_KEY": "test"}
        server = daemon = None
        try:
            args = ["version"]
            if replies is not None:
                first = [{"text": "Ready."}] if warm and self.serve else []
                (base / "replies.json").write_text(json.dumps(first + replies))
                server = subprocess.Popen([sys.executable, FAKE, base / "replies.json", base / "log"],
                                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
                env["YOKE_OPENCODE_GO_BASE_URL"] = f"http://127.0.0.1:{server.stdout.readline().split()[0]}"
                args = ["--model", "opencode-go:deepseek-v4.1-flash", "--headless", "Go"]
            if warm and self.serve:
                daemon = subprocess.Popen([self.program, *self.serve], env=env, cwd=project,
                                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                self.wait_ready(env, project)
                # The extra reply is for this turn. Its title request can outlast it.
                subprocess.run([self.program, *args], env=env, cwd=project, check=True, capture_output=True)
                time.sleep(1)
            return self.measure(args, env, project, str(home))
        finally:
            for pid in owned(str(home)):
                try:
                    os.kill(pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            for child in (daemon, server):
                if child:
                    child.kill()
                    child.wait()
            shutil.rmtree(base, ignore_errors=True)

    def wait_ready(self, env: dict[str, str], project: Path) -> None:
        for _ in range(100):
            if subprocess.run([self.program, "daemon", "status"], env=env, cwd=project, capture_output=True).returncode == 0:
                return
            time.sleep(0.1)
        raise RuntimeError("the daemon did not start")

    def measure(self, args: list[str], env: dict[str, str], project: Path, home: str) -> dict[str, float]:
        before = {pid: cpu(pid) for pid in owned(home)}
        start = time.perf_counter()
        client = subprocess.Popen([self.program, *args], env=env, cwd=project,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        peak, stop = 0, threading.Event()

        def sample() -> None:
            nonlocal peak
            pids, looked = {client.pid, *before}, 0.0
            while not stop.is_set():
                if time.perf_counter() - looked > 0.05:
                    pids, looked = {client.pid, *owned(home)}, time.perf_counter()
                peak = max(peak, sum(pss(pid) for pid in pids))
                time.sleep(0.005)

        sampler = threading.Thread(target=sample)
        sampler.start()
        errors = client.stderr.read()
        _, status, usage = os.wait4(client.pid, 0)
        wall = time.perf_counter() - start
        client.returncode = os.waitstatus_to_exitcode(status)
        stop.set()
        sampler.join()
        if client.returncode:
            raise RuntimeError(f"{args}: {errors.decode()[-500:]}")
        others = sum(cpu(pid) - before.get(pid, 0) for pid in owned(home))
        return {"wall": wall, "cpu": usage.ru_utime + usage.ru_stime + others, "memory": max(peak, usage.ru_maxrss) / 1024}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("yoke")
    parser.add_argument("blood")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--json")
    parser.add_argument("--blood-serve", default="serve --daemon --no-idle-exit", help="arguments that start yoke-blood's daemon")
    o = parser.parse_args()
    programs = {"yoke": Bench(o.yoke, ["serve", "--daemon", "--no-idle-exit"]),
                "yoke-blood": Bench(o.blood, o.blood_serve.split())}
    cases = [("start", "Print the version", None, False)]
    cases += [("cold answer", "One short answer, nothing running yet", SCENARIOS["answer"][1], False)]
    cases += [(name, text, replies, True) for name, (text, replies) in SCENARIOS.items()]
    results = {}
    print(f"load average {os.getloadavg()[0]:.1f} on {os.cpu_count()} threads, {o.runs} runs each")
    for name, text, replies, warm in cases:
        rows = {p: [] for p in programs}
        for _ in range(o.runs):
            for p, bench in programs.items():
                rows[p].append(bench.run(replies, warm))
        results[name] = rows
        print(f"\n{name}: {text}")
        for p, runs in rows.items():
            wall, busy, memory = ([r[k] for r in runs] for k in ("wall", "cpu", "memory"))
            print(f"  {p:<11} {statistics.median(wall):7.3f} s ({min(wall):.3f}-{max(wall):.3f})"
                  f"  cpu {statistics.median(busy):6.3f} s  memory {statistics.median(memory):6.1f} MB", flush=True)
    if o.json:
        Path(o.json).write_text(json.dumps(results, indent=1))


main()

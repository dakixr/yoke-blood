"""Bounded local load, malformed clients, queue interruption and abrupt restart."""

import concurrent.futures
import os
from pathlib import Path
import socket
import statistics
import sys
import tempfile
import time

from parity import call, start


def rss(pid):
    return (
        int(Path(f"/proc/{pid}/statm").read_text().split()[1])
        * os.sysconf("SC_PAGE_SIZE")
        // 1024
    )


def cpu(pid):
    return sum(map(int, Path(f"/proc/{pid}/stat").read_text().split()[13:15]))


def wire(r, msg, uds=False, keep=False):
    if uds:
        s = socket.socket(socket.AF_UNIX)
        s.connect(r["socket"])
    else:
        s = socket.create_connection(("127.0.0.1", r["port"]), timeout=3)
    s.settimeout(4)
    s.sendall(msg)
    if keep:
        return s
    try:
        return s.recv(4096)
    finally:
        s.close()


def benchmark(rec, pid, tmp):
    for i in range(50):
        assert (
            call(rec, "session", dict(id=f"session{i}", location=dict(directory=tmp)))[
                0
            ]
            == 200
        )
        if not i:
            print("1 session KiB", rss(pid))
    print("50 sessions KiB", rss(pid))
    a = cpu(pid)
    time.sleep(2)
    print("idle CPU %", (cpu(pid) - a) * 50 / os.sysconf("SC_CLK_TCK"))
    latencies = []
    for _ in range(100):
        a = time.monotonic()
        assert call(rec, "session/session0")[0] == 200
        latencies.append(1000 * (time.monotonic() - a))
    print(
        "session GET median/p95 ms",
        round(statistics.median(latencies), 3),
        round(sorted(latencies)[94], 3),
    )
    with concurrent.futures.ThreadPoolExecutor(32) as pool:
        assert all(
            x[0] == 200
            for x in pool.map(lambda _: call(rec, "session/session0"), range(250))
        )


def hostile(rec):
    host = f"127.0.0.1:{rec['port']}"
    auth = "Authorization: Bearer " + rec["token"] + "\r\n"
    assert call(rec, "session", headers={})[0] == 401
    assert b"200" in wire(
        rec, b"GET /api/v1/session HTTP/1.1\r\nHost: yoke\r\n\r\n", uds=True
    )
    for header in [
        "Host: attacker.invalid",
        f"Host: {host}\r\nOrigin: https://attacker.invalid",
        f"Host: {host}\r\nHost: {host}",
    ]:
        assert (
            b" 4"
            in wire(
                rec, f"GET /api/v1/session HTTP/1.1\r\n{header}\r\n{auth}\r\n".encode()
            )[:15]
        )
    for body in [
        b"\xff",
        b"{",
        b"[]",
        b"[" * 50000 + b"]" * 50000,
        b'{"id":"\\u0000"}',
    ]:
        msg = f"POST /api/v1/session HTTP/1.1\r\nHost: {host}\r\n{auth}Content-Length: {len(body)}\r\n\r\n".encode()
        assert b" 4" in wire(rec, msg + body)[:15]
    for length in ("9999999999999999999999999999999999", "209715200", "-100"):
        assert (
            b" 4"
            in wire(
                rec,
                f"POST /api/v1/session HTTP/1.1\r\nHost: {host}\r\n{auth}Content-Length: {length}\r\n\r\n".encode(),
            )[:15]
        )
    assert (
        call(rec, "session/session0/prompt", dict(prompt=dict(text="x" * 1048577)))[0]
        == 413
    )
    streams = [
        wire(
            rec,
            f"GET /api/v1/event?client=test HTTP/1.1\r\nHost: {host}\r\n{auth}\r\n".encode(),
            keep=True,
        )
        for _ in range(40)
    ]
    for s in streams[:20]:
        s.close()
    for i in range(30):
        assert (
            call(rec, "session/session0", dict(title=f"title {i}"), "PATCH")[0] == 200
        )
    assert call(rec, "health")[0] == 200
    for s in streams[20:]:
        s.close()
    time.sleep(0.4)
    assert not call(rec, "daemon")[1]["data"]["leases"]


def run(exes):
    for i, exe in enumerate(exes):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp) / "home"
            with start(
                exe, home, bool(i), [dict(text="slow reply", chunks=2, delay=2)]
            ) as (p, r):
                benchmark(r, p.pid, tmp)
                if i:
                    continue
                hostile(r)
                path = "session/session0/"

                def prompt(key, delivery="queue"):
                    assert (
                        call(
                            r,
                            path + "prompt",
                            dict(id=key, prompt=dict(text=key), delivery=delivery),
                        )[0]
                        == 200
                    )

                prompt("one")
                prompt("two")
                assert call(r, path + "interrupt", {})[1]["data"]["interrupted"]
                assert (
                    call(r, path + "wait?timeoutMs=3000", {})[1]["data"]["state"]
                    == "idle"
                )
                assert call(r, path + "queue")[1]["data"]["held"] == {
                    "reason": "interrupt"
                }
                assert call(r, path + "queue/resume", {})[0] == 200
                prompt("three")
                time.sleep(0.1)
                p.kill()
                p.wait()
            with start(exe, home) as (_, r):
                assert call(r, path + "input/two")[1]["data"]["outcome"] == "recovered"
                assert call(r, path + "queue")[1]["data"]["held"] == {
                    "reason": "daemon_restart"
                }
                review = call(r, path + "queue")[1]["data"]["recovery"]
                assert review["interruptedInputIDs"] == ["two"]
                assert call(r, path + "queue/resume", {})[0] == 409
                assert call(r, path + "recovery", {"id": review["id"]})[0] == 200
                assert (
                    call(r, path + "wait?timeoutMs=5000", {})[1]["data"]["state"]
                    == "idle"
                )
                assert (
                    call(r, path + "input/three")[1]["data"]["outcome"] == "completed"
                )
            print("malformed requests, SSE, interruption, recovery passed")


if __name__ == "__main__":
    run(sys.argv[1:])

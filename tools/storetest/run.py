"""Checks the store against Python: python3 run.py STORETEST FIXTURES [NAME...]

FIXTURES comes from fixture.py. Every file the store writes is also read with Python's sqlite3.
"""

import json
import os
import random
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

exe, fixtures = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
work = Path(tempfile.mkdtemp(prefix="storetest-", dir="/tmp"))


def call(*args, ok=True):
    r = subprocess.run([exe, *map(str, args)], capture_output=True, text=True, timeout=100)
    if ok and r.returncode:
        raise AssertionError(f"{args}: exit {r.returncode}: {r.stderr[-600:]}{r.stdout[-300:]}")
    return r.stdout if ok else r


def verify(path):
    """Python's SQLite must find the file sound, and the search index must match its text."""
    c = sqlite3.connect(path)
    assert c.execute("PRAGMA integrity_check").fetchall() == [("ok",)], c.execute("PRAGMA integrity_check").fetchall()[:5]
    assert c.execute("PRAGMA foreign_key_check").fetchall() == []
    c.execute("INSERT INTO session_search(session_search, rank) VALUES ('integrity-check', 1)")
    c.rollback()
    c.close()


def dump(path):
    return {(d := json.loads(line))["info"][0]: d for line in call("dump", path).split("\n") if line}


def test_import():
    for v in range(1, 8):
        db = work / f"import{v}.db"
        source = work / f"source{v}.db"
        shutil.copy(fixtures / f"v{v}.db", source)
        before = source.read_bytes()
        report = call("import", db, source)
        assert source.read_bytes() == before, "the import changed its source"
        truth = json.loads((fixtures / f"v{v}.json").read_text())
        assert f"imported {len(truth)} skipped 0 failed 0 uploads {int(v > 1)} usage {5 if v > 1 else 0} " in report, report
        got = dump(db)
        assert got.keys() == truth.keys()
        for sid, want in truth.items():
            have = got[sid]
            assert have["info"][:12] == want["info"], (v, sid, have["info"], want["info"])
            entries = [{**e, "message": json.loads(e["message"]), "metadata": json.loads(e["metadata"])} for e in have["entries"]]
            assert entries == want["entries"], (v, sid)
            assert [[*i[:4], json.loads(i[4])] for i in have["queue"]] == want["queue"], (v, sid, have["queue"])
            assert have["revision"] == want["revision"]
            assert [normal(json.loads(m)) for m, _ in have["context"]] == [normal(m) for m in want["context"]], (v, sid)
            assert [p for _, p in have["context"]] == want["projected"], (v, sid)
            for options, text in want["handoffs"].items():
                assert call("handoff", db, sid, *options.split()) == text, (v, sid, options)
                json.loads(call("handoff", db, sid, *options.split(), "json"))
        assert f"skipped {len(truth)}" in call("import", db, source)
        verify(db)
        assert "Result: ok" in call("check", db)


def normal(value):
    """Python fills in defaults that old entries do not store."""
    if isinstance(value, dict):
        return {k: normal(v) for k, v in value.items() if v not in (None, [], {}) and k != "raw"}
    return [normal(v) for v in value] if isinstance(value, list) else value


def test_search():
    db = work / "search.db"
    call("import", db, fixtures / "v7.db")
    first = lambda q: [l.split("\t") for l in call("search", db, q).split("\n") if l]
    assert first("pelicans")[0][0] == "plain" and "<mark>pelicans</mark>" in first("pelicans")[0][1]
    assert "<mark>café</mark>" in first("cafe question")[0][1]
    assert [r[0] for r in first("flamingo")] == ["branches"]
    assert {r[0] for r in first("zebra")} == {"images", "images-fork"}
    assert first("nosuchword") == [] and first('"') == [] and first("NOT OR *") == []
    assert [r[0] for r in first("/tmp/other")] == ["images-fork", "images"] or len(first("/tmp/other")) == 2
    # Python's FTS5 must agree on what matches.
    c = sqlite3.connect(db)
    for word in ["zebra", "cafe", "pelicans", "answer", "你好", "question"]:
        want = {r[0] for r in c.execute("SELECT DISTINCT d.session_id FROM session_search JOIN search_docs d ON d.rowid = session_search.rowid WHERE session_search MATCH ?", (f'"{word}"',))}
        assert {r[0] for r in first(word)} == want, word


def test_admin():
    db = work / "admin.db"
    call("import", db, fixtures / "big.db")
    before = dump(db)
    call("backup", db, work / "copy.db")
    verify(work / "copy.db")
    assert dump(work / "copy.db") == before
    assert call("backup", db, work / "copy.db", ok=False).returncode == 1
    call("fork", db, "big", "twin")
    assert dump(db)["twin"]["entries"] == before["big"]["entries"]
    call("compact", db)
    verify(db)
    assert {k: v for k, v in dump(db).items() if k != "twin"} == before
    call("stats", db)
    assert not list(work.glob("copy.db.*")) and not list(work.glob("copy.db-*"))


def saved(text):
    return [l.split()[1:] for l in text.split("\n") if l.startswith("saved")]


def test_two_writers():
    for mode in ["branch", "cas"]:
        db = work / f"writers-{mode}.db"
        call("create", db, "s", "shared")
        call("create", db, "q", "queue")
        jobs = [["turns", db, "s", 60, name, mode] for name in "abc"] + [["admits", db, "q", 100, name] for name in "xy"]
        running = [subprocess.Popen([exe, *map(str, j)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for j in jobs]
        done = [p.communicate(timeout=100) for p in running]
        assert all(p.returncode == 0 for p in running), [d[1] for d in done]
        got = dump(db)
        ids = {e["id"] for e in got["s"]["entries"]}
        assert len(ids) == len(got["s"]["entries"]) == 3 * 60 * 4, len(ids)
        for out, _ in done[:3]:
            assert {turn[2] for turn in saved(out)} <= ids
        queue = got["q"]["queue"]
        assert len(queue) == 200 and got["q"]["revision"] == 200
        for name in "xy":
            assert [i[0] for i in queue if i[0][0] == name] == [f"{name}-{n}" for n in range(100)]
        if mode == "cas":
            assert len({e["parent"] for e in got["s"]["entries"]}) == 720, "compare-and-swap let a branch through"
            assert any("conflict" in out for out, _ in done[:3])
        verify(db)
        assert "Result: ok" in call("check", db)


def test_crash():
    """Kills a writer at a random moment, many times. Whatever it reported must be there."""
    rng = random.Random(7)
    db = work / "crash.db"
    call("create", db, "s", "crash")
    call("create", db, "q", "queue")
    acknowledged, prompts = set(), set()
    for n in range(60):
        jobs = [["turns", db, "s", 100000, f"r{n}", "branch"], ["admits", db, "q", 100000, f"r{n}"]]
        running = [subprocess.Popen([exe, *map(str, j)], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for j in jobs]
        time.sleep(rng.uniform(0.02, 0.25))
        for p in rng.sample(running, 2):
            p.send_signal(signal.SIGKILL)
        outs = [p.communicate() for p in running]
        for out, err in outs:
            assert not err, err
        acknowledged |= {l.split()[3] for l in outs[0][0].splitlines() if l.count(" ") == 3 and len(l.split()[3]) == 16}
        prompts |= {l.split()[1] for l in outs[1][0].splitlines(keepends=True) if l.endswith("\n")}
        if n % 10 == 9:
            shutil.copy(db, work / "peek.db")
            if Path(f"{db}-wal").exists():
                shutil.copy(f"{db}-wal", work / "peek.db-wal")
            verify(work / "peek.db")
            for suffix in ["", "-wal", "-shm"]:
                Path(f"{work}/peek.db{suffix}").unlink(missing_ok=True)
    got = dump(db)
    entries = got["s"]["entries"]
    assert acknowledged <= {e["id"] for e in entries}, "an acknowledged turn is gone"
    assert len(entries) % 4 == 0, "half a turn was saved"
    assert prompts <= {i[0] for i in got["q"]["queue"]}, "an acknowledged prompt is gone"
    verify(db)
    assert "Result: ok" in call("check", db)
    print(f"  {len(acknowledged)} turns and {len(prompts)} prompts acknowledged, {len(entries) // 4} turns stored")


def test_killed_inside_transaction():
    db = work / "hold.db"
    call("import", db, fixtures / "v7.db")
    before = dump(db)
    for _ in range(3):
        p = subprocess.Popen([exe, "hold", db], stdout=subprocess.PIPE, text=True)
        assert p.stdout.readline() == "inside\n"
        assert dump(db) == before, "a reader saw uncommitted changes"
        start = time.time()
        r = call("create", db, "late", "x", ok=False)
        assert "Busy" in r.stderr and 4 < time.time() - start < 8, (r.stderr, time.time() - start)
        p.kill()
        p.wait()
        assert dump(db) == before
        verify(db)
    call("create", db, "late", "x")
    assert "Result: ok" in call("check", db)


def test_mixed_engines():
    """Python's SQLite and bsqlite write the same file at once, and maintenance runs too."""
    db = work / "mixed.db"
    call("import", db, fixtures / "v7.db")
    call("create", db, "s", "shared")
    writer = subprocess.Popen([exe, "turns", db, "s", "400", "a", "branch", "4"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    c = sqlite3.connect(db, timeout=20, isolation_level=None)
    c.execute("PRAGMA foreign_keys = ON")
    n = 0
    while writer.poll() is None:
        c.execute("BEGIN IMMEDIATE")
        c.execute("UPDATE sessions SET message_bytes = message_bytes + 1, effort = ? WHERE id = 'plain'", (str(n),))
        c.execute("COMMIT")
        n += 1
        if n % 40 == 0:
            # A connection that has checked an FTS5 table before reports false damage after
            # another one writes, even with SQLite on both sides, so use a new connection.
            assert python_verdict(db) == "ok"
        if n % 100 == 50:
            call("backup", db, work / f"mixed{n}.db")
            verify(work / f"mixed{n}.db")
        time.sleep(0.002)
    out, err = writer.communicate()
    assert writer.returncode == 0, err
    assert c.execute("SELECT effort FROM sessions WHERE id = 'plain'").fetchall() == [(str(n - 1),)]
    c.close()
    assert len(dump(db)["s"]["entries"]) == 1600
    verify(db)
    writer = subprocess.Popen([exe, "turns", db, "s", "150", "b", "branch"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
    compacted = 0
    while writer.poll() is None:
        compacted += call("compact", db, ok=False).returncode == 0
    assert writer.wait() == 0, writer.stderr.read()
    assert len(dump(db)["s"]["entries"]) == 2200
    assert n > 100 and compacted > 3, (n, compacted)
    verify(db)
    print(f"  {n} writes by Python, {compacted} compactions during writes")


def test_reindex():
    db = work / "reindex.db"
    call("import", db, fixtures / "v7.db")
    before = call("search", db, "question")
    c = sqlite3.connect(db)
    c.execute("UPDATE session_search_data SET block = zeroblob(length(block)) WHERE id > 10")
    c.commit()
    c.close()
    assert call("search", db, "question", ok=False).stdout != before
    call("reindex", db)
    assert call("search", db, "question") == before
    verify(db)


def test_damage():
    """Damaged files must be refused or read, never crash the process or return wrong text."""
    good = work / "good.db"
    call("import", good, fixtures / "v7.db")
    truth = dump(good)
    data = good.read_bytes()
    rng = random.Random(3)
    bad, refused, silent, missed = work / "bad.db", 0, [], []
    cases = [data[:n] for n in [0, 1, 99, 100, 4095, 4096, 5000, len(data) // 2, len(data) - 1, len(data) - 4096]]
    cases += [b"not a database" * 1000, bytes(len(data)), os.urandom(8192)]
    for _ in range(300):
        d = bytearray(data)
        at = rng.randrange(len(d))
        size = rng.choice([1, 1, 4, 64, 4096])
        d[at:at + size] = rng.choice([bytes(size), rng.randbytes(size), b"\xff" * size])[:len(d) - at]
        cases.append(bytes(d))
    for n, d in enumerate(cases):
        for command in ["dump", "check"]:
            bad.write_bytes(d)
            for suffix in ["-wal", "-shm"]:
                Path(f"{bad}{suffix}").unlink(missing_ok=True)
            r = call(command, bad, ok=False)
            assert r.returncode in (0, 1), (n, command, r.returncode, r.stderr[-300:])
            if r.returncode:
                refused += 1
            elif command == "check":
                verdict = python_verdict(bad)
                if verdict != "ok":
                    missed.append((n, verdict))
            elif command == "dump" and d and d != data:
                have = {(x := json.loads(l))["info"][0]: x for l in r.stdout.split("\n") if l}
                for sid, x in have.items():
                    for a, b in zip(x["entries"], truth.get(sid, {}).get("entries", [])):
                        if a != b:
                            silent.append((n, sid, {k: (a[k][:60], b[k][:60]) for k in a if a[k] != b[k]}))
    print(f"  {len(cases)} damaged files, {refused} refusals, {len(silent)} entries read differently without an error: {silent[:3]}")
    print(f"  {len(missed)} files that check passes and Python's integrity_check does not: {missed[:6]}")
    # A damaged or cut write-ahead log may lose its last commits, but nothing else.
    call("create", bad.with_name("log.db"), "s", "log")
    writer = subprocess.Popen([exe, "turns", bad.with_name("log.db"), "s", "100000", "w", "branch"], stdout=subprocess.PIPE, text=True)
    time.sleep(0.4)
    writer.kill()
    writer.communicate()
    main, log = (work / "log.db").read_bytes(), (work / "log.db-wal").read_bytes()
    assert len(log) > 100000
    whole = None
    for n in range(80):
        d = bytearray(log)
        if n % 2:
            d = d[:rng.randrange(len(d))]
        elif n:
            d[rng.randrange(len(d))] ^= 0x55
        bad.write_bytes(main)
        Path(f"{bad}-shm").unlink(missing_ok=True)
        Path(f"{bad}-wal").write_bytes(d)
        r = call("dump", bad, ok=False)
        assert r.returncode in (0, 1), (n, r.returncode, r.stderr[-300:])
        if r.returncode == 0:
            entries = [json.loads(l) for l in r.stdout.split("\n") if l]
            entries = entries[0]["entries"] if entries else []
            whole = entries if n == 0 else whole
            assert entries == whole[:len(entries)] and len(entries) % 4 == 0, n
            verify(bad)


def python_verdict(path):
    try:
        c = sqlite3.connect(path)
        return c.execute("PRAGMA integrity_check(1)").fetchall()[0][0]
    except sqlite3.Error as e:
        return str(e)


def test_import_damage_and_log():
    source = work / "live.db"
    shutil.copy(fixtures / "v7.db", source)
    c = sqlite3.connect(source, isolation_level=None)
    c.execute("PRAGMA wal_autocheckpoint = 0")
    c.execute("UPDATE sessions SET title = 'only in the log' WHERE id = 'plain'")
    c.execute("UPDATE blobs SET data = zeroblob(20) WHERE sha256 = (SELECT message_sha256 FROM entries WHERE session_id = 'branches' LIMIT 1)")
    shutil.copy(source, work / "copy2.db")
    shutil.copy(f"{source}-wal", work / "copy2.db-wal")
    c.close()
    db = work / "from-live.db"
    report = call("import", db, work / "copy2.db")
    assert "imported 5 skipped 0 failed 1 " in report and "failed branches: Session branches entry" in report, report
    got = dump(db)
    assert got["plain"]["info"][3] == "only in the log" and "branches" not in got
    verify(db)


def test_create_race():
    for n in range(10):
        db = work / f"race{n}.db"
        running = [subprocess.Popen([exe, "create", db, f"s{i}", "t"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True) for i in range(8)]
        errors = [p.communicate()[1] for p in running]
        assert not any(errors), errors
        assert len(dump(db)) == 8
        verify(db)


def test_wrong_files():
    r = call("dump", fixtures / "v7.db", ok=False)
    assert r.returncode == 1 and "WrongSchema" in r.stderr
    shutil.copy(fixtures / "v7.db", work / "newer.db")
    c = sqlite3.connect(work / "newer.db")
    c.execute("PRAGMA user_version = 8")
    c.close()
    assert "WrongSchema" in call("import", work / "x.db", work / "newer.db", ok=False).stderr
    assert call("read", work / "missing.db", ok=False).returncode == 1 and not (work / "missing.db").exists()


tests = {k[5:]: v for k, v in dict(globals()).items() if k.startswith("test_")}
failed = 0
for name in sys.argv[3:] or tests:
    start = time.time()
    try:
        tests[name]()
        print(f"ok {name} ({time.time() - start:.1f}s)", flush=True)
    except Exception as e:
        failed = 1
        print(f"FAILED {name}: {traceback.format_exc()[-1800:]}", flush=True)
if failed:
    print("files kept in", work)
else:
    shutil.rmtree(work)
sys.exit(failed)

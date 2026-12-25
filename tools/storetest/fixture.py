"""Builds synthetic Python Yoke databases for the import tests.

    HOME=/tmp/x PYTHONPATH=YOKE/src YOKE/.venv/bin/python fixture.py OUT_DIR

Writes one v<N>.db per schema version with the same sessions, and v<N>.json with what
Python reads back after its own migration. big.db holds a 2,000-entry session and 300 others.
"""

import base64
import hashlib
import json
import os
import shutil
import sqlite3
import sys
from pathlib import Path

from yoke.agent.models import CompactionHandoff, MemorySnapshot, Message, TokenUsage, ToolCall, ToolFunction
from yoke.agent.session_tree import SessionTree
from yoke.agent.skills.models import ActiveSkill
from yoke.session.admissions import AdmissionStore
from yoke.session.handoff import build_session_handoff, render_session_handoff_markdown
from yoke.session.queue import PersistedPendingInput, load_prompt_queue_snapshot, prompt_queue_transaction
from yoke.session.repository.rows import decode_payload_bytes
from yoke.session.repository.store import SessionStore
from yoke.storage.schema import _statements, migrations

out = Path(sys.argv[1]).resolve()
assert str(out).startswith("/tmp/") and str(Path.home()).startswith("/tmp/"), "use an isolated HOME and output directory"
out.mkdir(parents=True, exist_ok=True)

PNG = "data:image/png;base64," + base64.b64encode(bytes(range(256)) * 40).decode()
ODD = "data:image/png;base64,QUJ="  # not canonical, so it stays in the text


def call(i, name="read", args='{"path":"a.py"}'):
    return ToolCall(id=i, function=ToolFunction(name=name, arguments=args))


def image(url=PNG, label=None):
    return {"type": "image_url", "image_url": {"url": url}, "label": label}


def turn(tree, n, text="answer", big=1):
    tree.append_message(Message.user(f"question {n} caf\u00e9 \u4f60\u597d \U0001f600 " + "word " * (n % 40) * big))
    tree.append_message(Message(role="assistant", content="", tool_calls=[call(f"c{n}")], reasoning_content="think \"hard\"\n", reasoning_signature="sig"))
    result = Message.tool(f"c{n}", json.dumps({"ok": True, "text": "line\n" * (n % 90) * big}))
    result.set_provider_result_projection("ok\nline")
    tree.append_message(result)
    tree.append_message(Message(role="assistant", content=f"{text} {n} <b>\u2028\x7f</b>", phase="final_answer",
        usage=TokenUsage(input_tokens=10 + n, output_tokens=5, cached_input_tokens=3, raw={"x": 1})))


def save(store, sid, tree, **kw):
    export = tree.export()
    return store.save(sid, [], conversation_entries=list(export.entries), leaf_id=export.leaf_id, **kw)


def build(root):
    store = SessionStore(root, migrate=True)
    t = SessionTree.from_messages([])
    for n in range(6):
        turn(t, n)
    save(store, "plain", t, root="/tmp", title="Plain session about pelicans", provider_name="zai", model_id="glm", reasoning_effort="high", context_window_tokens=200000)

    t = SessionTree.from_messages([])
    t.append_message(Message.user([{"type": "text", "text": "look at this"}, image(label="[Image 1]"), image(ODD), image("https://example.com/a.png")]))
    t.append_message(Message(role="assistant", content="", tool_calls=[call("i1", "attach_image")]))
    t.append_message(Message.tool("i1", '{"ok":true}'))
    t.append_tool_context(Message.user([{"type": "text", "text": "attached"}, {"type": "local_image", "path": "/tmp/shot.png", "data_url": PNG}]))
    t.append_message(Message.assistant("a zebra"))
    save(store, "images", t, root="/tmp/other", title="Images")

    # Two branches, a label, and a leaf that is not the newest entry.
    t = SessionTree.from_messages([])
    turn(t, 1)
    fork_at = t.current
    turn(t, 2, "left branch flamingo")
    left = t.current
    t.checkout(fork_at)
    turn(t, 3, "right branch")
    t.navigate(left, branch_summary="tried the right branch")
    turn(t, 4)
    t.set_label(fork_at, "  fork   point ")
    rec = save(store, "branches", t, title="Branches")

    t = SessionTree.from_messages([])
    t.append_active_skills([ActiveSkill(name="demo", description="d", source_path="<inline>", content="Say demo.")])
    for n in range(8):
        turn(t, n)
    t.append_checkpoint("We counted pelicans.", retained_messages=[Message.user([{"type": "text", "text": "keep me"}, image()]), Message.user("and me")], mid_turn=True, reason="threshold")
    turn(t, 20, "after compaction")
    t.append_checkpoint("Second summary.", retained_messages=[Message.user("latest")])
    for n in range(21, 25):
        turn(t, n)
    t.append_interrupted_turn(user_message=Message.user("stop here"), notice="The previous response was interrupted by the user.")
    save(store, "compacted", t, title="Compacted", active_skills=[ActiveSkill(name="demo", description="d", source_path="<inline>", content="Say demo.")])

    # A crash left a tool call open.
    t = SessionTree.from_messages([])
    t.append_message(Message.user("run it"))
    t.append_message(Message(role="assistant", content="", tool_calls=[call("open1"), call("open2")]))
    save(store, "dangling", t)
    store.set_pinned("dangling", True)
    store.fork("images", new_session_id_value="images-fork")

    # A label edit in the database, with an image inside the replaced metadata.
    entry = store.load("compacted")
    target = next(e for e in entry.conversation_entries if e.kind == "memory_snapshot")
    target.metadata["label"] = "checkpoint"
    store.save_indexed_entry_metadata("compacted", target, existing_record=entry)

    with prompt_queue_transaction(root, "plain") as tx:
        for i, kind in enumerate(["queued", "steering", "queued"]):
            tx.snapshot.prompts.append(PersistedPendingInput(id=f"q{i}", prompt=f"prompt {i} \u00e9", kind=kind, created_at="2026-12-01T00:00:00+00:00", paused=i == 2, attachments=[{"uri": "u", "name": "n", "mime": "image/png"}] if i == 0 else []))
        tx.snapshot.revision = 7
        tx.commit()
    with store.database.write() as c:
        c.execute("INSERT INTO blobs VALUES (?, ?)", (hashlib.sha256(b"file").hexdigest(), b"file"))
        c.execute("INSERT INTO uploads VALUES ('up1','plain','a.txt','text/plain',4,?,'2099-01-01T00:00:00+00:00',1)", (hashlib.sha256(b"file").hexdigest(),))
        for i in range(5):
            data = json.dumps({"event_id": f"e{i}", "usage": {"input_tokens": i}})
            c.execute("INSERT INTO usage_events VALUES (?,?,?,?,?,?,?,?,?,?)", (f"e{i}", f"2026-12-0{i+1}T00:00:00+00:00", "zai", "glm", "cli", "plain", i, 2, None, data))
    return store


def truth(path, root, target):
    """What Python reads, keyed by session."""
    shutil.copy(path, root / "yoke.db")
    store = SessionStore(root, migrate=True)
    result = {}
    for info in store.list_index_entries():
        r = store.load(info.id)
        from yoke.agent.session_tree.projections import ProviderProjection
        messages = [m.to_message() for m in SessionTree.restore(r.conversation_entries, r.leaf_id).project(ProviderProjection()).messages]
        with store.database.read() as c:
            raw = []
            for row in c.execute("SELECT e.kind, e.parent_id, e.created_at, e.id, e.message_sha256, b.data, e.metadata_sha256, m.data, e.metadata FROM entries e LEFT JOIN blobs b ON b.sha256=e.message_sha256 LEFT JOIN blobs m ON m.sha256=e.metadata_sha256 WHERE session_id=? ORDER BY seq", (r.id,)).fetchall():
                body, metadata = decode_payload_bytes(c, r.id, row[3:])
                body = json.loads(body)
                raw.append({"id": row[3], "parent": row[1] or "", "kind": row[0], "created_at": row[2], "message": body["message"], "metadata": json.loads(metadata) if metadata else body["metadata"]})
        queue = load_prompt_queue_snapshot(root, r.id)
        result[r.id] = {
            "info": [r.id, r.origin, r.root or "", r.title or "", str(r.pinned).lower(), r.provider_name or "", r.model_id or "", r.reasoning_effort or "", r.leaf_id or "", r.created_at, r.updated_at, r.last_user_message_at or ""],
            "entries": raw,
            "queue": [[p.id, p.prompt, "paused" if p.paused else "queued", "steer" if p.kind == "steering" else "queue", p.attachments] for p in queue.prompts],
            "revision": queue.revision,
            "context": [m.model_dump(mode="json") for m in messages],
            "projected": [m.provider_result_projection or "" for m in messages],
            "handoffs": {f"{chars} {tail} {detail}": render_session_handoff_markdown(build_session_handoff(r.id, store=store, max_chars=chars, tail=tail or None, tool_detail=detail))
                for chars, tail, detail in [(64000, 0, "compact"), (64000, 2, "full"), (10000, 0, "full"), (10000, 1, "compact")]},
        }
    target.write_text(json.dumps(result))


def downgrade(latest, version, target):
    """Writes the rows of a current database into an older schema."""
    src = sqlite3.connect(latest)
    db = sqlite3.connect(target, isolation_level=None)
    db.create_function("yoke_sha256", 1, lambda d: hashlib.sha256(d).hexdigest())
    db.execute("PRAGMA auto_vacuum=INCREMENTAL")
    db.execute("PRAGMA journal_mode=WAL")
    for number, sql in migrations()[:version]:
        for statement in _statements(sql):
            db.execute(statement)
        db.execute(f"PRAGMA user_version={number}")
    names = lambda c, t: [r[1] for r in c.execute(f"PRAGMA table_info({t})")]
    db.execute("BEGIN")
    raws = {}
    helper = SessionStore(latest.parent, migrate=False)
    with helper.database.read() as c:
        for row in c.execute("SELECT e.session_id, e.id, e.message_sha256, b.data, e.metadata_sha256, m.data, e.metadata FROM entries e LEFT JOIN blobs b ON b.sha256=e.message_sha256 LEFT JOIN blobs m ON m.sha256=e.metadata_sha256").fetchall():
            raws[row[0], row[1]] = decode_payload_bytes(c, row[0], row[1:])
    for table in ["sessions", "blobs", "blob_codecs", "blob_refs", "blob_compaction", "entries", "inputs", "session_queues", "events", "uploads", "usage_events"]:
        have = names(db, table)
        if not have:
            continue
        cols = [n for n in names(src, table) if n in have]
        for row in src.execute(f"SELECT {', '.join(cols)} FROM {table}").fetchall():
            value = dict(zip(cols, row))
            if table == "blobs" and version < 4:
                continue
            if table == "uploads" and version < 4:
                db.execute("INSERT OR IGNORE INTO blobs VALUES (?, ?)", (value["sha256"], b"file"))
            if table == "entries" and version < 4:
                raw, metadata = raws[value["session_id"], value["id"]]
                value["metadata"] = metadata
                if version == 1:
                    value["message"] = raw
                else:
                    db.execute("INSERT OR IGNORE INTO blobs VALUES (?, ?)", (value["message_sha256"], raw))
            if table == "inputs" and version < 6 and value.get("admission"):
                admission = json.loads(value["admission"])
                admission.pop("phase", None)
                value["admission"] = json.dumps(admission)
            db.execute(f"INSERT INTO {table} ({', '.join(value)}) VALUES ({', '.join('?' * len(value))})", tuple(value.values()))
    db.execute("COMMIT")
    db.close()


work = out / "work"
shutil.rmtree(work, ignore_errors=True)
store = build(work / "latest")
store.database.close()
c = sqlite3.connect(work / "latest/yoke.db")
c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
c.close()
shutil.copy(work / "latest/yoke.db", out / "v7.db")
for v in range(1, 7):
    (out / f"v{v}.db").unlink(missing_ok=True)
    downgrade(work / "latest/yoke.db", v, out / f"v{v}.db")
for v in range(1, 8):
    root = work / f"truth{v}"
    root.mkdir()
    truth(out / f"v{v}.db", root, out / f"v{v}.json")

big = SessionStore(work / "big", migrate=True)
t = SessionTree.from_messages([])
for n in range(500):
    turn(t, n, "big answer", 3)
save(big, "big", t, root="/work", title="Two thousand entries")
for i in range(300):
    t = SessionTree.from_messages([])
    for n in range(5):
        turn(t, i + n, "small zebra" if i % 7 == 0 else "small")
    save(big, f"s{i:03}", t, root="/work" if i % 2 else "/elsewhere", title=f"Session {i}")
big.database.close()
c = sqlite3.connect(work / "big/yoke.db")
c.execute("PRAGMA wal_checkpoint(TRUNCATE)")
c.close()
shutil.copy(work / "big/yoke.db", out / "big.db")
print("fixtures in", out)

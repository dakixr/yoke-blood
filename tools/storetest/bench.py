"""Times Python Yoke on a copy of big.db, for comparison with `storetest bench`.

    HOME=/tmp/x PYTHONPATH=YOKE/src YOKE/.venv/bin/python bench.py BIG_DB
"""

import shutil
import statistics
import sys
import tempfile
import time
from pathlib import Path

from yoke.agent.models import Message
from yoke.agent.session_tree import SessionTree
from yoke.agent.session_tree.projections import ProviderProjection
from yoke.http.reads.catalog import SessionCatalogQueries
from yoke.session.repository.store import SessionStore

assert str(Path.home()).startswith("/tmp/"), "use an isolated HOME"
root = Path(tempfile.mkdtemp(prefix="storebench-", dir=sys.argv[2] if len(sys.argv) > 2 else "/tmp"))
shutil.copy(sys.argv[1], root / "yoke.db")
SessionStore(root, migrate=True).database.close()
times = {}


def timed(name, f):
    start = time.perf_counter()
    result = f()
    times.setdefault(name, []).append(time.perf_counter() - start)
    return result


def page(store, search):
    q = SessionCatalogQueries(store.database)
    return q.sessions(directory=None, search=search, pinned=None, archived=None, order="updatedDesc", limit=50, anchor_id=None)


def context(record):
    tree = SessionTree.restore(record.conversation_entries, record.leaf_id)
    tree.project(ProviderProjection())
    return tree


for _ in range(15):
    store = timed("open", lambda: SessionStore(root))
    timed("list", lambda: page(store, None))
    record = timed("load", lambda: store.load("big"))
    timed("search", lambda: page(store, "zebra"))
    tree = timed("context", lambda: context(record))
    count = len(tree.entries)
    tree.append_message(Message.user("bench prompt"))
    tree.append_message(Message.assistant("bench answer"))
    delta = tree.export_append_delta(count)
    timed("save", lambda: store.save_indexed_tree_navigation("big", existing_record=record, leaf_id=delta.leaf_id, appended_entries=delta.entries))
    store.database.close()
shutil.rmtree(root)
for name, values in times.items():
    print(name, round(statistics.median(values) * 1e6), "us")

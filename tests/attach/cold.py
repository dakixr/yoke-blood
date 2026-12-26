"""Choosing the cold compaction model in the real terminal. Needs pyte and the byoke binary."""

import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tests/daemon"), str(ROOT / "tests/cli")]
from parity import call, start
from term import Term, key


def run(binary):
    replies = [{"text": t} for t in ("first", "a summary", "second", "third")]
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "home"
        with start(binary, home, replies=replies) as (_, rec):
            endpoint = dict(base_url=rec["fake_url"], model="summarizer", context_window=400000, efforts=["low", "high"])
            (home / ".byoke/config.json").write_text(json.dumps({"providers": {"local": endpoint}}))
            info = call(rec, "session", dict(id="root", title="Root", location=dict(directory=tmp), startup=True))[1]["data"]
            call(rec, "session/root/prompt", dict(prompt=dict(text="one")))
            call(rec, "session/root/wait?timeoutMs=5000", {})

            def expire():
                with sqlite3.connect(info["databasePath"]) as db:
                    db.execute("UPDATE model_clock SET completed='2001-01-01T00:00:00Z'")
                db.close()

            def requests():
                return [r["body"] for r in map(json.loads, (home / "requests").read_text().splitlines()) if not r["title"]]

            expire()
            env = dict(os.environ, HOME=str(home), TERM="xterm-256color", OPENCODE_API_KEY="test-key", YOKE_OPENCODE_GO_BASE_URL=rec["fake_url"])
            term = Term([str(Path(binary).resolve()), "resume", "root"], 110, 30, env=env, cwd=tmp)
            screen = lambda: "\n".join(term.lines())
            try:
                assert term.until("cache expired: opencode-go:deepseek-v4.1-flash:high summarizes first · /cold"), screen()
                term.send("/cold" + key("enter"))
                assert term.until("Summarize older context before the next prompt with:"), screen()
                assert term.until("local"), screen()
                for _ in range(20):
                    if any(line.startswith(">") and "summarizer" in line for line in term.lines()):
                        break
                    term.send(key("up"))
                    term.run(0.1)
                term.send(key("enter"))
                assert term.until("Thinking effort for summarizer:"), screen()
                term.send(key("up") + key("enter"))
                assert term.until("Send this conversation to local?"), screen()
                term.send(key("down") + key("enter"))
                assert term.until("cache expired: local:summarizer:low summarizes first"), screen()
                term.send("two" + key("enter"))
                assert term.until("second"), screen()
                term.run(0.5)
                assert not any("cache expired" in line for line in term.lines()[-6:]), screen()
                first, summary, second = requests()
                assert (summary["model"], summary["reasoning_effort"]) == ("summarizer", "low")
                assert second["model"] == first["model"]
                assert [m["content"] for m in second["messages"][-2:]] == ["a summary", "two"]
                # Warm again: the command explains itself instead of offering a menu.
                term.send("/cold" + key("enter"))
                assert term.until("Cold compaction on. After 30 minutes idle"), screen()
                term.send("/cold off" + key("enter"))
                assert term.until("Cold compaction off."), screen()
                expire()
                term.send("three" + key("enter"))
                assert term.until("third"), screen()
                assert len(requests()) == 4
                print("toolbar, model, effort, consent, one prompt and opt-out passed in the terminal")
            finally:
                term.close()


if __name__ == "__main__":
    run(sys.argv[1])

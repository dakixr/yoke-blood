"""Run actual model tool calls with a PATH that cannot supply fd or rg."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile

from parity import call, start


def run(binary):
    calls = [
        ["fd", dict(extensions=["txt"], sort="path", details=True)],
        ["rg", dict(patterns=["needle"], paths=["a.txt"], context_before=1)],
        ["rg", dict(patterns=["needle"], mode="count", paths=["a.txt"])],
        ["rg", dict(patterns=["needle"], mode="files_with_matches", paths=["a.txt"])],
        ["rg", dict(mode="files", paths=["a.txt"])],
        ["fd", dict(pattern="(", match_mode="regex")],
        ["rg", dict(patterns=["("])],
        ["rg", dict(patterns=["missing"], paths=["a.txt"])],
        ["fd", dict(root_dir="nested", pattern="test")],
        ["rg", dict(patterns=["x"], root_dir="nested", paths=["test.txt"])],
    ]
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        home = Path(tmp) / "home"
        workspace = Path(tmp) / "workspace"
        (workspace / "nested").mkdir(parents=True)
        (workspace / "a.txt").write_text("first\nneedle\nneedle\n")
        (workspace / ".hidden.txt").write_text("needle\n")
        (workspace / "nested/test.txt").write_text("x\n")
        config = workspace / "ignore-all"
        config.write_text("--glob\n!*.txt\n")
        # Exercise the private dispatcher too. These upstream modes can launch
        # utilities, so the embedded engines must reject them before walking.
        for args in (
            ["fd", "--exec", "true"],
            ["fd", "--exec-batch", "true"],
            ["fd", "--list-details"],
            ["fd", "--owner", "nobody"],
            ["fd", "--tracked"],
            ["rg", "--search-zip", "needle", "a.txt"],
        ):
            result = subprocess.run(
                [Path(binary).resolve(), "daemon-search", *args],
                cwd=workspace,
                capture_output=True,
                timeout=5,
                text=True,
            )
            assert result.returncode == 2, (args, result)
            assert (
                "embedded file search" in result.stderr
                or "compressed search is disabled" in result.stderr
            ), (args, result)
        with start(binary, home, replies=[dict(calls=calls), dict(text="Done")]) as (
            _,
            rec,
        ):
            env = dict(
                PATH=str(home / "empty"),
                OPENCODE_API_KEY="test-key",
                YOKE_OPENCODE_GO_BASE_URL=rec["fake_url"],
                RIPGREP_CONFIG_PATH=str(config),
            )
            session = dict(
                id="search",
                title="Search",
                location=dict(directory=str(workspace)),
                client=dict(owner="cli", env=env),
            )
            assert call(rec, "session", session)[0] == 200
            path = "session/search/"
            assert (
                call(
                    rec,
                    path + "prompt",
                    dict(prompt=dict(text="search"), clientID="cli"),
                )[0]
                == 200
            )
            assert (
                call(rec, path + "wait?timeoutMs=15000", {})[1]["data"]["state"]
                == "idle"
            )
            rows = call(rec, path + "message?order=asc")[1]["data"]
            results = [json.loads(m["result"]) for m in rows if m["type"] == "tool"]
            assert len(results) == len(calls), results
            assert [x.get("ok") for x in results] == [True] * 5 + [False, False] + [
                True
            ] * 3, results
            assert [i["path"].removeprefix("./") for i in results[0]["output"]] == [
                "a.txt",
                "nested/test.txt",
            ], results[0]
            assert [i["kind"] for i in results[1]["output"]] == [
                "context",
                "match",
                "match",
            ], results[1]
            assert results[2]["output"] == [dict(path="a.txt", count=2)], results[2]
            assert results[3]["output"] == results[4]["output"] == ["a.txt"], results[
                3:5
            ]
            assert results[7]["output"] == []
            assert results[8]["output"][0].removeprefix("./") == "test.txt"
            assert results[9]["output"][0]["text"] == "x"
            # Mentions list a folder of projects even when it ignores them all, each by its own rules.
            projects = Path(tmp) / "projects"
            for path in (".git/HEAD", "app/.git/HEAD", "app/src/main.txt", "app/out.log", "app/node_modules/m.js"):
                (projects / path).parent.mkdir(parents=True, exist_ok=True)
                (projects / path).write_text("x\n")
            (projects / ".gitignore").write_text("/**\n!/.gitignore\n")
            (projects / "app/.gitignore").write_text("*.log\nnode_modules\n")
            listed = call(rec, f"fs/files?directory={projects}")[1]["data"]["files"]
            assert listed == [".gitignore", "app/src/main.txt"], listed
            print("embedded fd and rg passed with no binaries on PATH")


if __name__ == "__main__":
    run(sys.argv[1])

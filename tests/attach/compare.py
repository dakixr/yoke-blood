"""Run tests/cli/compare_ui.py with a fresh Python daemon behind each terminal."""

import json
import runpy
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from fixture import ROOT, fixture

cli = ROOT / "tests/cli"
sys.path.insert(0, str(cli))
import term  # noqa: E402


class AttachedTerm(term.Term):
    def __init__(self, argv, cols, rows):
        self.fixture = fixture(Path(argv[1]))
        f = self.fixture.__enter__()
        program = (
            [f.yoke, "--model", "opencode-go:deepseek-v4.1-flash"]
            if argv[0].endswith("python_yoke.sh")
            else [f.probe]
        )
        if sys.argv[1] == "resume":
            from integration import api

            result = f.spawn(
                [f.probe, "-p", "read the notes"], stdout=subprocess.DEVNULL
            )
            assert result.wait(12) == 0
            sid = api(f, "session")[0]["id"]
            f.env["ATTACH_RESUME"] = sid
            if program[0] == f.yoke:
                program = [f.yoke, "resume", sid]
        super().__init__(list(map(str, program)), cols, rows, env=f.env, cwd=f.root)

    def close(self):
        try:
            super().close()
        finally:
            self.fixture.__exit__(None, None, None)


scenario_name = sys.argv[1]
term.Term = AttachedTerm
if scenario_name in ("long", "resume"):
    with tempfile.TemporaryDirectory(dir="/tmp") as tmp:
        base = Path(tmp)
        for folder in ["steps", "scenarios"]:
            (base / folder).mkdir()
        steps = [{"until": "Version"}, {"wait": 1.5}]
        replies = []
        for i in range(12):
            if i % 3 == 0:
                replies.append({"calls": [["read", {"path": "notes.txt"}]]})
            answer = f"answer number {i}."
            replies.append({"text": answer})
            steps += [
                f"prompt number {i}",
                {"key": "enter"},
                {"until": answer},
                {"wait": 0.25},
            ]
        steps += [
            {"show": "conversation"},
            "/compact",
            {"key": "enter"},
            {"wait": 2},
            {"show": "compaction"},
            "/fork",
            {"key": "enter"},
            {"wait": 2},
            {"show": "fork"},
            {"key": "c-c"},
            {"wait": 1},
        ]
        replies.append({"text": "Session summary."})
        if scenario_name == "resume":
            steps = [
                {"until": "Version"},
                {"wait": 1.5},
                {"show": "resumed"},
                "go on",
                {"key": "enter"},
                {"until": "answer number 1."},
                {"wait": 0.5},
                {"show": "next"},
                {"key": "c-c"},
                {"wait": 1},
            ]
        (base / f"steps/{scenario_name}.json").write_text(json.dumps(steps))
        (base / f"scenarios/{scenario_name}.json").write_text(json.dumps(replies))
        shutil.copy(cli / "compare_ui.py", base)
        runpy.run_path(str(base / "compare_ui.py"), run_name="__main__")
else:
    runpy.run_path(str(cli / "compare_ui.py"), run_name="__main__")

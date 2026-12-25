"""Plays the same steps on Python Yoke and on the demo, and prints where their screens differ.

    python3 compare_ui.py NAME [COLSxROWS...] [--all] [--style]

NAME picks steps/NAME.json and scenarios/NAME.json (or markdown.json). --all prints equal screens too.
"""

import io
import json
import pathlib
import re
import sys
from concurrent.futures import ThreadPoolExecutor

from capture import play
from term import Term

here = pathlib.Path(__file__).parent
SAME = [
    (r"/tmp/yoke-cli\.\w+", "TMP"), (r"\d{8}-\d{6}-[0-9a-f]{6}|demo-\d", "SESSION"), (r"call_\d_\d", "CALL"),
    (r"[▰▱]{3}", "***"), (r"\b\d+(\.\d+)?s\b", "Ns"), (r"<(ffaf5f)>", "<f0a030>"), (r"87afaf", "89bdb5"), (r"878787", "888888"),
    (r"\d{4}-\d\d-\d\dT[\d:.]+\+00:00", "TIME"), (r"9e9e9e", "9a9a9a"), (r"585858", "555555"), (r"767676", "777777"),
]


def run(program, name, size, style):
    cols, rows = map(int, size.split("x"))
    term = Term([str(here / program), str(scenario if (scenario := here / "scenarios" / f"{name}.json").exists() else here / "scenarios/markdown.json")], cols, rows)
    out = io.StringIO()
    play(term, json.load(open(here / "steps" / f"{name}.json")), style, out)
    out.write(f"--- end\nexit {term.status}\n")
    term.close()
    text = out.getvalue()
    for pattern, new in SAME:
        text = re.sub(pattern, new, text)
    return [part.split("\n") for part in re.split(r"(?m)^--- ", text)[1:]]


args = [a for a in sys.argv[1:] if not a.startswith("--")]
bad = 0
for size in args[1:] or ["100x24"]:
    with ThreadPoolExecutor() as pool:
        want, got = pool.map(lambda p: run(p, args[0], size, "--style" in sys.argv), ["python_yoke.sh", "uidemo.sh"])
    for a, b in zip(want, got):
        rows = [(x, y) for x, y in zip(a[1:] + [""] * len(b), b[1:] + [""] * len(a)) if x or y]
        differ = [r for r in rows if r[0] != r[1]]
        bad += len(differ)
        print(f"== {args[0]} {a[0]} | {b[0].split(' ', 1)[-1]} | {len(differ)} rows differ")
        for x, y in rows if "--all" in sys.argv else differ:
            print("  " + x if x == y else f"- {x}\n+ {y}")
sys.exit(bad > 0)

"""Compares Markdown drawn by both programs: compare_markdown.py YOKE_PYTHON UIDEMO [WIDTH...]

Draws every file in markdown/ with both, and prints the rows whose text or style differ.
"""

import pathlib
import subprocess
import sys

import pyte

from term import Screen, Term

here = pathlib.Path(__file__).parent


def rows(command, width):
    text = subprocess.run(command, capture_output=True, check=True).stdout.decode()
    height = text.count("\n") + 1
    term = Term.__new__(Term)
    term.cols, term.rows, term.screen = width, height, Screen(width, height)
    pyte.Stream(term.screen).feed(text.replace("\n", "\r\n"))
    return term.lines(), term.styled()


bad = 0
for file in sorted((here / "markdown").glob("*.md")):
    for width in map(int, sys.argv[3:] or ["80", "120", "40"]):
        want, want_styled = rows([sys.argv[1], str(here / "render_python.py"), str(width), str(file)], width)
        got, got_styled = rows([sys.argv[2], "--render", str(width), str(file)], width)
        for what, a, b in (("text", want, got), ("style", want_styled, got_styled)):
            differ = [(x, y) for x, y in zip(a + [""] * len(b), b + [""] * len(a)) if x != y]
            print(f"{file.name} {width} {what}: {len(differ)} of {len(a)} rows differ")
            if what == "text":
                bad += len(differ)
            for x, y in differ[:12]:
                print(f"  python {x}\n  blood  {y}")
sys.exit(bad > 0)

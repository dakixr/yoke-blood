"""Runs a program through a list of steps and prints its screen at each `show`.

    python3 capture.py COLSxROWS STEPS.json [--style] [--root DIR] -- COMMAND...

Steps: "text to type", {"key": "enter"}, {"wait": seconds}, {"until": "text"},
{"paste": "text"}, {"resize": [cols, rows]}, {"show": "label"}, {"signal": "INT"}.
"""

import json
import signal
import sys

from term import Term, key


def play(term, steps, style=False, out=sys.stdout):
    for step in steps:
        if isinstance(step, str):
            term.send(step)
            term.run(0.15)
            continue
        (kind, value), = step.items()
        if kind == "key":
            for name in value.split():
                term.send(key(name))
                term.run(0.12)
        elif kind == "wait":
            term.run(value)
        elif kind == "until":
            if not term.until(value):
                print(f"!! never saw {value!r}", file=out)
        elif kind == "paste":
            term.send("\x1b[200~" + value + "\x1b[201~")
            term.run(0.3)
        elif kind == "resize":
            term.resize(*value)
            term.run(0.3)
        elif kind == "signal":
            term.kill(getattr(signal, "SIG" + value))
            term.run(0.5)
        elif kind == "show":
            term.run(0.1)
            rows = term.styled() if style else term.lines()
            print(f"--- {value} {term.cols}x{term.rows} title={term.screen.title!r} cursor={term.screen.cursor.x},{term.screen.cursor.y}", file=out)
            top = len(rows) - term.rows
            for i, row in enumerate(rows):
                print(("  " if i < top else "| ") + row, file=out)


if __name__ == "__main__":
    args, command = sys.argv[1:sys.argv.index("--")], sys.argv[sys.argv.index("--") + 1:]
    cols, rows = map(int, args[0].split("x"))
    root = args[args.index("--root") + 1] if "--root" in args else None
    term = Term(command, cols, rows, cwd=root)
    play(term, json.load(open(args[1])), "--style" in args)
    print("exit", term.status, "modes left on", term.modes())
    term.close()

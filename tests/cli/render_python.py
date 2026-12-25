"""Prints Markdown as Python Yoke draws it: render_python.py WIDTH FILE. Run it with Yoke's Python."""

import sys

from rich.console import Console

from yoke.cli.render.markdown import YokeMarkdown

console = Console(force_terminal=True, color_system="truecolor", highlight=False, width=int(sys.argv[1]))
console.print(YokeMarkdown(open(sys.argv[2]).read().rstrip()))

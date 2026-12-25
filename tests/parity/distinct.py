"""Prints each distinct changed line of a run.sh report once."""

import sys

seen = {"--- reference\n", "+++ candidate\n", "--- reference", "+++ candidate"}
for line in open(sys.argv[1]):
    if line.startswith(("==", "tools")):
        print(line.rstrip()[:300])
    if line[0] in "+-" and line not in seen:
        seen.add(line)
        print(line.rstrip()[:440])

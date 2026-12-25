"""Compares recorded requests: compare.py REFERENCE.jsonl CANDIDATE.jsonl. Exits 1 on a difference."""

import difflib
import json
import re
import sys


def load(path: str) -> list[dict]:
    rows = [json.loads(line) for line in open(path)]
    return [row for row in rows if not row["title"]]


def normal(row: dict) -> str:
    """Removes what differs between any two runs: temporary paths, process IDs and cursors."""
    body = {k: v for k, v in row["body"].items() if k != "tools"}
    text = json.dumps(body, indent=1, ensure_ascii=False)
    text = re.sub(r"/tmp/yoke-parity/[\w-]+", "/tmp/WORK", text)
    text = re.sub(r'(session_id\\*":)\d+', r"\1N", text)
    text = re.sub(r"pc1_[\w-]{32}", "CURSOR", text)
    text = re.sub(r"located at `[^`]+`, and yoke docs are at `[^`]+`", "located at SOURCE", text)
    return text


def tools(row: dict) -> dict[str, dict]:
    return {tool["function"]["name"]: tool for tool in row["body"].get("tools", [])}


reference, candidate = load(sys.argv[1]), load(sys.argv[2])
failed = len(reference) != len(candidate)
print(f"{len(reference)} reference requests, {len(candidate)} candidate requests")
want, have = tools(reference[0]), tools(candidate[0])
missing = [name for name in want if name not in have]
changed = [name for name in have if want.get(name) != have[name]]
print(f"tools: {len(have)}/{len(want)}, missing {missing}, changed {changed}")
failed = failed or bool(missing or changed)
for i, (a, b) in enumerate(zip(reference, candidate)):
    lines = list(difflib.unified_diff(normal(a).splitlines(), normal(b).splitlines(), "reference", "candidate", "", "", 0))
    print(f"request {i}: {'same' if not lines else 'DIFFERENT'}")
    if lines and "-q" not in sys.argv:
        print("\n".join(line[:400] for line in lines[:60]))
    failed = failed or bool(lines)
sys.exit(failed)

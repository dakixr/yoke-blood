"""Prints recorded requests: show.py requests.jsonl [tools]"""

import json
import sys

rows = [row for row in map(json.loads, open(sys.argv[1])) if not row["title"]]
last = rows[-1]["body"]
if len(sys.argv) > 2:
    print(json.dumps(last["tools"], indent=1, ensure_ascii=False))
    sys.exit()
for row in rows:
    print(row["path"], {k: v for k, v in row["body"].items() if k not in ("messages", "tools")})
print(rows[0]["headers"], [t["function"]["name"] for t in last.get("tools", [])])
for m in last["messages"]:
    print("-----", m["role"])
    print(m["content"] if m["role"] == "system" else json.dumps(m, ensure_ascii=False))

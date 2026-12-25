"""Filter a /api/v1/openapi.json export to the daemon's implemented resources."""

import json
from pathlib import Path
import re
import sys


def generate(schema):
    paths = schema["paths"]
    for path in list(paths):
        if any(
            segment in path.split("/") for segment in ("process", "mcp", "agent-run")
        ):
            del paths[path]
    components = schema["components"]["schemas"]
    used = set()
    queue = [paths]
    while queue:
        for name in re.findall(
            r"#/components/schemas/([\w.-]+)", json.dumps(queue.pop())
        ):
            if name not in used:
                used.add(name)
                queue.append(components[name])
    schema["components"]["schemas"] = {k: v for k, v in components.items() if k in used}
    raw = json.dumps(schema, separators=(",", ":"))
    assert '"#' not in raw.replace('"#/components/', "")
    return 'namespace daemon\n\npriv const SCHEMA: str = r###"' + raw + '"###\n'


if __name__ == "__main__":
    Path(__file__).with_name("schema.blood").write_text(
        generate(json.loads(Path(sys.argv[1]).read_text()))
    )

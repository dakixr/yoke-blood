"""Filter a /api/v1/openapi.json export to the daemon's implemented resources."""

import json
from pathlib import Path
import re
import sys


def generate(schema):
    schema["info"]["title"] = "byoke HTTP API"
    paths = schema["paths"]
    for path in list(paths):
        if any(
            segment in path.split("/") for segment in ("process", "mcp", "agent-run")
        ):
            del paths[path]
    for route, method, summary, required in [
        ("cold", "patch", "Set idle compaction for this session", ["enabled"]),
        ("task", "get", "List delegates and parent", []),
        ("task", "post", "Start a delegated task", ["task"]),
        ("task/{task_id}", "get", "Read a task and its result", []),
        ("task/{task_id}/cancel", "post", "Cancel a task and its descendants", []),
        ("create", "post", "Create an independent session", []),
        ("mailbox", "get", "Read peer messages", []),
        ("mailbox", "post", "Send a peer message", ["session_id", "text"]),
        ("request", "get", "Inspect the last completed conversation request", []),
        ("usage", "get", "Read token and cost totals including descendants", []),
        ("recovery", "post", "Acknowledge interruption and resume queued work", ["id"]),
        ("coordinate", "post", "Run a terminal coordination command", ["command"]),
    ]:
        path = "/api/v1/session/{session_id}/" + route
        op = {
            "summary": summary,
            "parameters": [
                {
                    "name": key,
                    "in": "path",
                    "required": True,
                    "schema": {"type": "string"},
                }
                for key in re.findall(r"{(\w+)}", path)
            ],
            "responses": {"200": {"description": "Successful response"}},
        }
        if method != "get":
            fields = {
                key: {"type": "boolean" if key == "enabled" else "string"}
                for key in required
            }
            if route in ("create", "task", "mailbox"):
                fields["requestID"] = {
                    "type": "string",
                    "description": "Optional stable retry ID scoped to the sending session.",
                }
            op["requestBody"] = {
                "required": bool(required),
                "content": {
                    "application/json": {
                        "schema": {
                            "type": "object",
                            "properties": fields,
                            "required": required,
                        }
                    }
                },
            }
        paths.setdefault(path, {})[method] = op
    components = schema["components"]["schemas"]
    for name in ("QueueData", "SessionInfo"):
        components[name]["properties"]["recovery"] = {
            "anyOf": [
                {"type": "null"},
                {
                    "type": "object",
                    "properties": {
                        "id": {"type": "string"},
                        "message": {"type": "string"},
                        "interruptedInputIDs": {
                            "type": "array",
                            "items": {"type": "string"},
                        },
                    },
                },
            ]
        }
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

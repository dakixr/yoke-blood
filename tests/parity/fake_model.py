"""A scripted Chat Completions server that records every request.

    python3 fake_model.py SCENARIO.json LOG.jsonl [PORT]

A scenario is a list of replies, served in order; the last one repeats.
Each reply is {"text": str} or {"calls": [[name, arguments], ...]}, with
optional "chunks" (pieces the text is streamed in) and "delay" (seconds
between pieces). Prints the port once it is listening.

Yoke asks for a session title in parallel with the first turn. Those requests
get a fixed title, are logged with "title": true and never use up a reply.
"""

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def main() -> None:
    replies = json.load(open(sys.argv[1]))
    log = open(sys.argv[2], "a", buffering=1)
    lock = threading.Lock()
    served = 0

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_: object) -> None:
            pass

        def do_POST(self) -> None:
            nonlocal served
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            last = str(body["messages"][-1].get("content"))
            title = last.startswith("Create a concise title") or "-word-or-shorter title" in last
            with lock:
                index = served
                if not title:
                    served += 1
                headers = {k.lower(): v for k, v in self.headers.items()}
                record = {"path": self.path, "headers": headers, "body": body, "title": title}
                log.write(json.dumps(record) + "\n")
            reply = {"text": "Fix the notes"} if title else replies[min(index, len(replies) - 1)]
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            finish = "stop"
            if "calls" in reply:
                finish = "tool_calls"
                calls = [
                    {
                        "index": i,
                        "id": f"call_{index}_{i}",
                        "type": "function",
                        "function": {"name": name, "arguments": json.dumps(args)},
                    }
                    for i, (name, args) in enumerate(reply["calls"])
                ]
                self.event({"choices": [{"index": 0, "delta": {"tool_calls": calls}}]})
            else:
                text, pieces = reply["text"], reply.get("chunks", 1)
                size = max(1, -(-len(text) // pieces))
                for at in range(0, len(text), size):
                    delta = {"content": text[at : at + size]}
                    self.event({"choices": [{"index": 0, "delta": delta}]})
                    time.sleep(reply.get("delay", 0))
            self.event({"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]})
            usage = {"prompt_tokens": 1000, "completion_tokens": 20, "total_tokens": 1020}
            self.event({"choices": [], "usage": usage})
            self.chunk(b"data: [DONE]\n\n")
            self.chunk(b"")

        def event(self, payload: dict) -> None:
            self.chunk(b"data: " + json.dumps(payload).encode() + b"\n\n")

        def chunk(self, data: bytes) -> None:
            self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data))
            self.wfile.flush()

    port = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(server.server_address[1], flush=True)
    server.serve_forever()


main()

"""A scripted Chat Completions server that records every request.

    python3 fake_model.py SCENARIO.json LOG.jsonl [PORT [CERTIFICATE]]

A scenario is a list of replies, served in order; the last one repeats. It may
also be {"model": ID, "replies": [...]} to run another model than the default.
Each reply is {"text": str} or {"calls": [[name, arguments], ...]}, or both
for a comment before the calls, with optional "chunks" (pieces the text is streamed in) and "delay" (seconds
between pieces). Prints the port once it is listening.

In call arguments, "$session0" stands for the first process session ID seen in
earlier tool results and "$cursor0" for that session's latest cursor. "$web"
at the start of a string stands for this server, which also offers pages.py.
With a certificate it offers the same pages over TLS and prints that port too.

Yoke asks for a session title in parallel with the first turn. Those requests
get a fixed title, are logged with "title": true and never use up a reply.
"""

import json
import re
import ssl
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from pages import page


def fill(value: object, messages: list[dict], web: str) -> object:
    """Replaces $sessionN and $cursorN with what earlier tool results returned."""
    if isinstance(value, list):
        return [fill(item, messages, web) for item in value]
    if isinstance(value, dict):
        return {key: fill(item, messages, web) for key, item in value.items()}
    if str(value).startswith("$web"):
        return web + str(value)[4:]
    match = re.fullmatch(r"\$(session|cursor)(\d+)", str(value))
    if match is None:
        return value
    text = "\n".join(str(m["content"]) for m in messages if m["role"] == "tool")
    pairs = re.findall(r'"session_id":(\d+)(?:(?!"session_id").)*?"cursor":"(\w+[\w-]*)"', text)
    sessions = dict(pairs)
    session = list(sessions)[int(match[2])]
    return int(session) if match[1] == "session" else sessions[session]


def main() -> None:
    replies = json.load(open(sys.argv[1]))
    if isinstance(replies, dict):
        replies = replies["replies"]
    log = open(sys.argv[2], "a", buffering=1)
    lock = threading.Lock()
    served = 0

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *_: object) -> None:
            pass

        def do_GET(self) -> None:
            status, headers, body = page(self.headers["Host"], self.path)
            self.send_response(status)
            for name, value in {**headers, "Content-Length": len(body)}.items():
                self.send_header(name, str(value))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:
            web = f"http://127.0.0.1:{server.server_address[1]}"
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
                if "text" in reply:
                    self.event({"choices": [{"index": 0, "delta": {"content": reply["text"]}}]})
                calls = [
                    {
                        "index": i,
                        "id": f"call_{index}_{i}",
                        "type": "function",
                        "function": {"name": name, "arguments": json.dumps(fill(args, body["messages"], web))},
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
    # macOS refuses connections beyond this. The default is 5.
    ThreadingHTTPServer.request_queue_size = 512
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    ports = [server.server_address[1]]
    if len(sys.argv) > 4:
        secure = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(sys.argv[4])
        secure.socket = context.wrap_socket(secure.socket, server_side=True)
        threading.Thread(target=secure.serve_forever, daemon=True).start()
        ports.append(secure.server_address[1])
    print(*ports, flush=True)
    server.serve_forever()


main()

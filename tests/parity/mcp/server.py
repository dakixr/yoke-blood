"""Local deterministic MCP peer shared by stdio and Streamable HTTP tests."""
import json
import os
import signal
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path


def record(path, value):
    with open(path, "a") as out:
        print(json.dumps(value), file=out)


def answer(request):
    method = request.get("method")
    params = request.get("params", {})
    if method == "initialize":
        result = {"protocolVersion": "2024-11-05", "capabilities": {"tools": {}}}
    elif method == "tools/list":
        if "cursor" in params:
            assert params["cursor"] == "next"
            result = {"tools": [{"name": "other"}, {"name": "hidden"}]}
        else:
            tool = {"name": "echo", "description": " Echo\n  text  λ ",
                    "inputSchema": {"type": "object", "properties": {"a": {}},
                                    "required": ["a"], "title": "ignored"}}
            result = {"tools": [None, {}, tool], "nextCursor": "next"}
    elif method == "tools/call":
        args = params["arguments"]
        mode = args.get("mode")
        if mode == "crash":
            os._exit(9)
        if mode == "hung":
            time.sleep(20)
        if mode == "cancel":
            return []
        if mode == "rpc":
            return [{"id": request["id"], "error": {"code": -32602, "message": "bad input"}}]
        if mode == "bad":
            result = []
        elif mode == "media":
            import base64

            data = base64.b64encode(Path("tone.wav").read_bytes()).decode()
            result = {"content": [{"type": "audio", "mimeType": "audio/wav", "data": data}]}
        elif mode == "huge":
            result = {"content": [{"type": "text", "text": "é" * 600000}],
                      "structuredContent": {"lines": list(range(2500))}}
        elif mode == "lines":
            result = {"content": [{"type": "text", "text": "λ\n" * 2100}]}
        elif mode == "env":
            result = {"structuredContent": {k: os.getenv(k) for k in ("PASS_ME", "PRIVATE", "EXPLICIT")}}
        else:
            result = {"content": [{"type": "text", "text": "hello λ"},
                                  {"type": "resource", "resource": {"uri": "file:///test", "text": "data"}},
                                  {"type": "image", "mimeType": "image/png"},
                                  {"type": "audio", "mimeType": "audio/wav"},
                                  {"type": "custom", "data": ["a,b", 3]}],
                      "structuredContent": args, "isError": mode == "error"}
    else:
        return []
    events = [{"jsonrpc": "2.0", "id": request["id"], "result": result}]
    if params.get("arguments", {}).get("mode") == "changed":
        events.insert(0, {"jsonrpc": "2.0", "method": "notifications/tools/list_changed"})
    return events


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def trace(self, body):
        keys = ["Accept", "Content-Type", "Mcp-Session-Id", "MCP-Protocol-Version", "X-Test"]
        record(self.server.trace, [self.command, self.path, {k: self.headers.get(k) for k in keys}, body])

    def do_DELETE(self):
        self.trace(None)
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.trace(request)
        if self.path == "/redirect":
            self.send_response(307)
            self.send_header("Location", "/elsewhere")
            self.end_headers()
            return
        if self.path == "/denied":
            self.send_error(403)
            return
        events = answer(request)
        self.send_response(200 if events else 202)
        self.send_header("Mcp-Session-Id", "local-id")
        if events and request["method"] != "tools/call":
            self.send_header("Content-Length", str(len(json.dumps(events[0]).encode())))
        sse = request["method"] == "tools/call"
        self.send_header("Content-Type", "text/event-stream; charset=utf-8" if sse else "application/json")
        self.end_headers()
        if sse:
            self.wfile.write(b'data: bad json\n\ndata: {"id":222,"result":{}}\n\n')
            if request["params"]["arguments"].get("mode") == "cancel":
                time.sleep(3)
            for event in events:
                self.wfile.write(b"data: " + json.dumps(event).encode() + b"\n\n")
        elif events:
            self.wfile.write(json.dumps(events[0]).encode())


def main():
    trace = Path(sys.argv[1])
    record(trace.with_suffix(".pids"), os.getpid())
    if "--tree" in sys.argv:
        child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        record(trace.with_suffix(".pids"), child.pid)
        signal.signal(signal.SIGTERM, signal.SIG_IGN)
    sys.stderr.write("stderr\n" * 20000)
    sys.stderr.flush()
    for line in sys.stdin:
        request = json.loads(line)
        record(trace, request)
        if request.get("method") == "initialize":
            print("invalid message")
            print(json.dumps({"id": "p", "method": "ping"}))
            print(json.dumps({"id": 91, "method": "roots/list"}))
        for event in answer(request):
            print(json.dumps(event), flush=True)


if __name__ == "__main__":
    main()

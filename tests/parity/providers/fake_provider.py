"""A scripted stand-in for Codex (WebSocket and SSE), Z.ai, and the OAuth endpoints.

    python fake_provider.py SCENARIO.json LOG.jsonl

Needs the `websockets` package. Prints its port once it is listening. The scenario's "server"
list holds one step per model request; the last one repeats. A step has one of:

    {"text": str, "calls": [[name, arguments]], ...}   a normal answer
    {"events": [event, ...]}                           exactly these events
    {"status": int, "body": str, "headers": {}}        an HTTP error, or a refused handshake

and any of "cut" (drop the connection after N events), "hang" (stop sending after N events),
"close" (close the WebSocket cleanly after answering), "ping" (ping while idle and close if
no answer comes).
"""

from __future__ import annotations

import base64
import hashlib
import json
import socket
import ssl
import sys
import threading
import time
from urllib.parse import parse_qs

from websockets.datastructures import Headers
from websockets.exceptions import ConnectionClosed
from websockets.frames import CloseCode
from websockets.http11 import Request, Response
from websockets.sync.server import ServerConnection, serve

scenario = json.load(open(sys.argv[1]))
log = open(sys.argv[2], "a", buffering=1)
lock = threading.Lock()
served = 0
connections = 0


def record(row: dict) -> None:
    with lock:
        log.write(json.dumps(row) + "\n")


def next_step(*, refused_only: bool = False) -> tuple[int, dict]:
    global served
    with lock:
        steps = scenario["server"]
        step = steps[min(served, len(steps) - 1)]
        if refused_only and "status" not in step:
            return -1, {}
        served += 1
        return served, step


def token(account: str, life: int = 36_000) -> str:
    claims = {"exp": int(time.time()) + life, "https://api.openai.com/auth": {"chatgpt_account_id": account}}
    body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=")
    return f"e30.{body}.sig"


def events_of(number: int, step: dict) -> list[dict]:
    if "events" in step:
        return step["events"]
    rid = f"resp_{number}"
    text, calls = step.get("text", ""), step.get("calls", [])
    reasoning = {"type": "reasoning", "id": f"rs_{number}", "summary": [], "encrypted_content": f"secret-{number}"}
    output = [reasoning]
    events: list[dict] = [{"type": "response.created", "response": {"id": rid}}]
    if step.get("turn_state"):
        events.append({"type": "response.metadata", "headers": {"X-Codex-Turn-State": step["turn_state"]}})
    events.append({"type": "response.reasoning_summary_text.delta", "delta": "thinking"})
    events.append({"type": "response.output_item.done", "item": reasoning})
    if text:
        item = {"type": "message", "id": f"msg_{number}", "role": "assistant", "phase": step.get("phase"),
                "content": [{"type": "output_text", "text": text, "annotations": []}]}
        events += [{"type": "response.output_text.delta", "delta": text[i : i + 5]} for i in range(0, len(text), 5)]
        events.append({"type": "response.output_item.done", "item": item})
        output.append(item)
    for i, (name, arguments) in enumerate(calls):
        item = {"type": "function_call", "id": f"fc_{number}_{i}", "call_id": f"call_{number}_{i}", "name": name,
                "arguments": arguments}
        events.append({"type": "response.function_call_arguments.delta", "item_id": item["id"], "delta": arguments})
        events.append({"type": "response.output_item.done", "item": item})
        output.append(item)
    usage = {"input_tokens": 1000, "output_tokens": 20, "total_tokens": 1020, "input_tokens_details": {"cached_tokens": 700}}
    events.append({"type": "response.completed", "response": {"id": rid, "output": output, "usage": usage}})
    return events


def chat_events(step: dict) -> list:
    if "events" in step:
        return step["events"]
    text = step.get("text", "")
    events: list = [{"choices": [{"index": 0, "delta": {"reasoning_content": "hmm"}}]}]
    events += [{"choices": [{"index": 0, "delta": {"content": text[i : i + 5]}}]} for i in range(0, len(text), 5)]
    for i, (name, arguments) in enumerate(step.get("calls", [])):
        for delta in ({"index": i, "id": f"call_{i}", "type": "function", "function": {"name": name, "arguments": ""}},
                      {"index": i, "function": {"arguments": arguments}}):
            events.append({"choices": [{"index": 0, "delta": {"tool_calls": [delta]}}]})
    usage = {"prompt_tokens": 50, "completion_tokens": 5, "prompt_tokens_details": {"cached_tokens": 40}}
    return [*events, {"choices": [], "usage": usage}, "[DONE]"]


def handle(ws: ServerConnection) -> None:
    global connections
    with lock:
        connections += 1
        connection = connections
    try:
        for raw in ws:
            number, step = next_step()
            record({"kind": "ws", "connection": connection, "path": ws.request.path,
                    "headers": {k.lower(): v for k, v in ws.request.headers.raw_items()}, "body": json.loads(raw)})
            for i, event in enumerate(events_of(number, step)):
                if step.get("cut") == i:
                    ws.socket.shutdown(2)
                    return
                if step.get("hang") == i:
                    time.sleep(20)
                    return
                ws.send(json.dumps(event))
            if step.get("close"):
                ws.close(CloseCode.GOING_AWAY)
                return
            if step.get("ping"):
                answered = ws.ping().wait(1)
                record({"kind": "ping", "answered": answered})
    except ConnectionClosed:
        pass


def json_response(payload: object, status: int = 200) -> Response:
    body = json.dumps(payload).encode()
    return Response(status, "OK", Headers({"Content-Type": "application/json", "Content-Length": str(len(body))}), body)


def on_upgrade(ws: ServerConnection, request: Request) -> Response | None:
    number, step = next_step(refused_only=True)
    if number < 0:
        return None
    record({"kind": "refused", "path": request.path, "headers": {k.lower(): v for k, v in request.headers.raw_items()}})
    body = step.get("body", "").encode()
    headers = Headers({"Content-Length": str(len(body)), **step.get("headers", {})})
    return Response(step["status"], "Refused", headers, body)


class Http:
    """Plain HTTP requests. `websockets` cannot read a request body, so this parses its own."""

    def __init__(self, sock) -> None:
        self.sock = sock
        self.file = sock.makefile("rwb")

    def run(self, first: bytes) -> None:
        method, path, _ = first.decode().split(" ", 2)
        headers = {}
        while (line := self.file.readline().strip()):
            name, value = line.decode().split(":", 1)
            headers[name.lower()] = value.strip()
        body = self.file.read(int(headers.get("content-length", 0))).decode()
        if path == "/oauth/token":
            form = {k: v[0] for k, v in parse_qs(body).items()}
            if verifier := form.pop("code_verifier", None):
                digest = hashlib.sha256(verifier.encode()).digest()
                form["challenge"] = base64.urlsafe_b64encode(digest).decode().rstrip("=")
            record({"kind": "token", "form": form})
            if scenario.get("token_error"):
                return self.reply(400, "application/json", json.dumps(scenario["token_error"]))
            account = form.get("refresh_token", "refresh-new").removeprefix("refresh-")
            return self.reply(200, "application/json", json.dumps(
                {"access_token": token(account), "refresh_token": f"refresh-{account}", "expires_in": 36_000}))
        if path == "/usage":
            account = headers.get("chatgpt-account-id", "")
            record({"kind": "usage", "account": account})
            return self.reply(200, "application/json", json.dumps(self.quota(account)))
        number, step = next_step()
        record({"kind": "http", "path": path, "headers": headers, "body": json.loads(body)})
        if "json" in step:
            return self.reply(200, "application/json", json.dumps(step["json"]))
        if "status" in step:
            return self.reply(step["status"], "text/plain", step.get("body", ""), step.get("headers", {}))
        self.file.write(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n")
        events = chat_events(step) if path.startswith("/v4") else events_of(number, step)
        for i, event in enumerate(events):
            if step.get("cut") == i:
                self.file.flush()
                return
            if step.get("hang") == i:
                self.file.flush()
                time.sleep(20)
                return
            data = f"data: {event if isinstance(event, str) else json.dumps(event)}\n\n".encode()
            self.file.write(b"%x\r\n%s\r\n" % (len(data), data))
            self.file.flush()
        self.file.write(b"0\r\n\r\n")
        self.file.flush()

    def quota(self, account: str) -> dict:
        used = scenario.get("quota", {}).get(account, [10, 10])
        now = int(time.time())
        return {"rate_limit": {
            "primary_window": {"used_percent": used[0], "reset_at": now + 9000, "limit_window_seconds": 18_000},
            "secondary_window": {"used_percent": used[1], "reset_at": now + 300_000, "limit_window_seconds": 604_800}}}

    def reply(self, status: int, kind: str, body: str, extra: dict | None = None) -> None:
        raw = body.encode()
        head = f"HTTP/1.1 {status} Reason\r\nContent-Type: {kind}\r\nContent-Length: {len(raw)}\r\nConnection: close\r\n"
        head += "".join(f"{k}: {v}\r\n" for k, v in (extra or {}).items())
        self.file.write(head.encode() + b"\r\n" + raw)
        self.file.flush()


def main() -> None:
    """Listens on one port and hands WebSocket upgrades to `websockets` on another."""
    inner = serve(handle, "127.0.0.1", 0, process_request=on_upgrade, compression=None, ping_interval=None, max_size=None)
    threading.Thread(target=inner.serve_forever, daemon=True).start()
    context = None
    if len(sys.argv) > 3:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(sys.argv[3], sys.argv[4])
    listener = socket.create_server(("127.0.0.1", 0))
    print(listener.getsockname()[1], flush=True)

    def pump(a, b) -> None:
        try:
            while data := a.recv(65_536):
                b.sendall(data)
        except OSError:
            pass
        for s in (a, b):
            try:
                s.shutdown(2)
            except OSError:
                pass

    def client(sock) -> None:
        try:
            if context:
                sock = context.wrap_socket(sock, server_side=True)
            head = b""
            while b"\r\n\r\n" not in head and (data := sock.recv(65_536)):
                head += data
            if b"upgrade: websocket" in head.lower():
                other = socket.create_connection(inner.socket.getsockname())
                other.sendall(head)
                threading.Thread(target=pump, args=(other, sock), daemon=True).start()
                pump(sock, other)
                return
            left, right = socket.socketpair()
            left.sendall(head)
            threading.Thread(target=pump, args=(sock, left), daemon=True).start()
            done = threading.Thread(target=pump, args=(left, sock), daemon=True)
            done.start()
            http = Http(right)
            http.run(http.file.readline())
            http.file.close()
            right.close()
            done.join(5)
            sock.close()
        except (OSError, ValueError):
            sock.close()

    while True:
        sock, _ = listener.accept()
        threading.Thread(target=client, args=(sock,), daemon=True).start()


main()

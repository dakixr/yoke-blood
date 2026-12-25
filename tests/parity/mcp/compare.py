"""Run with the reference Yoke virtualenv's Python and the Linux probe path."""
import json
import os
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

from server import Handler


def call(mode, tool="echo"):
    return {"name": "mcp_call", "cancel": mode == "cancel",
            "args": {"server": "test", "tool": tool, "arguments": {"mode": mode}}}


def normalize(data):
    # Compare every saved byte for text and the parsed payload for JSON.
    if isinstance(data, dict):
        if "full_output_path" in data:
            path = Path(data["full_output_path"])
            if "content" in data:
                data["content"] = data["content"].replace(str(path), "<path>")
            data["full_output_path"] = json.loads(path.read_text()) if path.suffix == ".json" else path.read_text()
        return {k: normalize(v) for k, v in data.items()}
    return data


def reference(root, home, ops):
    from yoke.agent.tools.mcp import McpInspectTool, McpCallTool, _render_available_mcp_servers_message
    from yoke.mcp.manager import McpManager
    manager = McpManager.from_paths(root=root, home=home)
    try:
        for op in ops:
            name = op.get("name", "mcp_inspect")
            if name == "definitions":
                yield [t.model_construct().to_definition() for t in (McpInspectTool, McpCallTool)]
            elif name == "catalog":
                yield _render_available_mcp_servers_message(manager.servers).content
            elif name == "mcp_inspect":
                yield manager.inspect(**op.get("args", {}))
            else:
                start = time.monotonic()
                yield manager.call_tool(**op["args"], cancel_requested=lambda: op["cancel"] and time.monotonic() - start > .10)
                if op["cancel"]:
                    time.sleep(.04)
    finally:
        manager.close()


def probe(root, ops):
    output = subprocess.run([sys.argv[1], str(root), *map(json.dumps, ops)], check=True,
                            timeout=12, stdout=subprocess.PIPE, text=True)
    return [json.loads(line) for line in output.stdout.splitlines()]


def read(path):
    return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []


def stopped(trace):
    for pid in read(trace.with_suffix(".pids")):
        for _ in range(100):
            if not Path(f"/proc/{pid}").exists():
                break
            time.sleep(.01)
        else:
            raise AssertionError(f"server process {pid} left behind")


def compare(home, root, server, ops, trace):
    config = root / ".yoke/mcp.json"
    server.update(description="Local   peer", disabled_tools=["hidden"], tool_timeout_sec=1.5)
    config.write_text(json.dumps({"mcpServers": {"test": server}}))
    trace.write_text("")
    expected = [normalize(x) for x in reference(root, home, ops)]
    traffic = read(trace)
    stopped(trace)
    trace.write_text("")
    actual = [normalize(x) for x in probe(root, ops)]
    stopped(trace)
    assert len(actual) == len(expected)
    for op, a, b in zip(ops, actual, expected):
        if a != b:
            raise AssertionError((op, str(a)[:900], str(b)[:900]))
    assert read(trace) == traffic, (read(trace), traffic)
    print(server.get("url", "stdio"), len(ops), "operations,", len(traffic), "wire messages matched")


def suite(home):
    root = home / "work dir"
    (root / ".yoke").mkdir(parents=True)
    (home / ".yoke").mkdir()
    legacy = home / ".yoke/mcp.json"
    legacy.write_text(json.dumps({"mcp_servers": {"test": {"command": "unused", "enabled": False}}}))
    trace = home / "trace"
    stdio = {"command": sys.executable, "args": [str(Path(__file__).with_name("server.py").resolve()), str(trace)],
             "env_vars": ["PASS_ME"], "env": {"EXPLICIT": "yes"}}
    ops = [{"name": "definitions"}, {"name": "catalog"}, {"args": {"include_schemas": True}},
           {"args": {"query": "ECHO"}}, call("normal"), call("changed"), {}, call("bad"),
           call("rpc"), call("error"), call("huge"), call("lines"), call("normal", "hidden"),
           call("normal", "missing"), {"args": {"server": "unknown"}}]
    compare(home, root, stdio, ops + [call("env")], trace)
    trace.write_text("")
    pair = probe(root, [dict(call("normal"), parallel=True)])
    assert len(pair) == 2 and pair[0] == pair[1] and pair[0]["ok"]
    assert sum(r.get("method") == "initialize" for r in read(trace)) == 1
    assert [r["id"] for r in read(trace) if r.get("method") == "tools/call"] == [4, 5]
    stopped(trace)
    config = root / ".yoke/mcp.json"
    initial = config.read_bytes()
    info, tail, off = probe(root, [{"name": "list"}, {"name": "stderr"},
                                   {"name": "toggle", "session": True}, call("normal")])
    assert [t["name"] for t in info] == ["echo", "other", "hidden"]
    assert len(tail) == 8192 and tail.endswith("stderr\n")
    assert off["error"] == "MCP tool is disabled: test/echo"
    assert config.read_bytes() == initial
    on, off, again = probe(root, [call("normal"), {"name": "toggle"}, call("normal"),
                                  {"name": "toggle"}, call("normal")])
    assert on == again and on["ok"] and not off["ok"]
    config.write_text(json.dumps({"mcp_servers": {"test": dict(stdio, env={"EXPLICIT": "${PASS_ME} ${PRIVATE}"})}}))
    assert probe(root, [call("env")])[0]["structuredContent"]["EXPLICIT"] == "yes ${PRIVATE}"
    stopped(trace)
    print("parallel reuse, inventory, stderr, session policy, reload and expansion passed")
    for mode in ("crash", "hung", "cancel"):
        compare(home, root, stdio, [{}, call(mode)], trace)
        if mode == "cancel":
            assert read(trace)[-1]["method"] == "notifications/cancelled"
        if mode == "crash":
            assert probe(root, [call(mode), call("normal")])[-1]["ok"]
            stopped(trace)
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as http:
        http.trace = trace
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            for path in ("/mcp", "/redirect", "/denied"):
                server = {"url": f"http://127.0.0.1:{http.server_port}{path}", "headers": {"X-Test": "custom"}}
                compare(home, root, server, ops if path == "/mcp" else [{}], trace)
                if path == "/mcp":
                    start = time.monotonic()
                    result = probe(root, [{}, call("cancel")])[-1]
                    assert time.monotonic() - start < 1.5 and "cancel" in result["error"].lower(), result
        finally:
            http.shutdown()
            thread.join()
    cert, key = home / "cert.pem", home / "key.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=localhost", "-keyout", key, "-out", cert],
                   stderr=subprocess.PIPE, check=True)
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as http:
        http.trace = trace
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert, key)
        http.socket = ctx.wrap_socket(http.socket, server_side=True)
        thread = threading.Thread(target=http.serve_forever, daemon=True)
        thread.start()
        try:
            server = {"url": f"https://127.0.0.1:{http.server_port}/mcp", "verify": False}
            compare(home, root, server, [{}, call("normal")], trace)
            server["verify"] = True
            config.write_text(json.dumps({"mcp_servers": {"test": server}}))
            assert probe(root, [{}])[0]["servers"][0]["status"] == "error"
        finally:
            http.shutdown()
            thread.join()
    stdio["args"].append("--tree")
    config = root / ".yoke/mcp.json"
    config.write_text(json.dumps({"mcp_servers": {"test": stdio}}))
    assert probe(root, [{}])[0]["servers"][0]["status"] == "ready"
    stopped(trace)
    before = legacy.read_bytes()
    config.unlink()
    edit = {"name": "edit", "server": "test", "global": True, "enabled": True}
    assert probe(root, [edit, {"name": "catalog"}])[0].endswith("- test")
    assert legacy.read_bytes() == before
    assert (home / ".yoke-blood/mcp.json").stat().st_mode & 0o777 == 0o600
    print("reconnect, process group shutdown and read-only legacy config passed")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        os.environ.clear()
        os.environ.update(HOME=directory, TMPDIR=directory, PATH=os.defpath,
                          PASS_ME="yes", PRIVATE="no", PYTHONDONTWRITEBYTECODE="1")
        tempfile.tempdir = directory
        suite(Path(directory))

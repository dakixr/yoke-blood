"""Exercise the headless executable with loopback-only model fixtures."""

import base64
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

APP = Path(sys.argv[1]).resolve()
SERVER = Path(__file__).with_name("fake_provider.py").resolve()
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="


def chat(text="", calls=(), tokens=30):
    delta = {"content": text, "tool_calls": [
        {"index": i, "id": f"c{i}", "function": {"name": name, "arguments": json.dumps(args)}}
        for i, (name, args) in enumerate(calls)
    ]}
    return {"events": [{"choices": [{"index": 0, "delta": delta, "finish_reason": "tool_calls" if calls else "stop"}],
                        "usage": {"prompt_tokens": tokens}}, "[DONE]"]}


def run(model, steps, *, window=400000, interrupt=False, code=0, image=False):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        spec, log = root / "script.json", root / "log"
        spec.write_text(json.dumps({"server": steps}))
        (root / "pixel.png").write_bytes(base64.b64decode(PNG))
        data = root / ".yoke-blood"
        data.mkdir()
        env = {"HOME": tmp, "PATH": os.environ["PATH"], "LANG": "C.UTF-8"}
        server = subprocess.Popen([sys.executable, "-B", SERVER, spec, log], cwd=root,
                                  env=env, stdout=subprocess.PIPE, text=True)
        try:
            url = "http://127.0.0.1:" + server.stdout.readline().strip()
            env.update(YOKE_CODEX_API_KEY="test", YOKE_CODEX_BASE_URL=url + "/v1",
                       ZAI_API_KEY="test", YOKE_ZAI_BASE_URL=url + "/v4",
                       OPENCODE_API_KEY="test", YOKE_OPENCODE_GO_BASE_URL=url + "/v4")
            (data / "config.json").write_text(json.dumps({
                "providers": {"local": {"model": "small", "base_url": url + "/v4", "context_window": window}},
                "capabilities": {"shell": "allow"},
            }))
            args = [APP, "--model", model, "--headless"]
            if image:
                args.extend(["--image", "pixel.png"])
            proc = subprocess.Popen([*args, "hello"], cwd=root, env=env,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
            try:
                if interrupt:
                    deadline = time.monotonic() + 5
                    while not log.exists() or not log.stat().st_size:
                        assert time.monotonic() < deadline
                        time.sleep(.02)
                    time.sleep(.2)
                    proc.send_signal(signal.SIGINT)
                out, err = proc.communicate(timeout=5)
                assert proc.returncode == code, (model, proc.returncode, err)
                if code == 0:
                    assert out.strip() == "done", (out, err)
                return [json.loads(row) for row in log.read_text().splitlines()]
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()
        finally:
            server.terminate()
            server.wait()


read = ("read", {"path": "pixel.png"})
attach = ("attach_image", {"path": "pixel.png"})
for model in ["opencode-go", "zai", "codex"]:
    steps = [chat(calls=[attach]), chat("done")]
    if model == "codex":
        steps = [{"calls": [["attach_image", json.dumps(attach[1])]]}, {"text": "done"}]
    rows = run(model, steps)
    assert len(rows) == 2
    body = rows[1]["body"]
    if model == "codex":
        assert body["previous_response_id"] == "resp_1"
        assert body["input"][-1]["content"][1]["type"] == "input_image"
    else:
        assert body["messages"][-1]["content"][1]["type"] == "image_url"
    print("ok", model, "tool and image")

rows = run("local", [chat(calls=[read], tokens=4800), chat("handoff"), chat("done")], window=10000)
assert len(rows) == 3
assert "2,000 estimated tokens" in rows[1]["body"]["messages"][-1]["content"]
assert [m["content"] for m in rows[2]["body"]["messages"] if m["role"] != "system"] == ["hello", "handoff"]
print("ok threshold after tools")
overflow = {"status": 400, "body": "context_length_exceeded"}
rows = run("opencode-go", [overflow, chat("handoff"), chat("done")])
assert "12,000 estimated tokens" in rows[1]["body"]["messages"][-1]["content"]
assert rows[2]["body"]["messages"][-1]["content"] == "handoff"
assert len(run("opencode-go", [overflow, chat("handoff"), overflow], code=1)) == 3
print("ok overflow and one retry")
run("codex", [{"hang": 0}], interrupt=True, code=130)
run("opencode-go", [chat(calls=[("command_exec", {"argv": ["sleep", "20"], "yield_time_ms": 10000})])],
    interrupt=True, code=130)
print("ok interruption during model and command")

rows = run("opencode-go:muse-spark-1.3-contributor", [
    {"json": {"output": [{"type": "message", "content": [{"type": "output_text", "text": "done"}]}]}}
])
assert rows[0]["path"] == "/v4/responses"
assert rows[0]["body"]["reasoning"]["context"] == "all_turns"
print("ok Muse Responses")

rows = run("codex", [
    {"calls": [["image_generation", json.dumps({"prompt": "dot", "output_path": "dot.png"})]]},
    {"events": [{"type": "response.output_item.done", "item": {"type": "image_generation_call", "result": PNG}}]},
    {"text": "done"},
])
assert rows[1]["body"]["tools"] == [{"type": "image_generation", "output_format": "png"}]
assert rows[2]["body"]["input"][-1]["content"][2]["type"] == "input_image"
print("ok hosted image generation")

rows = run("local", [chat(calls=[attach]), chat("done")])
assert "attach_image" not in [t["function"]["name"] for t in rows[0]["body"]["tools"]]
assert "Unknown tool" in rows[1]["body"]["messages"][-1]["content"]
print("ok text-only tools")


rows = run("local", [chat("done")], image=True)
parts = rows[0]["body"]["messages"][-1]["content"]
assert parts[0]["text"] == "hello"
assert parts[1]["type"] == "text" and "Image omitted: [Image #1]" in parts[1]["text"]
assert "base64" not in json.dumps(parts)
print("ok text-only projection")

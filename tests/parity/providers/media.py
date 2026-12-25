"""Loopback Codex tests. Requires FFmpeg, ffprobe and websockets."""

import base64
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

APP = Path(sys.argv[1]).resolve()
SERVER = Path(__file__).with_name("fake_provider.py").resolve()
ASTRA = "codex:gpt-6.3-astra"


def call(name, path, **options):
    return [name, json.dumps(dict(path=path, **options))]


def decode(url, mime):
    prefix, data = url.split(",", 1)
    assert prefix == f"data:{mime};base64"
    raw = base64.b64decode(data, validate=True)
    subprocess.run(
        ["ffmpeg", "-v", "error", "-xerror", "-i", "pipe:0", "-f", "null", "-"],
        input=raw,
        check=True,
    )
    return raw


def run(root):
    def ffmpeg(*args):
        subprocess.run(["ffmpeg", "-v", "error", *args], cwd=root, check=True)

    ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=2", "tone.wav")
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=128x96:rate=10:duration=2",
        "-c:v",
        "mpeg4",
        "silent.mp4",
    )
    ffmpeg(
        "-i",
        "silent.mp4",
        "-i",
        "tone.wav",
        "-c:v",
        "copy",
        "-c:a",
        "aac",
        "clip 1.mp4",
    )
    (root / "bad.mp4").write_bytes(b"bad")
    config = root / ".yoke-blood"
    config.mkdir()
    peer = SERVER.parents[1] / "mcp/server.py"
    mcp = {"command": sys.executable, "args": [str(peer), str(root / "trace")]}
    (config / "mcp.json").write_text(json.dumps({"mcp_servers": {"test": mcp}}))
    calls = [
        call("view_video", "clip 1.mp4", start_ms=500, duration_ms=1000, frames=2),
        call("listen_audio", "tone.wav", duration_ms=500),
        call("view_video", "silent.mp4", frames=1),
        call("view_video", "clip 1.mp4", frames=1, include_audio=False),
        [
            "mcp_call",
            json.dumps(
                {"server": "test", "tool": "echo", "arguments": {"mode": "media"}}
            ),
        ],
        call("listen_audio", "silent.mp4"),
        call("view_video", "bad.mp4"),
        call("listen_audio", "tone.wav", start_ms=3000),
        call("view_video", "clip 1.mp4", frames=13),
    ]
    script = {"server": [{"calls": calls}, {"text": "done"}]}
    (root / "script").write_text(json.dumps(script))
    env = {"HOME": str(root), "PATH": os.environ["PATH"], "YOKE_CODEX_API_KEY": "test"}
    with subprocess.Popen(
        [sys.executable, "-B", SERVER, "script", "log"],
        cwd=root,
        env=env,
        stdout=subprocess.PIPE,
        text=True,
    ) as server:

        def cli(*args):
            return subprocess.run(
                [APP, *args],
                cwd=root,
                env=env,
                text=True,
                capture_output=True,
                timeout=40,
            )

        def ask(model):
            result = cli(
                "--headless", "--model", model, "--session", "media", "inspect"
            )
            assert result.returncode == 0 and result.stdout.strip() == "done", result
            return [
                json.loads(line)["body"]
                for line in (root / "log").read_text().splitlines()
            ]

        try:
            port = int(server.stdout.readline())
            env["YOKE_CODEX_BASE_URL"] = f"http://127.0.0.1:{port}/v1"
            rows = ask(ASTRA)
            assert {"listen_audio", "view_video"} <= {
                t["name"] for t in rows[0]["tools"]
            }
            assert rows[0]["model"] == "gpt-6.3-astra"
            assert rows[0]["reasoning"]["effort"] == "low"
            assert (
                rows[0]["client_metadata"][
                    "ws_request_header_x_openai_internal_codex_responses_lite"
                ]
                == "true"
            )
            assert rows[1]["previous_response_id"] == "resp_1"
            results = [
                item["output"]
                for item in rows[1]["input"]
                if item.get("type") == "function_call_output"
            ]
            assert len(results) == len(calls), len(results)
            video, audio, silent, muted, mcp_audio, *errors = results
            assert isinstance(video, list), video
            assert [x["type"] for x in video] == [
                "input_text",
                "input_text",
                "input_image",
                "input_text",
                "input_image",
                "input_audio",
            ]
            assert (
                video[1]["text"] == "Frame at 500 ms"
                and video[3]["text"] == "Frame at 1000 ms"
            )
            assert decode(video[2]["image_url"], "image/jpeg") != decode(
                video[4]["image_url"], "image/jpeg"
            )
            decode(video[-1]["audio_url"], "audio/mpeg")
            assert isinstance(audio, list), audio
            decode(audio[-1]["audio_url"], "audio/mpeg")
            for parts in (silent, muted):
                assert [x["type"] for x in parts] == [
                    "input_text",
                    "input_text",
                    "input_image",
                ]
            assert isinstance(mcp_audio, list), mcp_audio
            assert (
                decode(mcp_audio[-1]["audio_url"], "audio/wav")
                == (root / "tone.wav").read_bytes()
            )
            assert all(not json.loads(error)["ok"] for error in errors)
            cli("daemon", "stop")
            replay = ask(ASTRA)[-1]
            assert video == next(
                x["output"]
                for x in replay["input"]
                if x.get("type") == "function_call_output"
            )
            cli("daemon", "stop")
            other = ask("codex:gpt-6.2-sol")[-1]
            assert not {"listen_audio", "view_video"} & {
                t["name"] for t in other["tools"]
            }
            assert "base64," not in json.dumps(other)
            print("Astra media, errors, cold replay and model switch passed")
        finally:
            cli("daemon", "stop")
            server.terminate()


with tempfile.TemporaryDirectory() as tmp:
    run(Path(tmp))

"""Disposable Python daemon and scripted model for attachprobe and UI comparisons."""

import contextlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


class Fixture:
    def __init__(self, path, scenario, stack):
        self.home = path / "home"
        self.root = self.home / "project"
        self.stack = stack
        self.yoke = Path(os.environ["PYTHON_YOKE"]).absolute()
        self.probe = Path(os.environ["ATTACH_PROBE"]).absolute()
        run = path / "run"
        run.mkdir(mode=0o700)
        (self.root / "src").mkdir(parents=True)
        (self.root / "notes.txt").write_text("alpha\nbeta\ngamma\n")
        for skill in ("demo", "review"):
            folder = self.home / ".yoke/skills" / skill
            folder.mkdir(parents=True)
            (folder / "SKILL.md").write_text(
                f'---\nname: {skill}\ndescription: "{skill} skill"\n---\n\nSay it.\n'
            )
        (self.home / ".yoke/config.json").write_text(
            '{"capabilities":{"shell":"allow"}}'
        )
        self.env = dict(
            PATH=os.environ["PATH"],
            LANG="C.UTF-8",
            TERM="xterm-256color",
            COLORTERM="truecolor",
            HOME=str(self.home),
            PWD=str(self.root),
            XDG_RUNTIME_DIR=str(run),
            PYTHONDONTWRITEBYTECODE="1",
            OPENCODE_API_KEY="test-key",
        )
        if isinstance(scenario, list):
            (path / "scenario.json").write_text(json.dumps(scenario))
            scenario = path / "scenario.json"
        self.log = path / "requests.jsonl"
        model = self.spawn(
            [sys.executable, ROOT / "tests/parity/fake_model.py", scenario, self.log],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        port = int(model.stdout.readline())
        self.env["YOKE_OPENCODE_GO_BASE_URL"] = f"http://127.0.0.1:{port}"
        self.start()

    def spawn(self, args, **kwargs):
        process = subprocess.Popen(args, cwd=self.root, env=self.env, **kwargs)
        self.stack.callback(stop, process)
        return process

    def start(self):
        self.daemon = self.spawn(
            [self.yoke, "serve", "--daemon"],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        for _ in range(250):
            try:
                info = json.loads((self.home / ".yoke/daemon.json").read_text())
                if info["pid"] == self.daemon.pid:
                    self.info = info
                    self.env["ATTACH_SOCKET"] = info["socket"]
                    return
            except (FileNotFoundError, ValueError):
                pass
            if self.daemon.poll() is not None:
                break
            time.sleep(0.02)
        raise RuntimeError("Python daemon failed to start")


@contextlib.contextmanager
def fixture(scenario):
    with (
        tempfile.TemporaryDirectory(prefix="yoke-cli.", dir="/tmp") as tmp,
        contextlib.ExitStack() as stack,
    ):
        yield Fixture(Path(tmp), scenario, stack)


if __name__ == "__main__":
    with fixture(Path(sys.argv[2]).absolute()) as f:
        command = (
            [f.yoke, "--model", "opencode-go:deepseek-v4.1-flash"]
            if sys.argv[1] == "python"
            else [f.probe]
        )
        raise SystemExit(f.spawn(command + sys.argv[3:]).wait())

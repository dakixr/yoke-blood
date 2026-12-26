"""Build and drive the Metal app using the installed CLI and a synthetic HOME.

On macOS, run python3 tests/native/run.py /absolute/path/to/byoke.
Add --window to open a real window briefly and type into the hosted editor.
"""

from pathlib import Path
import base64
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def build(tmp, scene=None, window=False):
    # The production app never contains an automation endpoint or test-only actions.
    for package in ("desktop", "nativeclient"):
        shutil.copytree(ROOT / "pkg" / package, tmp / "pkg" / package)
    (tmp / "pkg/attach").mkdir()
    shutil.copy(ROOT / "pkg/attach/socket.c", tmp / "pkg/attach")
    (tmp / "workspace.blood").write_text(
        'Workspace { members: ["pkg/desktop", "pkg/nativeclient"] }\n'
    )
    main = tmp / "pkg/desktop/main.blood"
    source = main.read_text()
    if scene is None:
        name = "window.inc" if window else "drive.inc"
        driver = Path(__file__).with_name(name).read_text()
        source = source.replace(
            "        defer r.close()",
            '        defer r.close()\n        let step: u64=0\n        let turns: u64=0\n        let parent: str=""',
            1,
        )
        anchor = "            if r.open_error_count()>0"
        assert source.count(anchor) == 1
        main.write_text(source.replace(anchor, driver + anchor))
        if window:
            client = tmp / "pkg/nativeclient"
            for host, extra in (("editor.m", "window.m"), ("diagram.m", "diagram.m")):
                with (client / host).open("a") as out:
                    out.write(Path(__file__).with_name(extra).read_text())
            transport = client / "transport.blood"
            transport.write_text(
                transport.read_text().replace(
                    "    priv fn composer_fd()",
                    '    priv fn simulate(step: i32) -> i32 = "bn_simulate";\n'
                    "    priv fn composer_fd()",
                )
                + "\npub fn simulate(step: i32) -> bool needs { Socket } { Socket.simulate(step)==1 }\n"
            )
    else:
        startup = "        reload(mut s,true) catch { e => s.error=e.text.clone() }"
        assert source.count(startup) == 1
        main.write_text(
            source.replace(startup, scene).replace(
                "            reload(mut s,s.tick==0)?", ""
            )
            # A headless window has no pointer, so keep the hover state the scene sets.
            .replace("        s.hovered=row\n", "        return changed\n")
        )
    subprocess.run(["blood", "pkg", "lock"], cwd=tmp, check=True)
    subprocess.run(
        ["blood", "build", "desktop.main", "-o", "trial"], cwd=tmp, check=True
    )
    return tmp / "trial"


def run(binary, window=False):
    cli = Path(binary).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir="/tmp") as work:
        tmp = Path(work)
        trial = build(tmp, window=window)
        home = tmp / "home"
        (home / ".local/bin").mkdir(parents=True)
        executable = home / ".local/bin/byoke"
        executable.symlink_to(cli)
        (home / "test image.png").write_bytes(
            base64.b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgqK8HAAGBAP99Q9oYAAAAAElFTkSuQmCC"
            )
        )
        (home / "notes.txt").write_text("Synthetic input")
        chart = (
            "The request goes through the daemon:\n\n```mermaid\nflowchart LR\n"
            "  A[Prompt] --> B[Daemon] --> C[Model]\n```\n\n```mermaid\nnot a diagram\n```"
        )
        (home / "scenario").write_text(
            json.dumps(
                [
                    {"calls": [["read", {"path": "notes.txt"}]]},
                    {"text": chart if window else "Synthetic reply"},
                ]
            )
        )
        env = dict(
            HOME=str(home),
            PATH="/usr/bin:/bin",
            OPENCODE_API_KEY="test-key",
            BYOKE_DAEMON_PORT="0",
        )
        with subprocess.Popen(
            [
                sys.executable,
                ROOT / "tests/parity/fake_model.py",
                "scenario",
                "requests",
            ],
            cwd=home,
            env=env,
            stdout=subprocess.PIPE,
            text=True,
        ) as model:
            try:
                port = int(model.stdout.readline())
                env["YOKE_OPENCODE_GO_BASE_URL"] = f"http://127.0.0.1:{port}"
                image = tmp / "test.png"
                options = [] if window else ["--headless-render", image, "--frames", "80"]
                subprocess.run(
                    [trial, *options],
                    env=env,
                    cwd=home,
                    timeout=45,
                    check=True,
                )
                assert (home / "passed").read_text() == "ok"
                if window:
                    if shots := os.environ.get("SHOTS"):
                        for name in ("window.png", "viewer.png"):
                            shutil.copy(home / name, shots)
                    print("Editor typing, growth, submit, diagrams and viewer passed.")
                    return
                assert image.read_bytes().startswith(b"\x89PNG")
                requests = [
                    json.loads(row)
                    for row in (home / "requests").read_text().splitlines()
                ]
                first = next(row["body"] for row in requests if not row["title"])
                parts = first["messages"][-1]["content"]
                assert any(
                    part["type"] == "image_url"
                    and part["image_url"]["url"].startswith("data:image/")
                    for part in parts
                ), parts
                print(
                    "Desktop session, settings, model, image upload, timestamps, transcript, delegate, fork, mailbox and Metal rendering passed."
                )
            finally:
                model.terminate()
                subprocess.run(
                    [executable, "daemon", "stop", "--force"],
                    env=env,
                    cwd=home,
                    timeout=8,
                    check=False,
                )


if __name__ == "__main__":
    run(sys.argv[1], window="--window" in sys.argv)

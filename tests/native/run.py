"""Build and drive the Metal app using the installed CLI and a synthetic HOME.

On macOS, run python3 tests/native/run.py /absolute/path/to/byoke.
"""

from pathlib import Path
import json
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]


def build(tmp):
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
    driver = Path(__file__).with_name("drive.inc").read_text()
    source = source.replace(
        "        defer r.close()",
        '        defer r.close()\n        let step: u64=0\n        let parent: str=""',
        1,
    )
    anchor = "            if r.open_error_count()>0"
    assert source.count(anchor) == 1
    main.write_text(source.replace(anchor, driver + anchor))
    subprocess.run(["blood", "pkg", "lock"], cwd=tmp, check=True)
    subprocess.run(
        ["blood", "build", "desktop.main", "-o", "trial"], cwd=tmp, check=True
    )
    return tmp / "trial"


def run(binary):
    cli = Path(binary).resolve(strict=True)
    with tempfile.TemporaryDirectory(dir="/tmp") as work:
        tmp = Path(work)
        trial = build(tmp)
        home = tmp / "home"
        (home / ".local/bin").mkdir(parents=True)
        executable = home / ".local/bin/byoke"
        executable.symlink_to(cli)
        (home / "notes.txt").write_text("Synthetic input")
        (home / "scenario").write_text(
            json.dumps(
                [
                    {"calls": [["read", {"path": "notes.txt"}]]},
                    {"text": "Synthetic reply"},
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
                subprocess.run(
                    [trial, "--headless-render", image, "--frames", "80"],
                    env=env,
                    cwd=home,
                    timeout=45,
                    check=True,
                )
                assert (home / "passed").read_text() == "ok"
                assert image.read_bytes().startswith(b"\x89PNG")
                assert (home / "requests").stat().st_size > 0
                print(
                    "Desktop session, settings, model, prompt, transcript, delegate, fork, mailbox and Metal rendering passed."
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
    run(sys.argv[1])

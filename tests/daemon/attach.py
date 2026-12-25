"""Optional end-to-end check with the terminal team's attachprobe."""

from pathlib import Path
import subprocess
import sys
import tempfile

from parity import call, start


def run(binary, probe):
    with tempfile.TemporaryDirectory() as tmp:
        home = Path(tmp) / "home"
        with start(binary, home) as (_, r):
            env = dict(
                HOME=str(home),
                PWD=tmp,
                PATH="/usr/bin:/bin",
                OPENCODE_API_KEY="test-key",
                YOKE_OPENCODE_GO_BASE_URL=r["fake_url"],
                ATTACH_SOCKET=r["socket"],
            )
            for prompt in ("first", "second"):
                result = subprocess.run(
                    [Path(probe).resolve(), "-p", prompt],
                    env=env,
                    cwd=tmp,
                    capture_output=True,
                    timeout=12,
                )
                assert result.returncode == 0 and b"Test reply" in result.stdout, result
                sessions = call(r, "session")[1]["data"]
                assert len(sessions) == 1
                env["ATTACH_RESUME"] = sessions[0]["id"]
            assert (
                len(call(r, "session/" + env["ATTACH_RESUME"] + "/message")[1]["data"])
                == 4
            )
            print("terminal attach, prompt and resume passed")


if __name__ == "__main__":
    run(*sys.argv[1:])

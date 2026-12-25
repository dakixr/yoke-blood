#!/usr/bin/env bash
# Runs Python Yoke with its own HOME against the scripted model: python_yoke.sh SCENARIO [ARGS...]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scenario=$(realpath "$1"); shift
work=$(mktemp -d /tmp/yoke-cli.XXXXXX); mkdir -p "$work/home/.yoke/skills/demo" "$work/home/project/src" "$work/run"; chmod 700 "$work/run"
printf 'alpha\nbeta\ngamma\n' >"$work/home/project/notes.txt"
for s in demo review; do
    mkdir -p "$work/home/.yoke/skills/$s"
    printf -- '---\nname: %s\ndescription: "%s skill"\n---\n\nSay it.\n' "$s" "$s" >"$work/home/.yoke/skills/$s/SKILL.md"
done
echo '{"capabilities":{"shell":"allow"}}' >"$work/home/.yoke/config.json"
python3 "$here/../parity/fake_model.py" "$scenario" "$work/requests.jsonl" >"$work/port" 2>"$work/model.log" & server=$!
yoke=$(command -v yoke)
finish() { HOME="$work/home" XDG_RUNTIME_DIR="$work/run" "$yoke" daemon stop --force >/dev/null 2>&1 || true; kill $server 2>/dev/null; rm -rf "$work"; }
trap finish EXIT
until [ -s "$work/port" ]; do sleep 0.02; done
cd "$work/home/project"
env -i PATH="$PATH" HOME="$work/home" XDG_RUNTIME_DIR="$work/run" LANG=C.UTF-8 TERM=xterm-256color COLORTERM=truecolor \
    OPENCODE_API_KEY=test-key YOKE_OPENCODE_GO_BASE_URL="http://127.0.0.1:$(cat "$work/port")" \
    "$yoke" --model opencode-go:deepseek-v4.1-flash "$@"

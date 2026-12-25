#!/usr/bin/env bash
# Runs one headless turn against the fake model: record.sh SCENARIO OUT_DIR COMMAND...
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scenario=$1 out=$2; shift 2
rm -rf "$out"; mkdir -p "$out/run"; out=$(cd "$out" && pwd)
work=/tmp/yoke-parity/$(basename "$out"); rm -rf "$work"; mkdir -p "$work/home/.yoke" "$work/home/.yoke-blood" "$work/project"
chmod 700 "$out/run"
printf 'alpha\nbeta\ngamma\n' >"$work/project/notes.txt"
printf 'Use short sentences.\n' >"$work/project/AGENTS.md"
mkdir -p "$work/project/.yoke/skills/demo/refs" "$work/project/src"
printf -- '---\nname: demo\ndescription: "Demo skill"\n---\n\nSay demo.\n' >"$work/project/.yoke/skills/demo/SKILL.md"
echo x >"$work/project/.yoke/skills/demo/refs/a.md"
seq 1 400 | sed 's/$/ line needle needle/' >"$work/project/src/long.txt"
printf 'h\303\251llo, "w\303\266rld"\n\ttab: needle\nend\n-dash\n' >"$work/project/src/uni.txt"
head -c 60000 /dev/zero | tr '\0' 'x' >"$work/project/src/wide.txt"
for d in .yoke .yoke-blood; do echo '{"capabilities":{"shell":"allow"}}' >"$work/home/$d/config.json"; done
python3 "$here/fake_model.py" "$scenario" "$out/requests.jsonl" >"$out/port" & server=$!
trap 'kill $server 2>/dev/null' EXIT
until [ -s "$out/port" ]; do sleep 0.02; done
cd "$work/project"
env -i PATH="$PATH" HOME="$work/home" XDG_RUNTIME_DIR="$out/run" LANG=C.UTF-8 TERM=dumb \
    OPENCODE_API_KEY=test-key YOKE_OPENCODE_GO_BASE_URL="http://127.0.0.1:$(cat "$out/port")" \
    "$@" >"$out/stdout" 2>"$out/stderr" || echo "exit $?" >>"$out/stderr"

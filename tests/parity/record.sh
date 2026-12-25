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
ln -s notes.txt "$work/project/link.txt"
python3 "$here/fixtures.py" "$work/project"
mkdir "$work/home/.yoke/providers"; cp "$here/gateway.py" "$work/home/.yoke/providers/"
for d in .yoke .yoke-blood; do echo '{"capabilities":{"shell":"allow"}}' >"$work/home/$d/config.json"; done
python3 - "$scenario" "$work/project/.yoke/config.json" <<'PY'
import json, sys
scenario = json.load(open(sys.argv[1]))
if isinstance(scenario, dict) and "config" in scenario:
    json.dump(scenario["config"], open(sys.argv[2], "w"))
PY
# No scenario may reach the internet: host names lead to the test server's TLS port.
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=test -keyout "$out/key" -out "$out/crt" 2>/dev/null
cat "$out/key" "$out/crt" >"$out/pem"
cc -shared -fPIC -o "$out/offline.so" "$here/offline.c" -ldl
PYTHONDONTWRITEBYTECODE=1 python3 "$here/fake_model.py" "$scenario" "$out/requests.jsonl" 0 "$out/pem" >"$out/port" & server=$!
trap 'kill $server 2>/dev/null' EXIT
until [ -s "$out/port" ]; do sleep 0.02; done
read -r port tls <"$out/port"
# Match gateway.py with the Blood catalog's custom endpoint.
printf '{"capabilities":{"shell":"allow"},"providers":{"gateway":{"base_url":"http://127.0.0.1:%s","api_key_env":"OPENCODE_API_KEY","model":"gpt-test","efforts":["high","low"],"images":true}}}\n' "$port" >"$work/home/.yoke-blood/config.json"
# Python Yoke's daemon drops LD_PRELOAD, but it imports the plugins in ~/.yoke.
cat >"$work/home/.yoke/offline.py" <<PY
import socket
_resolve = socket.getaddrinfo
socket.getaddrinfo = lambda host, port, *a, **k: _resolve("127.0.0.1", $tls if port == 443 else port, *a, **k)
PY
cd "$work/project"
env -i PATH="$PATH" HOME="$work/home" XDG_RUNTIME_DIR="$out/run" LANG=C.UTF-8 TERM=dumb \
    OPENCODE_API_KEY=test-key YOKE_OPENCODE_GO_BASE_URL="http://127.0.0.1:$port" \
    LD_PRELOAD="$out/offline.so" YOKE_TEST_TLS_PORT="$tls" YOKE_DISABLE_TLS=1 \
    "$@" >"$out/stdout" 2>"$out/stderr" || echo "exit $?" >>"$out/stderr"

#!/usr/bin/env bash
# Runs the demo UI as python_yoke.sh runs Python Yoke: uidemo.sh SCENARIO [ARGS...]
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
scenario=$(realpath "$1"); shift
work=$(mktemp -d /tmp/yoke-cli.XXXXXX); mkdir -p "$work/home/project/src"
trap 'rm -rf "$work"' EXIT
printf 'alpha\nbeta\ngamma\n' >"$work/home/project/notes.txt"
cd "$work/home/project"
env -i PATH="$PATH" HOME="$work/home" PWD="$PWD" LANG=C.UTF-8 TERM=xterm-256color COLORTERM=truecolor YOKE_MERMAID="${YOKE_MERMAID-1}" \
    "$here/../../build/uidemo" "$@" "$scenario"

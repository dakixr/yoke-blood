#!/usr/bin/env bash
# Runs a command in a copy of this checkout on another machine.
# Blood's compiler needs AVX2 or Apple silicon; use this when your machine has neither.
#   YOKE_BUILD_HOST=my-mac scripts/remote.sh blood test
set -euo pipefail
host=${YOKE_BUILD_HOST:?set YOKE_BUILD_HOST to an SSH host that has Blood installed}
root=$(cd "$(dirname "$0")/.." && pwd)
dir=${YOKE_BUILD_DIR:-.cache/yoke-blood/src}
ssh -o BatchMode=yes "$host" "mkdir -p '$dir'"
rsync -a --delete --exclude .git --exclude .blood --exclude build "$root/" "$host:$dir/"
status=0
ssh -o BatchMode=yes "$host" "cd '$dir' && export PATH=\$HOME/.blood/bin:\$PATH; . scripts/env.sh; $(printf '%q ' "$@")" || status=$?
# `blood pkg lock` runs there; the lockfile belongs in this checkout.
scp -q "$host:$dir/package.lock" "$root/" 2>/dev/null || true
exit $status

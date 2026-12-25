#!/usr/bin/env bash
# Copies the last commit plus the given paths from this checkout: clean_copy.sh DIR PATH...
# Use it to check or commit your files while others are editing the same checkout.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd); dir=${1:?directory}; shift
mkdir -p "$dir"; git -C "$root" archive HEAD | tar x -C "$dir"
for path in "$@"; do
    if [ -d "$root/$path" ]; then mkdir -p "$dir/$path"; rsync -a --delete --exclude __pycache__ "$root/$path/" "$dir/$path/"
    else mkdir -p "$dir/$(dirname "$path")"; cp "$root/$path" "$dir/$path"; fi
done

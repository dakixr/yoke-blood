#!/usr/bin/env bash
# Build the app icon with the system image tools on macOS.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
icons=$tmp/Byoke.iconset
mkdir "$icons"
sips -s format png "$(dirname "$0")/byoke.svg" --out "$tmp/source.png" >/dev/null
for n in 16 32 128 256 512; do
    sips -z "$n" "$n" "$tmp/source.png" --out "$icons/icon_${n}x$n.png" >/dev/null
    sips -z "$((n*2))" "$((n*2))" "$tmp/source.png" --out "$icons/icon_${n}x$n@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "${1:?output .icns required}"

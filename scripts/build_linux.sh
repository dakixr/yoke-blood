#!/usr/bin/env bash
# Cross-builds a Linux x86-64 binary on a Mac for CPUs without AVX2:
#   YOKE_BUILD_HOST=my-mac scripts/build_linux.sh app.main build/yoke-blood
# The Mac needs lld (YOKE_LLD) and a sysroot (YOKE_LINUX_SYSROOT) with glibc and OpenSSL 3.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
"$root/scripts/remote.sh" bash -c '
export YOKE_LINUX_SYSROOT=${YOKE_LINUX_SYSROOT:-$HOME/.cache/yoke-blood/sysroot}
export YOKE_LLD=${YOKE_LLD:-$(ls /opt/homebrew/bin/ld.lld /usr/local/Cellar/llvm/*/bin/ld.lld 2>/dev/null | tail -1)}
export BLOOD_CC=$PWD/scripts/linux-cc.sh BLOOD_CPU=generic
mkdir -p build && blood build "$1" --target linux-x64 -o build/linux-out' _ "$1"
mkdir -p "$(dirname "$root/$2")"
scp -q "$YOKE_BUILD_HOST:${YOKE_BUILD_DIR:-.cache/yoke-blood/src}/build/linux-out" "$root/$2"

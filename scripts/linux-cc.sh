#!/bin/sh
# Clang for cross-building Linux x86-64 binaries on macOS. Set YOKE_LINUX_SYSROOT and YOKE_LLD.
unset CPATH LIBRARY_PATH
exec clang --sysroot="$YOKE_LINUX_SYSROOT" -fuse-ld="$YOKE_LLD" "$@"
